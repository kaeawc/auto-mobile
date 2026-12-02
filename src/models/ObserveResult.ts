import type { RangeValue } from "./RangeValue";
import type { DeviceLockUnknown } from "./DeviceLockState";
import { Element } from "./Element";
import type { ElementBounds } from "./ElementBounds";
import { DeviceLockState } from "./DeviceLockState";
import { ScreenSize } from "./ScreenSize";
import { SystemInsets } from "./SystemInsets";
import { ActiveWindowInfo } from "./ActiveWindowInfo";
import {
  ViewHierarchyResult,
  type CtrlProxyIncompleteReason,
  type HierarchyUnavailableReason,
} from "./ViewHierarchyResult";
import type { TimingData } from "./TimingData";
import { GfxMetrics } from "./GfxMetrics";
import { PerfSnapshot } from "./PerfSnapshot";
import { BackStackInfo } from "./BackStack";
import type { PerformanceAuditResult } from "./PerformanceAuditResult";
import { AccessibilityAuditResult } from "./AccessibilityAudit";
import { RecompositionSummary } from "./Recomposition";
import { DisplayedTimeMetric } from "./DisplayedTimeMetric";
import { SelectedElement } from "./SelectedElement";
import { RawViewHierarchyResult } from "./RawViewHierarchyResult";
import type { MediaView } from "./MediaView";
import type { ObserveError } from "./ObserveError";
import type { AudioInputDiagnostic } from "./AudioInputDiagnostic";
import type { LayoutWarnings, ObservationInsets } from "./ObservationInsets";
import type { ObserveScopeMetadata } from "./ObserveScope";
import type { SemanticLink } from "./SemanticLink";
import type { DisplayPanel, DisplayRef } from "./DisplayPanel";
import type { SnapshotReference } from "./SnapshotReference";

/** Output-only screen dimensions with an optional coordinate-unit marker. */
export interface ScreenSizeWithUnits extends ScreenSize {
  units?: ObservationInsets["units"];
}

export interface PredictionTarget {
  text?: string;
  elementId?: string;
  contentDesc?: string;
  container?: {
    text?: string;
    elementId?: string;
    contentDesc?: string;
  };
  lookFor?: {
    text?: string;
    elementId?: string;
    contentDesc?: string;
  };
}

export interface PredictedAction {
  action: string;
  target: PredictionTarget;
  predictedScreen: string;
  predictedElements?: string[];
  confidence: number;
}

export interface InteractablePrediction {
  elementId?: string;
  elementText?: string;
  elementContentDesc?: string;
  predictedOutcome?: {
    screenName: string;
    basedOn: "navigation_graph";
  };
}

export interface Predictions {
  likelyActions: PredictedAction[];
  interactableElements: InteractablePrediction[];
}

/**
 * A single actionable affordance a skeleton entry exposes (issue #4388).
 * Derived from view-hierarchy attributes: `clickable` → `tap`,
 * `long-clickable` → `long-press`, `scrollable` → `scroll`, `checkable` →
 * `toggle` (carries `checked`), a focusable editable field → `input`, and a range widget → `adjust`.
 */
export type Affordance = "tap" | "long-press" | "input" | "scroll" | "toggle" | "adjust";

/**
 * One row of the Interactable Skeleton Projection (issue #4388): a flat,
 * actionable-only summary of a screen. `elementId` / `label` map directly onto
 * the `tapOn` selector union (`elementId` / `text`), so an agent reads the
 * skeleton and issues `tapOn({ elementId })` with no new selector semantics
 * and no key rename (issue #6153). Bounds are always the compact
 * `[left, top, right, bottom]` tuple.
 */
