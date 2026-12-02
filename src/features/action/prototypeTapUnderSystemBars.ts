import { intersectBounds } from "../../utils/bounds";
import { ownPrototypeWindows } from "../observe/ownWindowFocus";
import { iosWindowRoots, viewHierarchyLayerTree } from "../observe/layerTree";
import { ViewHierarchyParser } from "../../utils/ViewHierarchyParser";
import type { ElementBounds } from "../../models/ElementBounds";
import type { ObservationInsets } from "../../models/ObservationInsets";
import type { ViewHierarchyNode, ViewHierarchyResult } from "../../models/ViewHierarchyResult";

export type PrototypeBarTapDecision =
  | { kind: "proceed"; point: { x: number; y: number }; warning?: string }
  | {
      kind: "refuse";
      bar: "status bar" | "navigation bar";
      /** The control is an app's, not AutoMobile's prototype's. */
      app?: boolean;
    };

interface BarBands {
  top: number;
  bottom: number;
  /** True when the capture reports which bars are showing, not just where they could be. */
  visibilityKnown: boolean;
  /**
   * Whether the bottom bar takes the touches that land on it: true for a three-button bar, false
   * for the thin gesture bar, undefined when the capture cannot say. The platform reports this as
   * the `tappableElement` inset, which is the bar height on three-button navigation and 0 on
   * gesture navigation (the captured API 36 window dump has navigationBars bottom=78 beside
   * tappableElement bottom=0). The status bar is always treated as consuming touches.
   */
  bottomConsumesTouches?: boolean;
}

/**
 * Whether a captured node lives in one of AutoMobile's own prototype windows. Node
 * identity is used (not geometry or ids) so an app control or system UI element
 * drawn at the same place is never mistaken for the prototype's.
 */
export function isOwnPrototypeNode(
  hierarchy: ViewHierarchyResult | undefined,
  node: ViewHierarchyNode | undefined,
): boolean {
  if (!hierarchy || !node) {
    return false;
  }
  const parser = new ViewHierarchyParser();
  const prototypeRoots = ownPrototypeWindows(hierarchy)
    .filter((window) => window.hierarchy)
    .flatMap((window) => parser.extractWindowRootGroups({ hierarchy: {}, windows: [window] })[0]);
  const iosRoots =
    hierarchy.hierarchy.node && iosWindowRoots(viewHierarchyLayerTree, hierarchy.hierarchy.node);
  for (const [root, prototype] of iosRoots ?? []) {
    if (prototype) {
      prototypeRoots.push(root);
    }
  }
  let found = false;
  for (const root of prototypeRoots) {
    parser.traverseNode(root, (candidate) => {
      found ||= candidate === node;
    });
  }
  return found;
}

/** iOS reports a safe-area height and status-bar visibility, not Android's per-bar insets. */
function iosBarBands(insets: ObservationInsets | undefined): BarBands | undefined {
  if (insets?.source === "ios-sdk-safe-area" && insets.safeArea) {
    const statusBar = insets.systemChrome?.statusBar;
    return {
      top: statusBar === "hidden" ? 0 : insets.safeArea.top,
      // UIKit's bottom safe area is not evidence of a touch-consuming navigation bar.
      bottom: 0,
      visibilityKnown: statusBar === "visible" || statusBar === "hidden",
    };
  }
  return undefined;
}

/** The bands bars occupy right now: visible insets when reported, else the legacy stable ones. */
function barBands(hierarchy: ViewHierarchyResult, warnIfUnknown = false): BarBands | undefined {
  const insets = hierarchy.insets?.available === false ? undefined : hierarchy.insets;
  if (insets?.systemBars) {
    const typed = insets.systemBars;
    const tappable = insets.tappableElement;
    return {
      top: typed.visible.top,
      bottom: typed.visible.bottom,
      visibilityKnown: true,
      ...(tappable ? { bottomConsumesTouches: tappable.bottom > 0 } : {}),
    };
  }
  const ios = iosBarBands(insets);
  if (ios) {
    return ios;
  }
  const legacy = hierarchy.systemInsets;
  // A legacy zero is not proof that iOS's status bar is hidden.
  if (warnIfUnknown && legacy?.top === 0) {
    return undefined;
  }
  return legacy ? { top: legacy.top, bottom: legacy.bottom, visibilityKnown: false } : undefined;
}

/** Restrict iOS prototype ownership checks only when the capture proves a visible status bar. */
export function iosPrototypeBarSafeTapBounds(
  hierarchy: ViewHierarchyResult,
  ownedByPrototype: boolean,
  bounds: ElementBounds,
): ElementBounds | null {
  const bands = barBands(hierarchy, true);
  if (
    !ownedByPrototype ||
    !bands?.visibilityKnown ||
    !hierarchy.screenHeight ||
    hierarchy.screenHeight <= 0 ||
    bands.top <= bounds.top
  ) {
    return bounds;
  }
  return intersectBounds(bounds, { ...bounds, top: Math.max(0, bands.top) });
}

const GESTURE_BAR_WARNING =
  "The tap point is inside the gesture navigation bar area. The thin gesture bar does not consume " +
  "touches, so the tap is sent, but the system's own swipe gestures can claim it: confirm the " +
  "prototype control reacted (awaitEvent for its page_changed / selected event) before relying on it.";

const UNVERIFIED_WARNING =
  "The tap point is inside the system bar area and the capture does not say whether the bars are showing, " +
  "so the AutoMobile prototype control there may not receive the touch.";

