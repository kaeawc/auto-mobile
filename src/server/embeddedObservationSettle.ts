import { StaleDisplayError } from "../features/observe/StaleDisplayError";
import {
  terminalScreenshotUnavailable,
  isTerminalScreenshotUnavailable,
  terminalScreenshotCaptureError,
  captureChosenTerminalScreenshot,
  finalizePendingTerminalScreenshot,
  finalizePendingPostActionCaptures,
  hasPendingTerminalScreenshot,
  pendingTerminalCapture,
} from "../utils/PostActionCaptureContext";
import { isAdoptableCapture } from "../features/observe/isAdoptableCapture";
import { followUpDisplaySelector } from "../features/observe/DisplaySelection";
import type { BootedDevice } from "../models";
import type { displayInventoryOutcome } from "../models/DeviceInfo";
import type { ObserveResult, UnsettledNode } from "../models/ObserveResult";
import type { Platform } from "../models/Platform";
import type { SettleObserve, SettleOptions } from "../features/observe/interfaces/SettleObserve";
import { hierarchyUpdatedAtToMillis } from "../features/observe/observeTimestamp";
import {
  classifyObservationAction,
  isSettleGatedActionClass,
  type ObservationActionClass,
} from "../features/action/observationActionClass";
import { combineAbortSignals } from "../utils/AbortContext";
import { raceWithDeadline } from "../utils/raceWithDeadline";
import { logger } from "../utils/logger";
import { errorMessage } from "../utils/describeUnknownError";
import { SystemTimer, type Timer } from "../utils/SystemTimer";
import { readToolEnvelopePayload, writeToolEnvelopePayload } from "../daemon/toolEnvelopePayload";
import {
  EMBEDDED_OBSERVATION_SETTLE_MAX_TIMEOUT_MS,
  EMBEDDED_OBSERVATION_SETTLE_TIMEOUT_MS,
  embeddedObservationSettleTickExtensionMs,
} from "./embeddedObservationSettleBudget";
import { stampScreenshotHierarchyLag } from "./screenshotHierarchyLag";
import {
  ANDROID_CTRLPROXY_CAPTURE_TIMEOUT_MS,
  IOS_SCREENSHOT_TIMEOUT_MS,
} from "../features/observe/TakeScreenshot";

export {
  EMBEDDED_OBSERVATION_SETTLE_MAX_TIMEOUT_MS,
  EMBEDDED_OBSERVATION_SETTLE_TIMEOUT_MS,
} from "./embeddedObservationSettleBudget";

/**
 * How long the outer abort fence outlives the loop's own budget.
 *
 * The loop's budget decides a screen that never settles: it adopts the newest
 * trustworthy capture and caches it (`terminalReason: "timeout"`). The fence
 * exists only to bound a single device read that hangs past that budget, so it
 * must fire strictly AFTER the loop has had time to finish its terminal work
 * (back-stack reconciliation, cache write). Equal deadlines made the winner a
 * timer tie (#9880). The loop runs with a hard budget (#17670), so its reads and
 * terminal reconcile are raced against the budget itself; the fence remains for
 * terminal work outside those races (the recomposition and cache write) and for
 * a read that never yields to the event loop.
 */
export const EMBEDDED_OBSERVATION_SETTLE_FENCE_MARGIN_MS = 1000;

/**
 * Time the Android ADB `screencap` fallback gets after the CtrlProxy attempt timed out. A device
 * screencap normally returns well inside this; ADB's own 15 s command cap is a hard stop, not a
 * latency budget for an action response.
 */
export const ANDROID_ADB_SCREENCAP_FALLBACK_BUDGET_MS = 2000;

/**
 * Deadline for the terminal screenshot capture of an observation, from the moment it is
 * requested, so time spent queued behind another capture counts (#19495). It covers one capture
 * attempt on the platform plus a margin for the display-id lookup, timestamping and the
 * accessibility audit that run around it. Android is the CtrlProxy attempt
 * ({@link ANDROID_CTRLPROXY_CAPTURE_TIMEOUT_MS}) plus the ADB fallback; Apple platforms are the
 * CtrlProxy iOS screenshot timeout ({@link IOS_SCREENSHOT_TIMEOUT_MS}). An unknown platform gets
 * the larger of the two, so a slow capture is never dropped for lack of a platform.
 */
export function embeddedObservationCaptureTimeoutMs(platform?: Platform): number {
  const android =
    ANDROID_CTRLPROXY_CAPTURE_TIMEOUT_MS +
    ANDROID_ADB_SCREENCAP_FALLBACK_BUDGET_MS +
    EMBEDDED_OBSERVATION_SETTLE_FENCE_MARGIN_MS;
  const apple = IOS_SCREENSHOT_TIMEOUT_MS + EMBEDDED_OBSERVATION_SETTLE_FENCE_MARGIN_MS;
  if (platform === undefined) {
    return Math.max(android, apple);
  }
  return platform === "android" ? android : apple;
}