export interface SkeletonElement {
  /** `resource-id ?? view-id` (the stable content-hash id from #3228). */
  elementId?: string;
  /**
   * `text ?? content-desc`, else the hoisted primary text of descendants (issue
   * #5869). A clickable container whose own node carries no text/content-desc
   * (the standard Android `clickable container > TextView` preference-row layout)
   * takes the top-most descendant text as its label, so the row is no longer
   * `label: null`.
   */
  label?: string;
  /**
   * Secondary descendant text hoisted onto a clickable row (issue #5869): the
   * remaining descendant text after `label`, joined with `", "`. Present only
   * when a clickable container encloses text beyond its primary label — e.g. a
   * preference row's summary line or an alarm's day-of-week schedule — so compact
   * state text is not lost. Omitted when there is no secondary text.
   *
   * An Android text field that has entered text carries its distinct hint here (the
   * label stays the entered text), so the placeholder it was addressed by before
   * typing remains visible (issue #9346).
   */
  sublabel?: string;
  /** Compose test tag, when supplied by the app; usable as the stable owner key for `subtext`. */
  testTag?: string;
  /** Embedded accessibility links, omitted unless this element exposes one. */
  semanticLinks?: SemanticLink[];
  /** Compact bounds tuple `[left, top, right, bottom]`. */
  bounds: [number, number, number, number];
  /** Android XR SpatialPanel observations only; panel bounds are not screen coordinates. */
  boundsSpace?: "panel" | "window";
  /** visionOS ornament-local bounds: tap by label/identifier, never coordinates. */
  space?: "ornament";
  /** Actionable affordances, in canonical order tap, long-press, input, scroll, toggle, adjust. */
  affordances: Affordance[];
  /** Fully covered by the Android IME window or the visible iOS keyboard, or an iOS row with no visible tap area: off screen, under a navigation/status/tab bar, scrolled out of its scroll container, or covered by another control; this row has no actionable affordance. */
  occluded?: true;
  /**
   * Less than half of this actionable row is visible: the rest is outside an enclosing scroll
   * container, under the keyboard or an Android app bar, or (iOS) off screen (#19469). Prefer another row or scroll first.
   */
  clipped?: true;
  /**
   * An actionable row with no label of its own and none on any descendant (#19469). A row
   * without its own text takes its first labelled descendant's text as `label` instead.
   */
  unlabeled?: true;
  /** Present only for a `toggle` affordance: the current checked state. */
  checked?: boolean;
  /** Numeric accessibility state for a range widget, when available. */
  range?: RangeValue;
  /**
   * AutoMobile prototype rows only (rows from CtrlProxy's own prototype windows): the selected tab or
   * option (#10446). App rows never carry it, as observe output for apps is unchanged.
   */
  selected?: true;
  /** AutoMobile prototype rows only: the node's state description, e.g. a pager's `Page 1 of 3`. */
  state?: string;
  /** Explicit disabled state on either platform; omitted means enabled. */
  enabled?: false;
  /**
   * Disambiguator (issue #6221 item 2), present when a replay-eligible row's
   * `elementId`, or id-less `label`, repeats among other replay-eligible rows.
   * Replay eligibility requires valid bounds and an affordance; a known viewport
   * excludes off-screen rows unless raw element search is enabled. Pass `index`
   * verbatim to `tapOn({ selector, index })`; it is the 0-based rank among eligible
   * selector matches in tapOn's order (topmost window first, then smallest area),
   * not screen order.
   */
  index?: number;
}

export type ScreenIdentitySource = "heuristic" | "sdk";
export type ScreenIdentityConfidence = "high" | "medium" | "low";

export interface ScreenIdentity {
  platform: "ios" | "android";
  source: ScreenIdentitySource;
  confidence: ScreenIdentityConfidence;
  key: string;
  components: {
    bundleId?: string;
    /** SDK-reported destination / route, when the app integrates AutoMobileSDK. */
    navigationRoute?: string;
    navigationTitle?: string;
    selectedTab?: string;
    /** SDK-reported modal or sheet presentation route, when available. */
    presentation?: string;
    modalClass?: string;
    modalTitle?: string;
    focusedElementId?: string;
    keyboardVisible?: boolean;
  };
}

/**
 * Represents the result of observing the device state
 */
/** Which backend produced an iOS observation or action (#5159). */
export type ObservationBackend = "sdk" | "xctest";
/** Why XCTest stood in for the SDK observation bridge (#5159). */
export type ObservationFallbackReason = "unavailable" | "unsupported";

/**
 * One node that kept a stability check from settling (#19123). `field` is the first attribute
 * that changed, or `added`/`removed` for a node that appeared or disappeared, or the name of a
 * changed top-level field (then without `elementId`/`label`).
 */
export interface UnsettledNode {
  elementId?: string;
  label?: string;
  field: string;
}

