import type { ObserveResult } from "../../../models";
import type { HierarchyLayer } from "../../../models/HierarchyLayer";
import { ActionableError } from "../../../models/ActionableError";
import type { KeyEventPlan } from "../../../utils/android-cmdline-tools/asciiKeyEvents";
import {
  getFocusedTextFieldIdentity,
  hasFocusedTextInput,
  hasTextFieldWithIdentity,
} from "../ClearText";
import { focusedImeFieldClass } from "../imeFailureDiagnostics";
import { AUTO_MOBILE_IME_ID } from "../AndroidImeCatalog";
import { getCapturedKeyboard } from "../../observe/output/elementProvenance";
import {
  NoFocusedEditableError,
  isPrintableAscii,
  segmentGraphemes,
  type FocusHierarchyQuality,
  type NoFocusEvidence,
} from "./AndroidTypingConstants";
import type { Timer } from "../../../utils/SystemTimer";
import type {
  ResolvedSendKeysTypingMode,
  SendKeysObserver,
  SendKeysOperation,
  SendKeysTypingMode,
} from "../SendKeys";

type AndroidSendKeysTypingMode = Exclude<ResolvedSendKeysTypingMode, "xcuiTypeText">;

const AUTO_MOBILE_IME_PACKAGE = AUTO_MOBILE_IME_ID.split("/")[0];

/**
 * How long the focus pre-check keeps re-reading after the previous command in the same call
 * committed to a field: a composer that re-renders after a commit can drop focus briefly (#19496).
 */
export const FOCUS_RECHECK_WINDOW_MS = 500;
/** The pause between focus re-reads inside {@link FOCUS_RECHECK_WINDOW_MS}. */
export const FOCUS_RECHECK_INTERVAL_MS = 100;

/** Per-command focus pre-check context from the sendKeys call. */
export interface FocusReadOptions {
  signal?: AbortSignal;
  display?: string;
  /** The previous command in this sendKeys call typed into a field successfully (#19496). */
  afterSameCallCommit?: boolean;
  onObservation?: (observation: ObserveResult, imeFallbackKeyboard: string | undefined) => void;
}

/**
 * The on-screen keyboard package when Auto cannot use the AutoMobile IME on this device: an
 * Android XR device shows another keyboard while no focused editable field is readable. The IME
 * commit is verified against that field, so it can never succeed there; the accessibility path
 * finds the input itself (#17801). Phones keep the AutoMobile IME as the default even when
 * Gboard is visible and focus is unreadable (a WebView or Compose field), per #16428.
 *
 * `isAndroidXr` is the shared XR predicate, asked last so the common phone states never probe.
 */
export async function unusableImeKeyboard(
  observation: ObserveResult,
  isAndroidXr: (observation: ObserveResult) => Promise<boolean>,
): Promise<string | undefined> {
  // A raw observation carries the keyboard the capture vouched for on `elements`; the
  // top-level field is only filled in by output sanitization.
  const keyboard =
    observation.keyboard ??
    (observation.elements ? getCapturedKeyboard(observation.elements) : undefined);
  if (!keyboard?.visible || keyboard.package === AUTO_MOBILE_IME_PACKAGE) {
    return undefined;
  }
  const hierarchy = observation.viewHierarchy;
  if (hierarchy && hasFocusedTextInput(hierarchy)) {
    return undefined;
  }
  return (await isAndroidXr(observation)) ? keyboard.package : undefined;
}

/** The client-facing note on a command Auto delivered through accessibility instead (#17801). */
export function autoA11yFallbackWarning(keyboardPackage: string): string {
  return (
    `Auto mode typed through accessibility: the on-screen keyboard is ${keyboardPackage}, ` +
    "not the AutoMobile IME, and no focused editable field is readable, so the IME path " +
    "cannot be used on this device."
  );
}

/** Leads a command's warning with the fallback note when Auto routed to `a11y` (#17801). */
export function noteAutoA11yFallback(
  result: { warning?: string },
  imeFallbackKeyboard: string | undefined,
): void {
  if (imeFallbackKeyboard !== undefined) {
    result.warning = [autoA11yFallbackWarning(imeFallbackKeyboard), result.warning]
      .filter(Boolean)
      .join(" ");
  }
}