/** Why an adopted observation has no fresh screenshot after its capture timed out. */
export const EMBEDDED_OBSERVATION_CAPTURE_TIMEOUT_WARNING =
  "Screenshot capture for the settled observation timed out; the screenshot is omitted";

/** Poll interval for the gate, matching the shared settle/scroll-idle cadence. */
export const EMBEDDED_OBSERVATION_SETTLE_POLL_MS = 150;

export interface EmbeddedObservationSettleInput {
  actionClass: ObservationActionClass;
  /** The observation the action tool already captured. */
  observation: ObserveResult;
  /** Selector presence only; the action observation owns the resolved panel key. */
  args?: { display?: unknown };
  /** The resolved device's inventory outcome, which decides an `active` selector's poll pin. */
  device?: Pick<BootedDevice, typeof displayInventoryOutcome>;
  settleObserve: SettleObserve;
  /** The resolved device's platform, which picks the screenshot capture deadline. */
  platform?: Platform;
  signal?: AbortSignal;
  /** Drives the outer abort fence; defaults to the real clock. */
  timer?: Timer;
  /**
   * Loop budget in ms; defaults to {@link EMBEDDED_OBSERVATION_SETTLE_TIMEOUT_MS}.
   * `0` skips the re-observation and reports the action capture as unsettled.
   */
  budgetMs?: number;
}

export interface EmbeddedObservationSettleOutcome {
  /** The observation to hand back: the settled capture, or the original one. */
  observation: ObserveResult;
  /** Whether `observation` passed the stability gate. */
  settled: boolean;
  /**
   * Time the gate spent re-observing, on the injected timer; absent when the gate did not run.
   * A `settled: false` near the budget means the screen moved or reads were slow; well below
   * it means the gate stopped early (#9591).
   */
  settleMs?: number;
  /** Re-observations the gate took; absent when it did not run or a read threw. */
  settlePolls?: number;
  /**
   * Time spent capturing the adopted observation's screenshot, on the injected timer; kept out of
   * `settleMs` so a slow screenshot is not read as a slow settle (#19495). Absent when no capture ran.
   */
  captureMs?: number;
  /** Adopted unsettled capture only: what was still changing between reads (#19123). */
  unsettledBy?: UnsettledNode[];
}

/**
 * Gate an action tool's embedded observation on hierarchy stability (issue
 * #6866), so the client's first look at a newly-navigated screen is the settled
 * one rather than a half-inflated frame.
 *
 * Reuses the existing `#4389` settle primitive verbatim — two consecutive
 * structurally-equal snapshots per the `#3053` diff, bounded, cancellable,
 * FakeTimer-driven — seeded with the device-authored `updatedAt` of the capture
 * the action already holds, so the loop must read STRICTLY past it. Without
 * that seed a still-fresh cache entry for the half-inflated tree could be
 * served straight back as the "settled" answer.
 *
 * Only `"navigation"` is gated ({@link isSettleGatedActionClass}); every other
 * class keeps its single capture and reports `settled: false`, which is the
 * honest answer for a capture that never faced a stability check. Rejected
 * settle captures likewise retain the original observation with `settled: false`.
 */