export type ObserveResult = {
  /** Applies to all UI content in this payload, including raw trees and projected labels. */
  importedPrototypeContent?: import("./ImportedPrototypeContent").ImportedPrototypeContent;
  /** Physical panel represented by this capture; always present on emitted observations. */
  display: DisplayRef;
  /** Opt-in Android display:"all" aggregate; the proposed additive shape (#8256). */
  displays?: DisplayObservation[];
  /** Other known physical panels, only present when inventory has multiple panels. */
  otherDisplays?: Array<
    Pick<DisplayPanel, "key" | "role"> & {
      size: DisplayPanel["sizePx"];
      /** Unit of `size`: iOS panels are converted to points like `screenSize`; Android stays in pixels. */
      units: "points" | "physical-pixels";
    }
  >;
  /** INTERNAL-ONLY: display transition revision when this capture completed. */
  displayRevision?: number;
  /** Short-lived full-screen coordinate reference for a later tapAt call. */
  snapshotReference?: SnapshotReference;
  /** Missing capture precondition names; only present when a session observe could not produce a reference. */
  snapshotReferenceUnavailable?: string[];
  /**
   * Server-generated identity for this exact observe invocation. It remains
   * attached while deferred post-processing enriches the same result, allowing
   * cache writes to update that capture in place.
   */
  observationId: string;

  /**
   * The concrete device this observation resolved to and ran against (issue
   * #7018). The registry resolves a `platform` request to one device
   * internally; surfacing that resolved id lets a client construct the
   * observation-scoped screenshot resource URI, which needs BOTH `deviceId` and
   * `observationId`. Optional on the model — recorded captures that predate the
   * field omit it, and in-memory literals need not set it — while the advertised
   * output schema requires it on the wire (see `requireObservationJoinKeysOnTheWire`).
   */
  deviceId?: string;

  /**
   * Fully-encoded observation-scoped screenshot resource URI for this exact
   * observation (issue #7018), built from `deviceId` + `observationId` via the
   * shared `buildObservationScreenshotUri` encoder so it round-trips to the
   * `automobile:observation/{deviceId}/{observationId}/screenshot` resource
   * template. Populated on the wire at the serialization chokepoint
   * (`finalizeToolResponse`), not by the capture pipeline; optional on the model
   * for the same reason `deviceId` is.
   */
  observationScreenshotResourceUri?: string;

  /**
   * INTERNAL-ONLY: whether this exact observation started a screenshot capture
   * attempt (issue #7018 review). The serialization boundary uses it to decide
   * whether to advertise `observationScreenshotResourceUri`, then removes it
   * before the observation reaches the wire.
   */
  screenshotCaptureAttempted?: boolean;

  /**
   * Set by `observe` with `layer: "app"` while an AutoMobile prototype is on screen and the
   * observation carries a screenshot (issue #9305). False when the capture was taken with the
   * prototype hidden device-side (`screenshot_hide_prototype_v1`); true when the device could not hide
   * it, so the screenshot and any crop still show the prototype over the app. The capture stamps
   * false when it asks for hiding; observe reports the field only in the prototype-showing case.
   */
  screenshotIncludesPrototype?: boolean;

  /** Whether this observation's requested settled screenshot was validated on disk. */
  screenshotSettled?: boolean;
  /** Short capture failure detail when an env/flag-driven settled capture fails. */
  screenshotSettledError?: string;
  /** Orientation of screenshot bytes: iOS framebuffer native, Android display. */
  screenshotOrientation?: "native" | "display";
  /** Full screenshot raster as written, including encoding/downscaling. */
  screenshotImageSize?: { width: number; height: number };
  screenshotPixelsPerNativeUnit?: { x: number; y: number };
  screenshotScaleProvenance?: "raster-dimensions" | "native-scale-confirmed";
  /** Local path to this observation's validated settled screenshot. */
  screenshotPath?: string;
  /** Host-clock epoch milliseconds through which this returned path is retained. */
  screenshotExpiresAt?: number;
  /** Upright display-oriented PNG crop; its orientation is independent of the full screenshot. */
  crop?: import("./ObserveCropResult").ObserveCropResult;
  /** Provenance of the screenshot returned with this observation. */
  screenshotSource?: "fresh" | "cached";
  screenshotCaptureSource?: "device" | "observation-cache";
  screenshotFallback?: boolean;
  screenshotFallbackReason?: import("./ScreenshotMetadata").ScreenshotFallbackReason | null;
  screenshotStageDurationsMs?: import("./ScreenshotMetadata").ScreenshotStageDurationsMs;
  screenshotCapturedAt?: string;
  screenshotAgeMs?: number;
  /**
   * Post-action screenshot capture time minus the hierarchy's host receipt time,
   * in ms (#17765, #17787). Both are host-clock times, so device skew cannot shift it.
   */
  screenshotHierarchyLagMs?: number;
  /** True when that lag exceeded the pairing threshold: the pixels may show a later frame. */
  screenshotHierarchyMismatch?: boolean;
  screenshotFreshFailure?: { code: string; message: string; retryable: boolean };
  screenshotFormat?: "png" | "jpeg" | "webp";
  screenshotMimeType?: "image/png" | "image/jpeg" | "image/webp";
  /** Status of opt-in inline screenshot delivery; absent for ordinary observations. */
  screenshotImage?: import("./ScreenshotImageStatus").ScreenshotImageStatus;

  /**
   * Timestamp when the screen state was captured on the device (milliseconds since epoch)
   * This comes from the CtrlProxy on Android or equivalent on iOS
   * Falls back to server timestamp if device timestamp is unavailable
   */
  updatedAt: string | number;

  /** Screen dimensions in the coordinate space identified by `units` when present. */
  screenSize: ScreenSizeWithUnits;
  /** Android XR embedded panel window; panel-marked row bounds are relative to this window. */
  xrPanelSpace?: { windowId: number; bounds: ElementBounds };

  /**
   * Wear OS: the default display is round, so its corners are cut off (#14948). Read from
   * `dumpsys display` for `watch` devices only; absent elsewhere or when the display record
   * is unreadable.
   */
  isScreenRound?: boolean;

  /** Wear OS watch devices only: captured foreground surface; omitted when it cannot be identified. */
  surface?: "tile" | "watchface" | "launcher" | "app";

  /** CarService state, present only on automotive devices. Unavailable reads omit their fields. */
  automotive?: {
    drivingState?: "parked" | "idling" | "moving";
    uxRestrictions?: {
      requiresDistractionOptimization: boolean;
      activeRestrictions: number;
    };
    foregroundActivity?: { distractionOptimized: boolean };
    /**
     * DO is required and a known foreground activity is not distraction optimized, or the car's
     * blocking activity is in front.
     */
    blocked: boolean;
    /** The car's blocking activity in front, when that is what blocks. */
    blockedBy?: string;
    /** The activity the blocking activity covers, when the back stack lists it. */
    blockedActivity?: string;
    /**
     * The foreground screen belongs to the Car App Library (#17499); `hostPackage` is present when
     * host-drawn template nodes were seen. Absence is not proof of app-drawn views. Read it with
     * `isCarAppHostRendered`.
     */
    hostRenderedUi?: import("./CarAppTemplates").CarAppHostRenderedUi;
  };

  /** System UI insets */
  systemInsets: SystemInsets;

  /** Typed inset metadata. Present even when a platform cannot measure it. */
  insets?: ObservationInsets;

  /**
   * Potential edge-to-edge / safe-area layout problems flagged by the
   * report-only auditor. Always the single `layoutWarnings` key: an object whose
   * `scope` records whether the `warnings` list is `full`, `truncated` (capped,
   * with a `total`), or `scoped` (narrowed to the returned hierarchy).
   */
  layoutWarnings?: LayoutWarnings;
  /**
   * Device-level environment conditions, present only on the `observe` tool's own result, so an
   * agent sees them before it acts: `audio_input_unavailable` when recordings on this device will
   * contain no audio (#13627).
   */
  diagnostics?: AudioInputDiagnostic[];

  /**
   * Car App Library template stacks the foreground app reported through the AutoMobile Android SDK
   * route (#16751), present only on the `observe` tool's own result and only when the app enabled
   * the route. Templates are what the app returned, not what the host rendered.
   */
  carAppTemplates?: import("./CarAppTemplates").CarAppTemplates;

  /**
   * Present only on the `observe` tool's own result while Android Auto projects to a head unit
   * (#17841): its bound template hosts and the bound apps whose template route answered. The
   * visible app is not reported.
   */
  androidAuto?: import("./AndroidAutoProjection").AndroidAutoProjection;

  /**
   * Rotation: 0 portrait; 1 landscape with device top toward the left (counter-clockwise,
   * iOS landscapeLeft / Android ROTATION_90); 2 portrait upside down; 3 landscape right
   * (iOS landscapeRight / Android ROTATION_270).
   * iOS prefers runner interface orientation unless the screen shape contradicts it: runner
   * landscape on a portrait-shaped screen reports 0, and runner portrait on a landscape-shaped
   * screen (a stale rotation after an unfold) reports 1. Without valid
   * runner orientation, settled screen shape supplies only 0 (width < height) or 1 (width >= height).
   * The size fallback cannot distinguish landscape direction or upside-down portrait.
   */
  rotation?: number;

  /** View hierarchy data */
  viewHierarchy?: ViewHierarchyResult;

  /** visionOS: bundle ID the connected runner was started for; absent without a runner target or hierarchy. */
  hierarchyBundleId?: string;

  /**
   * Why a served observation or diff may be incomplete (issues #6601, #6933).
   * On a non-diff skeleton projection, this contains only capture-fidelity
   * reasons (device-side `max_nodes`, `max_depth`, `max_children`, or `cancelled`); its
   * presence means `skeleton` / `context` omit rows. A host-output
   * `max_children[<node> kept N of M]` cap trims only rendered `viewHierarchy`
   * and is not lifted to a non-diff skeleton. On a diff, any reason — host-cap
   * (`max_children[...]`) or capture-fidelity (`max_nodes`, `max_depth`, `max_children`,
   * `cancelled`) — may originate from either comparison input (baseline or
   * current capture), so its presence means the comparison may be incomplete,
   * not that the current `skeleton` / `context` omit rows (issue #6933).
   */
  truncationReasons?: string[];

  /** Current capture's incomplete windows; skeleton/diff only, absent when none are truncated. */
  windowTruncations?: Array<{ windowId: number; package?: string; reasons: string[] }>;

  /**
   * CtrlProxy's incomplete-capture flag, lifted from `viewHierarchy` on skeleton/diff
   * output so dropping the tree does not drop it (#17817). Present only when the
   * capture was reported incomplete — e.g. a guarded window read was skipped, so a
   * shade, IME or dialog root may be missing even when the app window was read.
   */
  captureIncomplete?: {
    ctrlProxyIncomplete: true;
    reason?: CtrlProxyIncompleteReason;
    skippedWindowReads?: number;
    skippedWindowIds?: number[];
  };

  /**
   * Interactable Skeleton Projection (issue #4388): a flat, actionable-only
   * summary emitted in place of `viewHierarchy` / `elements`. The `"skeleton"`
   * projection is now the default; it is absent only when a caller opts out with
   * a per-call `project: "full"` arg (or `raw: true`).
   *
   * Actionable-only (issue #6221 item 1): every entry has `affordances.length
   * >= 1`. A row with zero affordances is never emitted here — it goes into
   * the sibling {@link context} array instead, so `skeleton` means what its
   * name says and a client's action surface is not diluted by rows it can
   * never `tapOn`/`sendKeys`/etc.
   */
  skeleton?: SkeletonElement[];
  /** Observed Android IME window, replacing its individual keys in compact output. */
  keyboard?: { visible: true; package: string };

  /**
   * Non-actionable rows from the same projection that produces `skeleton`
   * (issue #6221 item 1): every entry has `affordances.length === 0`. Covers
   * things like a screen title, a standalone notification line, or the
   * `com.android.systemui` status bar — the latter collapsed to a SINGLE
   * summarized entry rather than one row per icon, since it otherwise
   * reappears verbatim on every observation of every screen. Present
   * alongside `skeleton` whenever `project: "skeleton"` is in effect (the
   * default) and at least one non-actionable row survived the keep rule;
   * absent under `project: "full"` / `raw: true`.
   */
  context?: SkeletonElement[];

  /** Active window information */
  activeWindow?: ActiveWindowInfo;

  /** Best-effort stable identity for the currently visible screen. */
  screenIdentity?: ScreenIdentity;

  /**
   * iOS only, when the app registered an SDK observation bridge (#5159): `sdk` when its nodes are
   * merged under the app node, `xctest` when the bridge did not answer and only XCTest ran.
   */
  backend?: ObservationBackend;
  /** Why XCTest stood in for a registered bridge. */
  fallbackReason?: ObservationFallbackReason;

  /**
   * Categorized elements from the view hierarchy
   */
  elements?: {
    clickable: Element[];
    scrollable: Element[];
    text: Element[];
    media: MediaView[];
  };

  /**
   * Selected elements detected for this observation (accessibility or visual fallback)
   */
  selectedElements?: SelectedElement[];

  /**
   * The single currently focused UI element from the view hierarchy
   * Contains the element that has focus state set to true
   */
  focusedElement?: Element;

  /**
   * The element with accessibility focus (TalkBack/VoiceOver cursor)
   * Contains the element that currently has the screen reader cursor
   */
  accessibilityFocusedElement?: Element;

  /** Whether a system intent chooser dialog was detected */
  intentChooserDetected?: boolean;
  /** Whether a notification permission dialog was detected */
  notificationPermissionDetected?: boolean;

  /**
   * Device wakefulness state (Android only)
   * - "Awake": Screen is on and device is interactive
   * - "Asleep": Screen is off
   * - "Dozing": Device is in ambient display / always-on mode
   */
  wakefulness?: "Awake" | "Asleep" | "Dozing";
  /** Provenance used internally to distinguish a live device-state read from cached hierarchy metadata. */
  wakefulnessSource?: "hierarchy" | "adb";

  /**
   * Structured device-lock signal (Android and iOS simulators). Present when the lock state
   * could be read; iOS simulator failures carry deviceLockUnknown instead. Lets an agent detect it is looking
   * at the keyguard rather than the app, and decide whether to dismiss a swipe
   * lock itself or stop and ask the user for a PIN (issue #4235).
   */
  deviceLock?: DeviceLockState;
  deviceLockUnknown?: DeviceLockUnknown;

  /**
   * Android user ID for the foreground app (Android only)
   * - 0: Primary user (personal profile)
   * - 10+: Work profile or other managed profiles
   * This indicates which user profile the current foreground app is running in
   */
  userId?: number;

  /**
   * Back stack information (Android only)
   * Includes activity stack depth, task information, and navigation state
   */
  backStack?: BackStackInfo;

  /** Error message if observation failed partially or completely.
   * Back-compat derived field: equivalent to `errors.map(e => e.message).join("; ")`.
   * Prefer reading from `errors` for structured per-phase failure info. */
  error?: string;

  /**
   * Structured per-phase errors accumulated during observation.
   * The `error` field above is derived from this list (semicolon-joined messages)
   * for back-compat with existing string-based consumers.
   */
  errors?: ObserveError[];

  /**
   * Element detected while waiting for a match via observe waitFor
   */
  awaitedElement?: Element;

  /** Time spent waiting for the element in milliseconds */
  awaitDuration?: number;

  /** True if the wait timed out without finding the element */
  awaitTimeout?: boolean;

  /** Whether a declarative waitFor condition matched. */
  matched?: boolean;

  /**
   * Whether this observation passed a hierarchy-stability check.
   *
   * Two producers, one meaning ("two consecutive structurally-equal
   * hierarchies"):
   *  - `observe(waitFor: {for: "stable"})` — the standalone whole-screen settle.
   *  - The embedded-observation gate on a navigation-class action (issue #6866),
   *    which stamps every action observation so a client can tell a
   *    stability-checked capture from an unchecked one. `false` means the bound
   *    expired, or the action was not navigation-class and was never gated.
   */
  settled?: boolean;

  /**
   * Milliseconds the embedded-observation gate spent re-observing (#9591). Present only when the
   * gate ran. `settled: false` with this near the gate's budget means the screen kept changing or
   * reads were slow; well below it means the gate stopped early.
   */
  settleMs?: number;

  /** Re-observations the embedded gate took; with `settleMs`, separates slow reads from motion. */
  settlePolls?: number;

  /**
   * Milliseconds spent capturing the returned observation's screenshot, which `settleMs` excludes
   * (#19495). Present only when that capture ran; a slow value with a small `settleMs` means a slow
   * screenshot, not a slow screen.
   */
  captureMs?: number;

  /**
   * With `settled: false` after a stability check ran: up to three nodes that changed between
   * the last two differing reads (#19123), so a client can tell app content from chrome.
   */
  unsettledBy?: UnsettledNode[];

  /** True if a declarative waitFor condition or stability wait timed out. */
  timedOut?: boolean;

  /** Diagnostic for a posture wait that exhausted its deadline. */
  timeoutReason?: string;

  /** Number of observations made by the waitFor poll. */
  polls?: number;

  /** Elapsed time spent in the waitFor poll, in milliseconds. */
  waitMs?: number;

  /** Element that satisfied a declarative waitFor condition, when applicable. */
  matchedElement?: Element;

  /** Last-seen near matches when a declarative waitFor condition times out. */
  candidates?: Element[];

  /** Performance timing data (only present when --debug-perf is enabled) */
  perfTiming?: TimingData;

  /** Indicates if performance timing data was truncated due to size limits */
  perfTimingTruncated?: boolean;

  /** Graphics frame metrics from gfxinfo (only present when --debug-perf is enabled) */
  gfxMetrics?: GfxMetrics;

  /** Android "Displayed" metrics captured during launch (when ui-perf-mode is enabled). */
  displayedTimeMetrics?: DisplayedTimeMetric[];

  /**
   * Windowed performance snapshot (fps percentiles, jank, touch latency, CPU,
   * memory) rolled up from the live performance stream. Present only when the
   * `AUTOMOBILE_OBSERVE_PERF_SNAPSHOT` opt-in is enabled. Independent of
   * `--debug-perf`, and intentionally kept outside the debug-perf wire strip so
   * it survives to the client — see `ObserveResultOutput.ts`.
   */
  perfSnapshot?: PerfSnapshot;

  /**
   * Performance audit results (only present when --debug-perf/--ui-perf-debug is enabled)
   * Contains validation against thresholds and detailed diagnostics
   */
  performanceAudit?: PerformanceAuditResult;

  /**
   * Accessibility audit results (when accessibility audit mode is enabled)
   * Contains WCAG 2.1 violation detection and compliance checking
   */
  accessibilityAudit?: AccessibilityAuditResult;

  /**
   * Why a REQUESTED accessibility audit is absent from this observation.
   *
   * Present only when an audit was run and then deliberately dropped, so a
   * client can tell "auditing was off" from "auditing was on and its result no
   * longer describes this capture". The one producer today is the
   * embedded-observation settle gate (#6866): when it adopts a settled capture
   * in place of the action's own, the audit attached to the original — whose
   * elements, violations, fingerprint and screen id were all derived from that
   * original hierarchy, while settle polls skip auditing entirely — describes a
   * tree that is no longer being returned, so it is dropped rather than
   * mismatched onto the adopted one.
   */
  accessibilityAuditSkipped?: "settled_capture_adopted";

  /** Present only when this session-less read participated in starting the hierarchy service. */
  hierarchyServiceStarted?: boolean;

  /**
   * Freshness metadata for the observation
   * Helps agents understand if the data reflects a recent interaction
   */
  freshness?: {
    /** Minimum timestamp requested for freshness (milliseconds since epoch, device time if available) */
    requestedAfter?: number;
    /** Actual timestamp of the observation (milliseconds since epoch) */
    actualTimestamp?: number;
    /** Wall-clock age of `actualTimestamp` at report time. Always present when a capture timestamp exists. */
    ageMs?: number;
    /**
     * Whether the hierarchy delegate obtained a tree it verified against the
     * device on THIS call, as opposed to serving a host-side cache entry
     * unverified. Absent when the platform's delegate does not report it.
     */
    verified?: boolean;
    /**
     * Whether the observation is believed to match the screen.
     *
     * When no `requestedAfter` was supplied this is a MEASUREMENT (capture age +
     * whether the delegate verified against the device), not the constant `true`
     * it used to be. Freshness that cannot be established reads `false`, and
     * `warning` names the cause.
     */
    isFresh: boolean;
    /** How stale the observation was in milliseconds, if stale */
    staleDurationMs?: number;
    /** Optional warning when freshness could not be guaranteed */
    warning?: string;
    unavailableReason?: HierarchyUnavailableReason;
    unavailableDetail?: string;
    /**
     * Stable discriminant for WHY freshness failed (present only when `isFresh`
     * is false): "cache_age" (stale/unverified/over-budget — a re-capture
     * resolves it), "window_identity" (wrong-window / status-bar-only /
     * activity-attribution / incomplete-capture / missing foreground window),
     * "requested_min", "no_timestamp", or "unavailable".
     */
    category?:
      | "cache_age"
      | "window_identity"
      | "requested_min"
      | "no_timestamp"
      | "unavailable"
      | "effect_inconsistent";
  };

  /**
   * Compose recomposition summary (populated when SDK is integrated in the target app)
   */
  recompositionSummary?: RecompositionSummary;

  /**
   * Predictive UI state derived from navigation graph (when enabled)
   */
  predictions?: Predictions;

  /**
   * Screen reader state (TalkBack/VoiceOver). CtrlProxy being bound does not set it.
   */
  accessibilityState?: {
    /** Whether the screen reader is enabled */
    enabled: boolean;
    /** The detected accessibility service type */
    service: "talkback" | "voiceover" | "unknown";
    /** True when a feature flag returned a synthetic state without checking the device. */
    detectionSkipped?: boolean;
  };

  /**
   * Raw view hierarchy data (only present when observe is called with raw: true)
   * Contains the unprocessed hierarchy from the accessibility service (Android) or
   * the pre-offscreen-filter hierarchy (iOS)
   */
  rawViewHierarchy?: RawViewHierarchyResult;

  /**
   * Progressive-disclosure scoping metadata (issue #4344), present only when a
   * per-call `scope.focus` / `scope.overview` / `scope.region` request scoped
   * this observe payload, or withheld a requested dimension.
   * Records which transforms ran and the node-count reduction so the experiment
   * is measurable on the wire. See
   * `features/observe/output/ObserveScopeExperiments.ts`.
   */
  observeScope?: ObserveScopeMetadata;
};

