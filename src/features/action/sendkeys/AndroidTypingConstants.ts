import { ActionableError } from "../../../models/ActionableError";

/** Bounded settled re-reads used by the clear, eventLast caret and eventAll case read-backs. */
export const ANDROID_READ_BACK_ATTEMPTS = 3;
/** Inline-format markers a rich-text editor may consume while keys are typed. */
export const KEY_EVENT_FORMAT_MARKERS = /[*_~`]/g;
export const ANDROID_FOCUSED_INPUT_ERROR =
  "Android event delivery requires a focused editable field";
/** Stable machine-readable code for a `type` command that found no focused editable field (#17165). */
export const NO_FOCUSED_EDITABLE_ERROR_CODE = "NO_FOCUSED_EDITABLE";
/** Directs the caller to fix focus and retry in the default mode; names no other typing mode. */
export const ANDROID_TYPE_FOCUSED_INPUT_ERROR =
  "No editable field has focus. Focus the target field first (tap it, or tapOn with focus), then retry sendKeys without a mode.";

/** A focus-precheck failure: its client-facing message and, for `type`, its stable code. */
export interface FocusedInputFailure {
  error: string;
  errorCode?: string;
}

/** The focus failure every Android `type` path reports. */
export const ANDROID_TYPE_FOCUS_FAILURE: FocusedInputFailure = {
  error: ANDROID_TYPE_FOCUSED_INPUT_ERROR,
  errorCode: NO_FOCUSED_EDITABLE_ERROR_CODE,
};

/** Thrown where a `type` path rejects before dispatch; the command result carries its code. */
export class NoFocusedEditableError extends ActionableError {
  readonly errorCode = NO_FOCUSED_EDITABLE_ERROR_CODE;
  /** What the last focus read saw, when the pre-check recorded it (#19496). */
  readonly evidence?: NoFocusEvidence;

  constructor(evidence?: NoFocusEvidence) {
    super(noFocusedEditableMessage(evidence));
    this.evidence = evidence;
  }
}

/** Whether the hierarchy a focus pre-check read could be trusted to show focus (#19496). */
export type FocusHierarchyQuality = { kind: "fresh" } | { kind: "degraded"; reason: string };

/** What the focus pre-check saw on its last read before it gave up (#19496). */
export interface NoFocusEvidence {
  hierarchy: FocusHierarchyQuality;
  /** Hierarchy reads made, including the rechecks after a same-call commit. */
  reads: number;
  /** Time from before the first read to the last read, in milliseconds (includes the first read). */
  recheckMs: number;
  /** Whether the field the previous command typed into is still in the last hierarchy. */
  previousField?: "present" | "missing";
}

/**
 * The client-facing no-focus message: the actionable remedy, then whether focus was missing
 * from a fresh, complete hierarchy or could not be read from a stale or degraded one.
 */
export function noFocusedEditableMessage(evidence?: NoFocusEvidence): string {
  if (evidence === undefined) {
    return ANDROID_TYPE_FOCUSED_INPUT_ERROR;
  }
  const rechecked =
    evidence.reads > 1
      ? ` after ${evidence.reads} reads over ${evidence.recheckMs} ms following the previous command's commit`
      : "";
  const previous =
    evidence.previousField === "present"
      ? " The field the previous command typed into is on screen but not focused."
      : evidence.previousField === "missing"
        ? " The field the previous command typed into is no longer in the hierarchy."
        : "";
  const hierarchy =
    evidence.hierarchy.kind === "fresh"
      ? ` A fresh, complete view hierarchy showed no focused editable field${rechecked}.`
      : ` Focus could not be confirmed${rechecked}: the view hierarchy was stale or degraded (${evidence.hierarchy.reason}), so this may be an observation problem rather than lost focus; observe again before refocusing.`;
  return `${ANDROID_TYPE_FOCUSED_INPUT_ERROR}${hierarchy}${previous}`;
}

// Give posted formatters/recomposition a bounded chance to finish after a mismatch.
export const IME_COMMIT_READ_BACK_SETTLE_MS = 150;
/** CtrlProxy's caret-unknown warning (InsertTextPlanner.kt), removed once the caret is proven. */
export const CARET_UNKNOWN_WARNING =
  /Text was inserted, but the caret could not be placed after it \([^)]*\); the caret position is unknown, so insert any further text with request_insert_text rather than key events/;

export function segmentGraphemes(text: string): string[] {
  return Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text),
    ({ segment }) => segment,
  );
}

export function isPrintableAscii(text: string): boolean {
  for (const char of text) {
    const codePoint = char.codePointAt(0)!;
    if (codePoint < 0x20 || codePoint > 0x7e) {
      return false;
    }
  }
  return true;
}