export async function settleEmbeddedObservation(
  input: EmbeddedObservationSettleInput,
): Promise<EmbeddedObservationSettleOutcome> {
  if (!isSettleGatedActionClass(input.actionClass)) {
    const captureMs = await captureBounded(input, undefined, input.timer ?? defaultTimer);
    return terminalCaptureOutcome(input, {
      observation: input.observation,
      settled: false,
      ...captureTiming(captureMs),
    });
  }

  const budgetMs = input.budgetMs ?? EMBEDDED_OBSERVATION_SETTLE_TIMEOUT_MS;
  if (budgetMs <= 0) {
    // The caller opted out of the gate for this call: hand back the action's
    // own capture with the honest verdict for a capture never stability-checked.
    const captureMs = await captureBounded(input, undefined, input.timer ?? defaultTimer);
    return terminalCaptureOutcome(input, {
      observation: input.observation,
      settled: false,
      ...captureTiming(captureMs),
    });
  }
  // The settle loop's own budget is checked BETWEEN polls, so a single device
  // read that hangs could still overrun it — on a hot path that now runs after
  // every navigation action. Bound hierarchy reads with a real-clock deadline as
  // well, combined with the caller's signal so a cancelled request stops
  // observing immediately. The fence is armed on the injected timer (real clock
  // in production) and deliberately outlives the loop budget by a margin, so a
  // never-settling screen ordinarily ends through the loop's own timeout path and
  // never through the fence unless terminal work outlasts the margin (#9880).
  const strictDisplay = isExplicitDisplay(input.observation, input.args);
  const timer = input.timer ?? defaultTimer;
  const startedAt = timer.now();
  const elapsed = (): number => timer.now() - startedAt;
  const fence = createSettleFence(timer, budgetMs);
  const settleSignal = combineAbortSignals(input.signal, fence.signal);
  try {
    // The fence is also raced here, not only handed down: a device read that
    // ignores its signal would otherwise hold the action response until it
    // returned, however long that took (#17663). The fence aborts the signal
    // every in-flight read was handed, so a read that honours it stops at once.
    const result = await raceWithDeadline(
      () =>
        input.settleObserve.execute(settleOptions(input, strictDisplay, budgetMs, settleSignal)),
      { timer, signal: settleSignal, label: "Embedded observation settle" },
    );
    input.signal?.throwIfAborted();
    // Read before any capture: `settleMs` is polling only (#19495).
    const settleMs = elapsed();
    if (!isAdoptableCapture(input.observation, result.observation, strictDisplay)) {
      const keptCaptureMs = await captureBounded(input, undefined, timer);
      return terminalCaptureOutcome(input, {
        observation: input.observation,
        settled: false,
        settleMs,
        settlePolls: result.polls,
        ...captureTiming(keptCaptureMs),
      });
    }
    const captureMs = await captureBounded(input, result.observation, timer);
    return adoptedObservationOutcome(input, {
      observation: result.observation,
      settled: result.settled,
      settleMs,
      settlePolls: result.polls,
      ...captureTiming(captureMs),
      ...(!result.settled && result.unsettledBy ? { unsettledBy: result.unsettledBy } : {}),
    });
  } catch (error) {
    // Nothing here may fail an action that ALREADY RAN. A settle read that
    // errors (CtrlProxy hiccup, transient device read failure), the deadline
    // above, and request cancellation all degrade the same way: hand back the
    // action hierarchy, honestly flagged as unsettled. Pending evidence is
    // finalized, under the capture deadline, unless the caller itself cancelled. Rethrowing would
    // turn a completed tap into a tool error, and a client that retried it
    // would tap twice.
    const settleMs = elapsed();
    logger.warn(
      `[EmbeddedObservationSettle] settle failed after ${settleMs}ms: ${errorMessage(error)}`,
      error,
    );
    const captureMs = await captureBounded(input, undefined, timer);
    return terminalCaptureOutcome(input, {
      observation: input.observation,
      settled: false,
      settleMs,
      ...captureTiming(captureMs),
    });
  } finally {
    fence.dispose();
  }
}

/** Options for one gate run of the shared settle primitive. */
function settleOptions(
  input: EmbeddedObservationSettleInput,
  strictDisplay: boolean,
  budgetMs: number,
  signal: AbortSignal | undefined,
): SettleOptions {
  return {
    // Keep post-action polls on the panel selected at the shared tool boundary.
    display: strictDisplay ? settleDisplay(input) : undefined,
    timeoutMs: budgetMs,
    pollMs: EMBEDDED_OBSERVATION_SETTLE_POLL_MS,
    signal,
    initialMinTimestampMs: hierarchyUpdatedAtToMillis(input.observation.viewHierarchy),
    // The action's capture is the first diff for ticking-node detection, and a
    // screen held unsettled only by a ticking or blinking node gets a bounded
    // extension to prove it, inside the fence's margin (#17749).
    referenceObservation: input.observation,
    volatileExtensionMs: embeddedObservationSettleTickExtensionMs(budgetMs),
    // A still screen pushes nothing newer than the action's capture. Skip
    // the push wait so a rejected cache triggers sync re-extraction (#6099)
    // with a newer device timestamp, leaving time for the second stable read.
    skipWaitForFresh: true,
    // Each stable read must be independent, even inside the cache serve window (#9579).
    requireFreshExtraction: true,
    // A finishing read can catch another transition; use the remaining settle budget (#9591).
    resumeOnTerminalMismatch: true,
    // The budget is a hard cap: every read and the terminal reconcile race the
    // remaining budget, and no poll starts with too little left to be fresh (#17670).
    hardBudget: true,
    // The poll already drops the screenshot and the accessibility audit as
    // intermediate state; the performance audit has to go too. It drives up
    // to three synthetic touches plus ADB/database work that honours neither
    // the loop's budget nor the deadline above, so on THIS path — every
    // navigation action, one-second budget — it would perturb the screen the
    // gate is trying to settle, corrupt its own measurement, and stretch the
    // action by seconds (#6890 review). The action's own
    // `performanceAudit`, measured across the action window, is preserved by
    // {@link ACTION_AUTHORED_OBSERVATION_METADATA}.
    skipPerformanceAudit: true,
    // Like performance auditing, processing recomposition on each hidden
    // poll would corrupt sinceLastObservation and duplicate telemetry; the
    // adopted terminal capture is processed once inside the poll loop (#6932).
    skipRecompositionTracking: true,
  };
}