/** Same capture/projection and freshness types as a single-panel observation. */
export type DisplayObservation = Pick<ObserveResult, "display" | "screenSize"> &
  Pick<
    ObserveResult,
    | "viewHierarchy"
    | "xrPanelSpace"
    | "importedPrototypeContent"
    | "skeleton"
    | "context"
    | "keyboard"
    | "truncationReasons"
    | "windowTruncations"
    | "captureIncomplete"
    | "screenshotPath"
    | "screenshotExpiresAt"
    | "observeScope"
  > & {
    freshness: NonNullable<ObserveResult["freshness"]>;
    /** INTERNAL-ONLY: original elements retain ancestry for the output projection. */
    elements?: ObserveResult["elements"];
    /** INTERNAL-ONLY: single-panel metadata used by the existing scope transforms. */
    systemInsets?: ObserveResult["systemInsets"];
    insets?: ObserveResult["insets"];
    activeWindow?: ObserveResult["activeWindow"];
  };

/**
 * The payload the `observe` tool packs into its MCP `structuredContent` envelope.
 * Equals {@link ObserveResult}, which already carries the `awaitedElement` /
 * `awaitDuration` / `awaitTimeout` wait fields the handler spreads.
 *
 * The alias is kept (rather than using `ObserveResult` directly) to name the
 * envelope payload at the tool boundary: it annotates the
 * `StructuredToolResponse<ObserveToolPayload>` the handler returns and types the
 * toolRegistry lastHierarchy read site so an envelope-top-level
 * `response.viewHierarchy` read is a **compile error** (issue #2932;
 * envelope-vs-`structuredContent` dead-read class, issue #2907).
 *
 * There is deliberately no `screenshot` field: production `observe` never
 * emitted one and the session `lastScreenshot` cache slot it fed had no reader,
 * so the dead chain was removed (issue #3221). If observe ever attaches a
 * screenshot payload, add the field back together with a real consumer.
 */
export type ObserveToolPayload = ObserveResult;