export interface PasswordRoutingDeps {
  platform(): string;
  /** The shared XR predicate (`isAndroidXr`) for this device, given the observation it read. */
  isAndroidXr(observation: ObserveResult, signal?: AbortSignal): Promise<boolean>;
  observer: Pick<SendKeysObserver, "execute">;
  targetLayer(): HierarchyLayer | undefined;
  resolveMode(requestedMode: SendKeysTypingMode): AndroidSendKeysTypingMode;
  supportsImePasswordCommit(): Promise<boolean>;
  getEventAllKeyEventPlan(grapheme: string): Promise<KeyEventPlan | null>;
  hasFocusedPasswordField(hierarchy: NonNullable<ObserveResult["viewHierarchy"]>): boolean;
  timer: Pick<Timer, "now" | "sleep">;
}

/**
 * Password-field routing for Auto typing: decides the mode, and verifies that a password insert
 * can be delivered as key events before anything is typed. Moved out of
 * DefaultSendKeysCommandExecutor unchanged (#11840).
 */
export class PasswordRouting {
  /** The focused field the last passing pre-check saw; read only after a same-call commit. */
  private lastFocusedField: string | undefined;

  constructor(private readonly deps: PasswordRoutingDeps) {}

  async resolveAutoPasswordMode(
    requestedMode: SendKeysTypingMode,
    operation: SendKeysOperation,
    { signal, display, afterSameCallCommit }: FocusReadOptions = {},
  ): Promise<{
    mode: AndroidSendKeysTypingMode;
    focusedInputVerified: boolean;
    verifyPasswordDeliverable: boolean;
    focusedFieldClass?: string | null;
    passwordField?: boolean;
    /** Set when Auto routed to `a11y` because the AutoMobile IME cannot be used (#17801). */
    imeFallbackKeyboard?: string;
  }> {
    if (this.deps.platform() !== "android" || requestedMode !== "auto") {
      return {
        mode: this.deps.resolveMode(requestedMode),
        focusedInputVerified: false,
        verifyPasswordDeliverable: false,
      };
    }
    let focusedFieldClass: string | null = null;
    let imeFallbackKeyboard: string | undefined;
    const password = await this.isFocusedAndroidPasswordField(operation, {
      signal,
      display,
      afterSameCallCommit,
      onObservation: (observation, fallbackKeyboard) => {
        focusedFieldClass = focusedImeFieldClass(observation);
        imeFallbackKeyboard = fallbackKeyboard;
      },
    });
    const focusedInputVerified = password !== undefined;
    if (imeFallbackKeyboard !== undefined) {
      return {
        mode: "a11y",
        focusedInputVerified,
        verifyPasswordDeliverable: false,
        focusedFieldClass,
        imeFallbackKeyboard,
      };
    }
    if (password && (await this.deps.supportsImePasswordCommit())) {
      // The CtrlProxy IME commits and clears password fields like any other field.
      return {
        mode: "ime",
        focusedInputVerified,
        verifyPasswordDeliverable: false,
        focusedFieldClass,
        passwordField: true,
      };
    }
    return {
      mode: password ? (operation === "insert" ? "eventAll" : "a11y") : "ime",
      focusedInputVerified,
      verifyPasswordDeliverable: password === true && operation === "insert",
      focusedFieldClass,
      ...(password ? { passwordField: true } : {}),
    };
  }

  async verifyPasswordRouting(
    routing: { verifyPasswordDeliverable: boolean },
    text: string,
    signal?: AbortSignal,
  ): Promise<void> {
    if (routing.verifyPasswordDeliverable) {
      await this.requirePasswordTextDeliverable(text, signal);
    }
  }

  /**
   * Auto insert into a password field is delivered as key events, because CtrlProxy refuses
   * `request_insert_text` on password fields. A character with no key event (non-ASCII, or an
   * uppercase letter / shifted symbol below API 31) would be refused mid-run after the earlier
   * characters were already typed (#9941). Decide up front so nothing is typed in that case.
   */
  async requirePasswordTextDeliverable(text: string, signal?: AbortSignal): Promise<void> {
    const undeliverable: string[] = [];
    for (const grapheme of segmentGraphemes(text)) {
      signal?.throwIfAborted();
      if (!(await this.deps.getEventAllKeyEventPlan(grapheme))) {
        undeliverable.push(grapheme);
      }
    }
    if (undeliverable.length === 0) {
      return;
    }
    // Never name the characters: they are part of a password.
    const nonAscii = undeliverable.filter((grapheme) => !isPrintableAscii(grapheme)).length;
    const reasons = [
      ...(nonAscii > 0 ? [`${nonAscii} non-ASCII (no key event exists)`] : []),
      ...(undeliverable.length > nonAscii
        ? [
            `${undeliverable.length - nonAscii} uppercase or shifted (key events need Android 12, API 31, or newer)`,
          ]
        : []),
    ];
    throw new ActionableError(
      `Nothing was typed: the text for the focused password field contains ${undeliverable.length} character(s) that cannot be sent as key events on this device (${reasons.join("; ")}), and Android password fields refuse text insertion, so typing would leave part of the password entered. Use operation: "replace" to set the whole value at once.`,
    );
  }