/** The poll selector: the action's panel key, or `active` where that key is only a fallback. */
function settleDisplay(input: EmbeddedObservationSettleInput): string | undefined {
  const key = input.observation.display?.key;
  const requested = input.args?.display;
  return key !== undefined && typeof requested === "string" && input.device
    ? followUpDisplaySelector(input.device, requested, key)
    : key;
}

const defaultTimer: Timer = new SystemTimer();

/**
 * Hard wall-clock cap on one gate run: the loop budget plus a margin for its
 * terminal work. A shortened per-call budget shortens the margin with it, so the
 * cap never exceeds twice the budget.
 */
export function embeddedObservationSettleCapMs(budgetMs: number): number {
  return budgetMs + Math.min(EMBEDDED_OBSERVATION_SETTLE_FENCE_MARGIN_MS, budgetMs);
}

/**
 * The per-call loop budget from a tool's `settleTimeoutMs` argument (#17663),
 * or the default when the call carries none. The tool schema bounds the value;
 * anything else that reaches here is ignored rather than trusted.
 */
export function resolveEmbeddedObservationSettleBudgetMs(
  args: Record<string, unknown> | undefined,
): number {
  const requested = args?.settleTimeoutMs;
  if (
    typeof requested !== "number" ||
    !Number.isFinite(requested) ||
    requested < 0 ||
    requested > EMBEDDED_OBSERVATION_SETTLE_MAX_TIMEOUT_MS
  ) {
    return EMBEDDED_OBSERVATION_SETTLE_TIMEOUT_MS;
  }
  return requested;
}

/** Abort fence that fires only after the loop's own budget plus its margin. */
function createSettleFence(
  timer: Timer,
  budgetMs: number,
): { signal: AbortSignal; dispose(): void } {
  const controller = new AbortController();
  const handle = timer.setTimeout(
    () => controller.abort(new DOMException("The operation timed out.", "TimeoutError")),
    embeddedObservationSettleCapMs(budgetMs),
  );
  return { signal: controller.signal, dispose: () => timer.clearTimeout(handle) };
}

/** Thrown into the race when the capture deadline expires; never escapes {@link captureBounded}. */
class CaptureTimeoutError extends Error {}

/**
 * Take the observation's terminal screenshot under a deadline that starts now, so a capture queued
 * behind a stalled one cannot add that wait to the action (#19495). `adopted` is the settled
 * capture to screenshot; without it only the action's own pending capture runs. On expiry the
 * observation keeps its hierarchy without a screenshot and carries a warning; this never throws
 * for a timeout. Returns the capture's duration, or `undefined` when no capture was due.
 *
 * The capture writes to a private copy that is committed only when it finishes in time, so a
 * stalled capture that completes later cannot change the observation already returned.
 */
async function captureBounded(
  input: EmbeddedObservationSettleInput,
  adopted: ObserveResult | undefined,
  timer: Timer,
): Promise<number | undefined> {
  if (input.signal?.aborted) {
    // A cancelled request takes no screenshot; this only consumes the pending capture.
    await finalizePendingTerminalScreenshot(
      input.observation,
      input.observation,
      undefined,
      input.signal,
    );
    return undefined;
  }
  const pending = hasPendingTerminalScreenshot(input.observation);
  const target = adopted ?? input.observation;
  if (
    !pending &&
    (adopted === undefined || input.observation.screenshotCaptureAttempted !== true)
  ) {
    return undefined;
  }
  const startedAt = timer.now();
  const expired = new AbortController();
  const draft: ObserveResult = { ...target };
  const dropped = combineAbortSignals(input.signal, expired.signal);
  // The adopted tree takes a fresh capture; the action's own tree takes the capture deferred for it.
  const run =
    adopted === undefined
      ? pendingTerminalCapture(input.observation)
      : input.settleObserve.captureScreenshot?.bind(input.settleObserve);
  const capture = async (chosen: ObserveResult, signal?: AbortSignal): Promise<void> => {
    if (!run) {
      throw new Error("Terminal screenshot capture unavailable");
    }
    const live = combineAbortSignals(signal, dropped);
    live?.throwIfAborted();
    await run(chosen, live);
    // A capture that outlived the deadline or the request must not publish pixels the response left out.
    live?.throwIfAborted();
  };
  try {
    await raceWithDeadline(
      async (): Promise<void> => {
        if (pending) {
          await finalizePendingTerminalScreenshot(input.observation, draft, capture, input.signal);
          return;
        }
        // Screenshot policy already ran on the action. Its pixels cannot describe
        // this later tree: capture once under the adopted id, never on a poll.
        await captureChosenTerminalScreenshot(draft, capture, input.signal);
      },
      {
        timer,
        timeoutMs: embeddedObservationCaptureTimeoutMs(input.platform),
        signal: input.signal,
        label: "Terminal screenshot capture",
        timeoutError: () => new CaptureTimeoutError(),
        onTimeout: () =>
          expired.abort(new DOMException("The operation timed out.", "TimeoutError")),
      },
    );
    if (!dropped?.aborted) {
      commitCapture(target, draft);
    }
  } catch (error) {
    settleCaptureFailure(input, target, error);
  }
  return timer.now() - startedAt;
}

