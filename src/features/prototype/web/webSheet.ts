import {
  ABSOLUTE,
  ALIGN_ITEMS,
  ALIGN_SELF,
  BACKGROUND_COLOR,
  BORDER_RADIUS,
  CENTER,
  COLUMN,
  DATA_PART,
  FLEX,
  FLEX_DIRECTION,
  FLEX_SHRINK,
  JUSTIFY_CONTENT,
  MAX_HEIGHT,
  RELATIVE,
} from "./webCss";
import { prototypeRolePalette, type Rgba } from "../prototypeContrast";
import { record, type Raw } from "../prototypeTemplate";
import { el, type WebElement } from "./webNodes";
import type { WebRenderKit, WebRenderScope } from "./webRender";
import { cssColor, rgbaCss, type WebStyleContext } from "./webStyle";
import { shaderFallback, withOverContentLayers } from "./webStylePolish";

/**
 * A node drawn in the window's layer above the whole tree instead of in place. It appends what it
 * draws to `scope.layers` and leaves nothing in its parent.
 */
export type WebLayerRenderer = (node: Raw, scope: WebRenderScope, path: string) => void;

/** The default scrim opacity of the `scrim` role, as both devices draw it (0.4). */
const SCRIM_ROLE_ALPHA = 0.4;

/** A layer covers its window: the still's window element is its positioned ancestor. */
export const LAYER_CSS: Readonly<Record<string, string>> = {
  position: ABSOLUTE,
  inset: "0",
  display: FLEX,
  [FLEX_DIRECTION]: COLUMN,
  [JUSTIFY_CONTENT]: "flex-end",
};

/** A role from the palette, else the Material 3 baseline when a derived scheme leaves it out. */
export function roleColor(role: string, style: WebStyleContext): Rgba {
  return style.palette.get(role) ?? prototypeRolePalette({}, style.mode).get(role)!;
}

/**
 * A scrim slot as both devices resolve it: the `scrim` role (the default, alone or as the mode's
 * side of a pair) at the default scrim opacity, any other role or hex exactly. A value the still
 * cannot resolve draws the default scrim, as Android falls back to it.
 */
export function scrimCss(value: unknown, style: WebStyleContext): string {
  const token = record(value)?.[style.mode] ?? value ?? "scrim";
  const dim = rgbaCss({ ...roleColor("scrim", style), a: SCRIM_ROLE_ALPHA });
  return token === "scrim" ? dim : (cssColor(token, style) ?? dim);
}

/** The first detent's height in the window: half, all, or a fixed size never above the window. */
function detentHeight(detents: unknown): string {
  const first = Array.isArray(detents) ? detents[0] : undefined;
  if (first === "full") {
    return "100%";
  }
  const dp = record(first)?.dp;
  return typeof dp === "number" ? `min(${Number(dp.toFixed(3))}px, 100%)` : "50%";
}

/** Whether the sheet's `openWhen` key holds exactly its boolean `equals`; a missing key does not. */
export function sheetOpen(node: Raw, scope: WebRenderScope): boolean {
  const when = record(node.openWhen);
  if (typeof when?.key !== "string" || typeof when.equals !== "boolean") {
    return false;
  }
  return scope.condition.state[when.key] === when.equals;
}

/**
 * Drawn at the window, not in its parent: no grid cell, no inset an ancestor consumed, and the
 * window's bounded height even when the layer is declared inside a vertical scroll.
 */
export function hoistedScope(scope: WebRenderScope): WebRenderScope {
  return {
    ...scope,
    inBox: false,
    consumedInsets: [],
    style: { ...scope.style, parentAxis: COLUMN, weightsChildren: false, unboundedHeight: false },
  };
}

/**
 * An open-by-state layer: nothing while closed, else the drawn layer at the position it held
 * before its own subtree drew, so layers keep tree order, an outer layer before any inside it.
 */
export function openLayer(
  draw: (node: Raw, scope: WebRenderScope, path: string) => WebElement,
): WebLayerRenderer {
  return (node, scope, path) => {
    if (!sheetOpen(node, scope)) {
      return;
    }
    // A closed layer draws nothing; an open one draws without its shader, so it is listed.
    const shaded = shaderFallback(node, path);
    if (shaded) {
      scope.unsupported.push(shaded);
    }
    const at = scope.layers.length;
    const layer = draw(node, scope, path);
    scope.layers.splice(at, 0, layer);
  };
}