  async isFocusedAndroidPasswordField(
    operation: SendKeysOperation,
    { signal, display, afterSameCallCommit, onObservation }: FocusReadOptions = {},
  ): Promise<boolean | undefined> {
    // Only a same-call commit makes a transient focus drop plausible (#19496).
    const previousField = afterSameCallCommit ? this.lastFocusedField : undefined;
    this.lastFocusedField = undefined;
    const startedAt = this.deps.timer.now();
    for (let reads = 1; ; reads++) {
      const read = await this.readFocus(signal, display, onObservation);
      if (read.hierarchy && hasFocusedTextInput(read.hierarchy)) {
        this.lastFocusedField = getFocusedTextFieldIdentity(read.hierarchy);
        return this.deps.hasFocusedPasswordField(read.hierarchy);
      }
      // Auto insert already reads focus for password routing. Reject before dispatch
      // rather than trusting an IME acknowledgement with no readable editable target,
      // unless another keyboard shows that the accessibility path is the one to use.
      if (
        operation !== "insert" ||
        this.deps.targetLayer() === "prototype" ||
        read.imeFallbackKeyboard !== undefined
      ) {
        // Replace still dispatches; distinguish absent focus from a focused non-password field.
        return undefined;
      }
      const recheckMs = this.deps.timer.now() - startedAt;
      if (!afterSameCallCommit || recheckMs + FOCUS_RECHECK_INTERVAL_MS > FOCUS_RECHECK_WINDOW_MS) {
        throw new NoFocusedEditableError(
          noFocusEvidence(read.observation, { reads, recheckMs, previousField }),
        );
      }
      await this.deps.timer.sleep(FOCUS_RECHECK_INTERVAL_MS);
      signal?.throwIfAborted();
    }
  }

  /** One fresh hierarchy read for the focus pre-check, with the fallback keyboard it implies. */
  private async readFocus(
    signal: AbortSignal | undefined,
    display: string | undefined,
    onObservation?: (observation: ObserveResult, imeFallbackKeyboard: string | undefined) => void,
  ): Promise<{
    observation: ObserveResult;
    hierarchy: ObserveResult["viewHierarchy"];
    imeFallbackKeyboard: string | undefined;
  }> {
    const observation = await this.deps.observer.execute({
      signal,
      freshness: "fresh",
      skipScreenshot: true,
      ...(display === undefined ? {} : { display }),
    });
    const imeFallbackKeyboard =
      this.deps.targetLayer() === "prototype"
        ? undefined
        : await unusableImeKeyboard(observation, (observed) =>
            this.deps.isAndroidXr(observed, signal),
          );
    onObservation?.(observation, imeFallbackKeyboard);
    return { observation, hierarchy: observation.viewHierarchy, imeFallbackKeyboard };
  }
}

/**
 * Whether the observation could be trusted to show focus: a missing hierarchy, or one the
 * observer itself marked not fresh, cannot tell lost focus from an observation problem.
 */
export function focusHierarchyQuality(observation: ObserveResult): FocusHierarchyQuality {
  if (!observation.viewHierarchy) {
    const reason = observation.freshness?.unavailableReason;
    return {
      kind: "degraded",
      reason: `no view hierarchy was returned${reason ? `: ${reason}` : ""}`,
    };
  }
  const freshness = observation.freshness;
  if (freshness?.isFresh === false) {
    const detail = [freshness.category, freshness.warning].filter(Boolean).join(": ");
    return { kind: "degraded", reason: detail || "the observation was not fresh" };
  }
  return { kind: "fresh" };
}

function noFocusEvidence(
  observation: ObserveResult,
  {
    reads,
    recheckMs,
    previousField,
  }: { reads: number; recheckMs: number; previousField: string | undefined },
): NoFocusEvidence {
  const hierarchy = observation.viewHierarchy;
  return {
    hierarchy: focusHierarchyQuality(observation),
    reads,
    recheckMs,
    ...(previousField === undefined || !hierarchy
      ? {}
      : {
          previousField: hasTextFieldWithIdentity(hierarchy, previousField) ? "present" : "missing",
        }),
  };
}