/** A timeout leaves the observation without pixels and a warning; a cancel is dropped; the rest is real. */
function settleCaptureFailure(
  input: EmbeddedObservationSettleInput,
  target: ObserveResult,
  error: unknown,
): void {
  if (error instanceof CaptureTimeoutError) {
    logger.warn(
      `[EmbeddedObservationSettle] terminal screenshot capture exceeded ${embeddedObservationCaptureTimeoutMs(input.platform)}ms; returning the observation without it`,
    );
    markCaptureTimedOut(target);
  } else if (input.signal?.aborted) {
    // The caller cancelled the request: no response is waiting for pixels, so the draft is
    // dropped, but the attempt still happened.
    target.screenshotCaptureAttempted = true;
    logger.debug("[EmbeddedObservationSettle] terminal screenshot capture cancelled");
  } else {
    throw error;
  }
}

/** The `captureMs` outcome field, omitted when no capture ran. */
function captureTiming(captureMs: number | undefined): { captureMs?: number } {
  return captureMs === undefined ? {} : { captureMs };
}

/** Make `to` match `from`, own keys and symbols included, deleting what `from` dropped. */
function commitCapture(to: ObserveResult, from: ObserveResult): void {
  for (const key of Reflect.ownKeys(to)) {
    if (!Object.hasOwn(from, key)) {
      Reflect.deleteProperty(to, key);
    }
  }
  for (const key of Reflect.ownKeys(from)) {
    Reflect.set(to, key, Reflect.get(from, key));
  }
}

/** The capture left no pixels on the observation; say why in the freshness warning. */
function markCaptureTimedOut(observation: ObserveResult): void {
  observation.screenshotCaptureAttempted = true;
  const { isFresh = true, warning } = observation.freshness ?? {};
  if (warning?.includes(EMBEDDED_OBSERVATION_CAPTURE_TIMEOUT_WARNING)) {
    return;
  }
  observation.freshness = {
    ...observation.freshness,
    isFresh,
    warning: [warning, EMBEDDED_OBSERVATION_CAPTURE_TIMEOUT_WARNING].filter(Boolean).join("; "),
  };
}

function adoptedObservationOutcome(
  input: EmbeddedObservationSettleInput,
  result: EmbeddedObservationSettleOutcome,
): EmbeddedObservationSettleOutcome {
  return terminalCaptureOutcome(input, {
    ...result,
    observation: mergeActionMetadata(input.observation, result.observation),
  });
}

const TERMINAL_CAPTURE_WARNING =
  "Post-action terminal screenshot/audit failed; retaining the chosen observation";

function isExplicitDisplay(observation: ObserveResult, args?: { display?: unknown }): boolean {
  return args?.display !== undefined || !!observation.display?.pinned;
}

/** The same explicit-panel evidence contract for adopted, kept and bypassed frames. */
function applyTerminalCaptureFailure(
  observation: ObserveResult,
  args?: { display?: unknown },
  signal?: AbortSignal,
  payload?: Record<string, unknown>,
): boolean {
  const strictDisplay = isExplicitDisplay(observation, args);
  if (!strictDisplay || signal?.aborted || !isTerminalScreenshotUnavailable(observation)) {
    return false;
  }
  const { isFresh = true, warning } = observation.freshness ?? {};
  observation.freshness = {
    ...observation.freshness,
    isFresh,
    warning: warning?.includes(TERMINAL_CAPTURE_WARNING)
      ? warning
      : [warning, TERMINAL_CAPTURE_WARNING].filter(Boolean).join("; "),
  };
  observation.settled = false;
  const error = terminalScreenshotCaptureError(observation);
  if (payload && payload.staleDisplay === undefined && error instanceof StaleDisplayError) {
    payload.staleDisplay = error.details;
  }
  return true;
}

function terminalCaptureOutcome(
  input: EmbeddedObservationSettleInput,
  outcome: EmbeddedObservationSettleOutcome,
): EmbeddedObservationSettleOutcome {
  const failed = applyTerminalCaptureFailure(outcome.observation, input.args, input.signal);
  return { ...outcome, settled: failed ? false : outcome.settled };
}

/** The gate's unsettled cause for the wire; never a stale one carried on the capture. */
function withUnsettledBy(
  observation: ObserveResult,
  outcome: EmbeddedObservationSettleOutcome,
): ObserveResult {
  const stamped: ObserveResult = { ...observation, unsettledBy: outcome.unsettledBy };
  if (outcome.unsettledBy === undefined) {
    delete stamped.unsettledBy;
  }
  return stamped;
}