/** The decision for a control with no part outside the bar its tap point is in. */
function wholeControlUnderBar(
  bands: BarBands,
  point: { x: number; y: number },
): PrototypeBarTapDecision {
  if (point.y < bands.top) {
    return { kind: "refuse", bar: "status bar" };
  }
  if (bands.bottomConsumesTouches === undefined) {
    return { kind: "proceed", point, warning: UNVERIFIED_WARNING };
  }
  return bands.bottomConsumesTouches
    ? { kind: "refuse", bar: "navigation bar" }
    : { kind: "proceed", point, warning: GESTURE_BAR_WARNING };
}

/**
 * Decide whether a tap on an element of CtrlProxy's own prototype would land under a
 * system bar (issue #10086). A prototype control drawn under the status or
 * navigation bar is reported as tapped but the touch never reaches it, so the tap
 * "succeeds" and nothing happens; refusing names the real cause.
 *
 * Only a bar that consumes touches is refused: the status bar and a three-button navigation bar.
 * The thin gesture navigation bar does not, so a control wholly inside it is tapped (with a
 * warning to confirm the prototype reacted) rather than refused (#10156); the capture's
 * `tappableElement` inset tells the two navigation modes apart, and when it is absent the
 * navigation bar is treated as unknown (tap with the unverified warning).
 *
 * Only elements that belong to the prototype window are judged (`ownedByPrototype`):
 * system UI controls legitimately live in the bars and an app element is never
 * the prototype's problem. Only bars that are actually visible count; when the
 * capture cannot say, the tap proceeds with a warning. A control partly under a
 * bar is tapped in its reachable part, and refused only when none of it is.
 */
export function resolvePrototypeTapUnderSystemBar(input: {
  hierarchy: ViewHierarchyResult | undefined;
  ownedByPrototype: boolean;
  bounds: ElementBounds;
  point: { x: number; y: number };
  warnIfUnknown?: boolean;
}): PrototypeBarTapDecision {
  const { hierarchy, ownedByPrototype, bounds, point } = input;
  const screenHeight = hierarchy?.screenHeight;
  const bands = hierarchy && barBands(hierarchy, input.warnIfUnknown);
  if (!ownedByPrototype) {
    return { kind: "proceed", point };
  }
  if (!bands || !screenHeight || screenHeight <= 0) {
    return {
      kind: "proceed",
      point,
      ...(input.warnIfUnknown
        ? {
            warning:
              "The capture does not say whether the bars are showing or where the status bar ends, so the AutoMobile prototype control may not receive the touch.",
          }
        : {}),
    };
  }
  const bottomStart = screenHeight - Math.max(0, bands.bottom);
  if (point.y >= Math.max(0, bands.top) && point.y < bottomStart) {
    return { kind: "proceed", point };
  }
  if (!bands.visibilityKnown) {
    return { kind: "proceed", point, warning: UNVERIFIED_WARNING };
  }
  const reachableTop = Math.max(bounds.top, bands.top);
  const reachableBottom = Math.min(bounds.bottom, bottomStart);
  if (reachableBottom <= reachableTop) {
    return wholeControlUnderBar(bands, point);
  }
  return {
    kind: "proceed",
    point: { x: point.x, y: Math.floor((reachableTop + reachableBottom) / 2) },
  };
}

const ACCESSIBILITY_WINDOW_TYPE_APPLICATION = 1;

function isSystemUiPackage(packageName: string | undefined): boolean {
  return packageName?.startsWith("com.android.systemui") ?? false;
}

/**
 * Whether a captured Android node is drawn by an application window that the status and
 * navigation bars sit above. SystemUI's own windows (the bars, the shade, the keyguard), the
 * keyboard and overlay windows are not: their controls legitimately live in the bar bands. A node
 * in the capture's main tree belongs to the foreground app unless that app is SystemUI.
 */
export function isAndroidAppWindowNode(
  hierarchy: ViewHierarchyResult,
  node: ViewHierarchyNode | undefined,
): boolean {
  if (!node) {
    return false;
  }
  const parser = new ViewHierarchyParser();
  for (const window of hierarchy.windows ?? []) {
    let found = false;
    parser.traverseNode(window.hierarchy, (candidate) => {
      found ||= candidate === node;
    });
    if (found) {
      return (
        window.type === ACCESSIBILITY_WINDOW_TYPE_APPLICATION &&
        !isSystemUiPackage(window.packageName ?? hierarchy.packageName)
      );
    }
  }
  return !isSystemUiPackage(hierarchy.packageName);
}

/**
 * The status-bar judgement for an Android app control (#18901). The visible status bar and a
 * three-button navigation bar take every touch in their bands, so an app drawn edge to edge
 * without insets has controls a tap cannot reach. A control partly under a bar is tapped in its
 * reachable part; one wholly under the status bar or a three-button bar is refused. Only bars the
 * capture's window metrics prove visible count: without them, and for the gesture navigation bar,
 * the tap proceeds unchanged.
 */
export function resolveAppTapUnderSystemBar(input: {
  hierarchy: ViewHierarchyResult;
  bounds: ElementBounds;
  point: { x: number; y: number };
}): PrototypeBarTapDecision {
  const insets = input.hierarchy.insets;
  if (
    insets?.available === false ||
    insets?.source !== "android-window-metrics" ||
    !insets.systemBars
  ) {
    return { kind: "proceed", point: input.point };
  }
  const decision = resolvePrototypeTapUnderSystemBar({ ...input, ownedByPrototype: true });
  // The gesture-bar and unverified warnings speak to prototype controls; an app keeps its tap.
  return decision.kind === "refuse"
    ? { ...decision, app: true }
    : { kind: "proceed", point: decision.point };
}