/** Android's drag handle: a 32x4 `onSurfaceVariant` bar with 8 px around it, centred. */
function dragHandle(style: WebStyleContext): WebElement {
  return el("div", {
    attrs: { [DATA_PART]: "handle" },
    style: {
      width: "32px",
      height: "4px",
      margin: "8px",
      [BORDER_RADIUS]: "2px",
      [ALIGN_SELF]: CENTER,
      [FLEX_SHRINK]: "0",
      [BACKGROUND_COLOR]: rgbaCss(roleColor("onSurfaceVariant", style)),
    },
  });
}

/**
 * The iOS renderer's drag handle: a 36x5 capsule 6 px from the sheet's top, `onSurfaceVariant`
 * (else the secondary label colour at half opacity).
 */
function iosDragHandle(style: WebStyleContext): WebElement {
  const fallback = style.mode === "dark" ? "rgba(235,235,245,0.3)" : "rgba(60,60,67,0.3)";
  return el("div", {
    attrs: { [DATA_PART]: "handle" },
    style: {
      width: "36px",
      height: "5px",
      "margin-top": "6px",
      [BORDER_RADIUS]: "2.5px",
      [ALIGN_SELF]: CENTER,
      [FLEX_SHRINK]: "0",
      [BACKGROUND_COLOR]: cssColor("onSurfaceVariant", style) ?? fallback,
    },
  });
}

/**
 * The sheet's own chrome per skin. Android's column starts its child at the leading edge under an
 * 8 px-margined handle on `surface`; the iOS renderer's VStack centres it 8 px below the handle,
 * clipped to a 16 px radius on `surface` (else the system background). `ios.sheet.sizing` is
 * ignored, as the iOS renderer ignores it.
 */
function sheetSkin(scope: WebRenderScope): {
  css: Record<string, string>;
  surface: string;
  handle: WebElement;
} {
  if (scope.skin === "ios") {
    const fallback = scope.style.mode === "dark" ? "rgba(0,0,0,1)" : "rgba(255,255,255,1)";
    return {
      css: { [ALIGN_ITEMS]: CENTER, gap: "8px", [BORDER_RADIUS]: "16px", overflow: "hidden" },
      surface: cssColor("surface", scope.style) ?? fallback,
      handle: iosDragHandle(scope.style),
    };
  }
  return {
    css: { [ALIGN_ITEMS]: "flex-start" },
    surface: rgbaCss(roleColor("surface", scope.style)),
    handle: dragHandle(scope.style),
  };
}

/**
 * The in-window sheet: a scrim over the window and, at its bottom, a full-width column as
 * tall as the first detent, painted `surface` unless an authored background resolves. The
 * handle comes first, then the child. Authored style applies to the sheet and wins.
 */
function sheetLayer(node: Raw, scope: WebRenderScope, path: string, kit: WebRenderKit) {
  const hoisted = hoistedScope(scope);
  const skin = sheetSkin(scope);
  const { attrs, style: base } = kit.base(node, hoisted, {
    display: FLEX,
    [FLEX_DIRECTION]: COLUMN,
    ...skin.css,
    position: RELATIVE,
    width: "100%",
    height: detentHeight(node.detents),
    [MAX_HEIGHT]: "100%",
    [FLEX_SHRINK]: "0",
  });
  // An authored background that resolves paints the sheet; otherwise (none, or an unresolved
  // colour) it keeps the `surface` the devices fall back to, under any authored gradient.
  const style = base[BACKGROUND_COLOR] ? base : { ...base, [BACKGROUND_COLOR]: skin.surface };
  const inner = kit.child(hoisted, {
    style: { ...hoisted.style, parentAxis: COLUMN, weightsChildren: false },
  });
  const content = kit.renderNode(node.child, inner, `${path}.child`);
  const scrim = el("div", {
    attrs: { [DATA_PART]: "scrim" },
    style: {
      position: ABSOLUTE,
      inset: "0",
      [BACKGROUND_COLOR]: scrimCss(node.scrim, scope.style),
    },
  });
  // A gradient border and inner shadows paint over the sheet's content, as on any other node.
  const sheet = withOverContentLayers(
    el("div", { attrs: { ...attrs, [DATA_PART]: "sheet" }, style }, [
      ...(node.dragHandle === false ? [] : [skin.handle]),
      ...(content ? [content] : []),
    ]),
    node.style,
    scope.style,
  );
  return el("div", { attrs: { [DATA_PART]: "sheetLayer" }, style: { ...LAYER_CSS } }, [
    scrim,
    sheet,
  ]);
}

export function webSheetLayers(kit: WebRenderKit): Readonly<Record<string, WebLayerRenderer>> {
  // Layers keep tree order, a sheet before any sheet inside it, as both devices stack them.
  const bottomSheet = openLayer((node, scope, path) => sheetLayer(node, scope, path, kit));
  return { bottomSheet };
}