/**
 * The ONLY fields the action's own capture may contribute to the merged
 * observation when the settle loop's capture is adopted.
 *
 * This list is deliberately a whitelist rather than the deletion list it
 * replaces. A deletion list has to enumerate every field `ObserveScreen`
 * derives from a hierarchy, and it grew once per review round as another one
 * was found: first the screen state it leaves UNSET on a destination that no
 * longer has it (`focusedElement`, `intentChooserDetected`, capture `error`s),
 * then `screenIdentity`, which an iOS destination without identity signals is
 * assigned as an explicit `undefined`, and which a stale value would let diff
 * mode read a cross-screen transition as same-screen. Every future
 * capture-derived field would join it, and the failure mode of forgetting one
 * is silent and wrong.
 *
 * Inverting it ends the series: the settled capture describes the screen and
 * therefore owns every capture-derived field by construction, including the
 * ones nobody has enumerated. What the settled capture cannot know is what the
 * ACTION did, and that set is small, closed, and greppable — the action
 * pipeline writes `gfxMetrics`/`perfTiming` (`BaseVisualChange`),
 * `selectedElements` (`TapOnElement`) and `displayedTimeMetrics` (`LaunchApp`)
 * onto the observation AFTER the observe, and a handler that ran its own
 * `waitFor` attaches the wait's own record. `performanceAudit` is here because
 * it measures the DEVICE across the action window (fps, jank, touch latency),
 * not the tree; `accessibilityAudit` deliberately is NOT — see
 * {@link dropStaleAccessibilityAudit}.
 *
 * Anything NOT listed here — `rawViewHierarchy`, `observeScope`,
 * `recompositionSummary`, `freshness`, `screenIdentity`, … — is capture-derived
 * and comes from the settled capture or not at all.
 */
const ACTION_AUTHORED_OBSERVATION_METADATA = [
  "gfxMetrics",
  "perfTiming",
  "perfTimingTruncated",
  "perfSnapshot",
  "selectedElements",
  "displayedTimeMetrics",
  "performanceAudit",
  // A handler-run `waitFor`'s own record of what it waited for and found
  // (`openLink`'s integrated wait, #3490 §5). It describes the wait, not the
  // screen, so the settled capture has no opinion about it.
  "awaitedElement",
  "awaitDuration",
  "awaitTimeout",
  "matched",
  "timedOut",
  "timeoutReason",
  "polls",
  "waitMs",
  "matchedElement",
  "candidates",
] as const;

/**
 * Fold the action's own metadata onto the settled capture, so the fresh
 * hierarchy and everything derived from it wins while metadata only the ACTION
 * could attach survives.
 *
 * Built FROM the settled capture, not from the action's: the settle loop
 * re-reads the screen through `ObserveScreen`, which knows nothing about the
 * action that ran, so only {@link ACTION_AUTHORED_OBSERVATION_METADATA} may be
 * carried across — and only into a slot the settled capture left empty.
 *
 * Keys the settled capture carries with an explicit `undefined` value are
 * dropped rather than copied: `ObserveScreen` assigns `undefined` where a
 * screen simply does not have something (no focused node, no identity
 * signals), and the contract downstream is absence, not a present-but-undefined
 * key.
 */
function mergeActionMetadata(
  actionObservation: ObserveResult,
  settledObservation: ObserveResult,
): ObserveResult {
  const merged = Object.fromEntries(
    Object.entries(settledObservation).filter(([, value]) => value !== undefined),
  ) as ObserveResult;
  if (terminalScreenshotUnavailable in settledObservation) {
    Object.assign(merged, {
      [terminalScreenshotUnavailable]: settledObservation[terminalScreenshotUnavailable],
    });
  }
  for (const field of ACTION_AUTHORED_OBSERVATION_METADATA) {
    if (merged[field] === undefined && actionObservation[field] !== undefined) {
      Object.assign(merged, { [field]: actionObservation[field] });
    }
  }
  if (actionObservation.display?.pinned) {
    merged.display = { ...merged.display, pinned: true };
  }
  dropStaleAccessibilityAudit(actionObservation, merged);
  return merged;
}

/**
 * An accessibility audit belongs to the hierarchy it was run against, so it
 * cannot cross over with the rest of the action's metadata.
 *
 * `AccessibilityAuditor.run` derives the audit's elements, violations,
 * contrast fingerprints and screen id from the observation's OWN
 * `viewHierarchy` (plus the screenshot cached alongside it). The settle poll
 * passes `skipAccessibilityAudit: true`, so an adopted capture never brings an
 * audit of its own — and carrying the original's across would pair a settled
 * tree with violations counted on a half-inflated or cross-screen one: element
 * ids that no longer resolve, and "passed"/"failed" verdicts about a screen the
 * client is not looking at. A false audit is worse than no audit.
 *
 * A requested terminal screenshot can supply a new audit of the adopted frame
 * through ObserveScreen's capture seam. Otherwise the poll takes no screenshot,
 * and re-running the audit would charge the action a screenshot it did not ask
 * for. So the old audit is dropped, and its absence is recorded rather
 * than silent: `accessibilityAuditSkipped` tells a caller who explicitly
 * enabled auditing that this observation has no audit BECAUSE the gate replaced
 * the capture, and that a standalone `observe` will produce one for the settled
 * screen.
 */
function dropStaleAccessibilityAudit(
  actionObservation: ObserveResult,
  merged: ObserveResult,
): void {
  if (merged.accessibilityAudit !== undefined) {
    return;
  }
  if (actionObservation.accessibilityAudit === undefined) {
    return;
  }
  merged.accessibilityAuditSkipped = "settled_capture_adopted";
}

export interface EmbeddedObservationSettleContext {
  name: string;
  args?: Record<string, unknown>;
  /** Internal tool-to-tool calls are never gated and never stamped. */
  internal: boolean;
  /**
   * Build the settle delegate for the resolved device, or `undefined` when no
   * device is available (direct/no-device calls). Called lazily so a non-gated
   * action never constructs one.
   */
  createSettleObserve: () => SettleObserve | undefined;
  signal?: AbortSignal;
  /** Drives the settle gate's abort fence; defaults to the real clock. */
  timer?: Timer;
  /** Screenshot/hierarchy lag above which the pair is marked mismatched (#17765). */
  screenshotHierarchyLagThresholdMs?: number;
  /** The resolved device's platform, which decides the lag's clock fallback (#17787). */
  platform?: Platform;
  /** The resolved device's inventory outcome; see {@link EmbeddedObservationSettleInput.device}. */
  device?: Pick<BootedDevice, typeof displayInventoryOutcome>;
}

/**
 * The action's embedded observation, or `undefined` when the payload carries
 * none in a usable shape (absent, primitive, or an array).
 */
function readEmbeddedObservation(payload: Record<string, unknown>): ObserveResult | undefined {
  const observation = payload.observation;
  if (!observation || typeof observation !== "object" || Array.isArray(observation)) {
    return undefined;
  }
  return observation as ObserveResult;
}

/**
 * The handler's OWN stability verdict for the capture it is returning, or
 * `undefined` when it published none.
 *
 * Only a real boolean counts. The absence of `settled` is what every ordinary
 * action tool's payload looks like, and a non-boolean value is not a verdict
 * either — both must still be gated, rather than being read as a quiet
 * `false` that this gate would then feel free to overturn.
 */
function readHandlerSettledVerdict(payload: Record<string, unknown>): boolean | undefined {
  return typeof payload.settled === "boolean" ? payload.settled : undefined;
}

/**
 * Apply {@link settleEmbeddedObservation} to a completed action-tool envelope
 * in place, stamping `observation.settled` so a client can tell a
 * stability-checked capture from an unchecked one without guessing (issue
 * #6866). Runs BEFORE `finalizeToolResponse`, so the settled hierarchy is what
 * the session caches, diffs against, and projects to the skeleton.
 *
 * A complete no-op for `observe` (which owns its own `waitFor` settle at the
 * payload top level), for internal calls, and for a payload with no embedded
 * observation. A FAILED action is still stamped — it just is not re-observed,
 * so the tool pipeline can call this unconditionally.
 */
export async function settleEmbeddedObservationInResponse(
  response: unknown,
  ctx: EmbeddedObservationSettleContext,
): Promise<void> {
  try {
    await settleEmbeddedObservationResponse(response, ctx);
  } finally {
    const view = readToolEnvelopePayload(response);
    const observation = view && readEmbeddedObservation(view.payload);
    if (
      view &&
      observation &&
      (await finalizePendingTerminalScreenshot(observation, observation, undefined, ctx.signal))
    ) {
      writeToolEnvelopePayload(view, view.payload);
    }
    await finalizePendingPostActionCaptures();
    if (view && observation && markTerminalEvidence(observation, view.payload, ctx)) {
      writeToolEnvelopePayload(view, view.payload);
    }
  }
}

/**
 * Mark the published frame's final evidence state: a failed explicit-panel capture,
 * and how far its screenshot trails its hierarchy (#17765). Returns whether it changed.
 */
function markTerminalEvidence(
  observation: ObserveResult,
  payload: Record<string, unknown>,
  ctx: EmbeddedObservationSettleContext,
): boolean {
  const failed = applyTerminalCaptureFailure(observation, ctx.args, ctx.signal, payload);
  const stamped =
    !ctx.internal &&
    ctx.name !== "observe" &&
    stampScreenshotHierarchyLag(observation, {
      thresholdMs: ctx.screenshotHierarchyLagThresholdMs,
      platform: ctx.platform,
    });
  return failed || stamped;
}

async function settleEmbeddedObservationResponse(
  response: unknown,
  ctx: EmbeddedObservationSettleContext,
): Promise<void> {
  if (ctx.internal || ctx.name === "observe") {
    return;
  }
  const view = readToolEnvelopePayload(response);
  if (!view) {
    return;
  }
  const observation = readEmbeddedObservation(view.payload);
  if (!observation) {
    return;
  }
  // A handler that ran its OWN stability wait publishes the verdict at the
  // payload top level (`systemTray({action: "tap"})` polls for a changed
  // hierarchy that then stays structurally stable; `openLink`'s `waitFor` +
  // `settled` does the same). That verdict describes the capture the handler is
  // returning, and it is strictly better evidence than this gate's default
  // `false` for an action class the gate does not recognise. Honour it rather
  // than stamping a contradiction into the same response.
  const handlerSettled = readHandlerSettledVerdict(view.payload);
  if (view.payload.success === false) {
    await finalizePendingTerminalScreenshot(observation, observation, undefined, ctx.signal);
    // The action failed; re-observing would buy the client nothing and would
    // charge a settle budget to an error path. The capture it did return is
    // still an action observation, so it carries the honest verdict for a
    // capture that never faced a stability check (e.g. `sendKeys` stopping on a
    // failed command but keeping its post-command observation).
    writeToolEnvelopePayload(view, {
      ...view.payload,
      observation: { ...observation, settled: handlerSettled ?? false },
    });
    return;
  }

  if (handlerSettled !== undefined) {
    await finalizePendingTerminalScreenshot(observation, observation, undefined, ctx.signal);
    // The handler already ran a stability wait against THIS capture, so there
    // is nothing left for this gate to establish — whichever way that wait
    // came out.
    //
    // `true`: running the gate anyway would spend a second settle budget on a
    // screen that is done moving, and on a screen that never reaches
    // structural stability (a ticking clock) it would time out, adopt a later
    // frame, and stamp `observation.settled: false` underneath the
    // payload-level `settled: true` the handler published.
    //
    // `false` (the handler's wait TIMED OUT — `openLink`'s integrated settle):
    // the same gate would re-observe and, if the screen happened to stabilise
    // inside its own one-second window, REPLACE the capture and stamp
    // `observation.settled: true` underneath the payload-level `settled:
    // false`, while the handler's wait metadata (`awaitedElement`,
    // `awaitDuration`, `awaitTimeout`) still describes the capture that is no
    // longer there.
    //
    // Either way that is one response carrying two contradictory verdicts. A
    // handler verdict is never downgraded — and never silently overturned
    // upward either (#6890 review); the coherent way to honour it is to leave
    // the capture it describes in place and publish it verbatim.
    writeToolEnvelopePayload(view, {
      ...view.payload,
      observation: { ...observation, settled: handlerSettled },
    });
    return;
  }

  const actionClass = classifyObservationAction(ctx.name, ctx.args);
  const settleObserve = isSettleGatedActionClass(actionClass)
    ? ctx.createSettleObserve()
    : undefined;
  if (isSettleGatedActionClass(actionClass) && !settleObserve) {
    // No device to re-observe with. Leave the response exactly as the handler
    // built it rather than stamping a gate verdict that was never evaluated.
    await finalizePendingTerminalScreenshot(observation, observation, undefined, ctx.signal);
    writeToolEnvelopePayload(view, view.payload);
    return;
  }

  const outcome = settleObserve
    ? await settleEmbeddedObservation({
        actionClass,
        observation,
        args: ctx.args,
        device: ctx.device,
        settleObserve,
        platform: ctx.platform,
        signal: ctx.signal,
        timer: ctx.timer,
        budgetMs: resolveEmbeddedObservationSettleBudgetMs(ctx.args),
      })
    : { observation, settled: false };

  await finalizePendingTerminalScreenshot(observation, outcome.observation, undefined, ctx.signal);
  writeToolEnvelopePayload(view, {
    ...view.payload,
    observation: {
      ...withUnsettledBy(outcome.observation, outcome),
      settled: outcome.settled,
      ...settleTiming(outcome),
    },
  });
}

/** Gate timing for the wire, omitting fields the gate did not measure. */
function settleTiming(
  outcome: EmbeddedObservationSettleOutcome,
): Pick<ObserveResult, "settleMs" | "settlePolls" | "captureMs"> {
  return {
    ...(outcome.settleMs === undefined ? {} : { settleMs: outcome.settleMs }),
    ...(outcome.settlePolls === undefined ? {} : { settlePolls: outcome.settlePolls }),
    ...captureTiming(outcome.captureMs),
  };
}
