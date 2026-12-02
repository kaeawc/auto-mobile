import {
  ABSOLUTE,
  ALIGN_ITEMS,
  ALIGN_SELF,
  ARIA_CHECKED,
  ARIA_LABEL,
  BACKGROUND_COLOR,
  BORDER_RADIUS,
  CENTER,
  COLUMN,
  DATA_TESTID,
  FLEX,
  FLEX_BASIS,
  FLEX_DIRECTION,
  FONT_SIZE,
  GRID_AREA,
  JUSTIFY_SELF,
  MIN_HEIGHT,
  PADDING_BOTTOM,
  PADDING_INLINE,
  POINTER_EVENTS,
  RELATIVE,
  STRETCH,
  TEXT_ALIGN,
  WHITE_SPACE,
} from "./webCss";
import { roleCss, toggleMark } from "./webToggleMark";
import { listItemRenderer } from "./webListItem";
import { bindPrototypeDataText, resolvePrototypeDataPointer } from "../prototypeData";
import { resolvePrototypeDerived, type PrototypeFormatEnvironment } from "../prototypeFormat";
import {
  bindText,
  bindTyped,
  mapBindableFields,
  record,
  renderScalar,
  type Instance,
  type Raw,
} from "../prototypeTemplate";
import {
  defaultFillAxes,
  filling,
  isUnsizedSpacer,
  lineMainAxis,
  spacerFilled,
  webCollectionRenderers,
  withPagerLocals,
  type WebAxis,
} from "./webCollections";
import { conditionHolds, decide, type ConditionScope } from "./webCondition";
import { materialButtonRenderer } from "./webButton";
import { webControlRenderers } from "./webControls";
import { webIndicatorRenderers, withSwipeActions } from "./webIndicators";
import { webMapRenderers } from "./webMap";
import { webMediaRenderers } from "./webMedia";
import { bindStillPlatformText } from "./webPlatformState";
import { webModalLayers } from "./webModal";
import { webAnchorNames } from "./webMenu";
import { webRepeatInstances } from "./webRepeat";
import { searchBarFillAxes, webSelectionRenderers } from "./webSelection";
import { webSheetLayers } from "./webSheet";
import { webSkins, type WebSkinId } from "./webSkin";
import { iosCardChrome } from "./webSkinIos";
import { webStackRenderers, type WebStackScreens } from "./webStack";
import { withLaterMinStrut } from "./webLaterMin";
import { el, type WebChild, type WebElement } from "./webNodes";
import {
  boxLayoutCss,
  containerChildStyle,
  cssColor,
  fontPx,
  lineCss,
  multilineCss,
  nodeCss,
  textCss,
  type WebStyleContext,
} from "./webStyle";
import { safeAreaCss, safeAreaEdges, withSafeInset } from "./webInsets";
import { webImageRenderer, type WebImageDraw } from "./webImages";
import { fadeEdgesCss, shaderFallback, withOverContentLayers } from "./webStylePolish";
import { textRuns } from "./webText";
import {
  glyphSvg,
  ICON_BOX,
  ICON_PLACEHOLDER,
  iconInitial,
  prototypeIconVariant,
  type PrototypeIconGlyphSource,
} from "./webIconGlyphs";
import { fieldChrome, splitParentFacing } from "./webFieldChrome";
import {
  contentHeightBound,
  inFlow,
  rowFillAxes,
  rowMeasured,
  rowRepeatMeasured,
  scrollChildPatch,
} from "./webRowAspect";
import { repeatInstanceChildren, withColumnHeights } from "./webIncomingHeight";
import { columnSequentialChildren } from "./webColumnMeasure";

/** A node the web renderer drew as a labelled placeholder instead of its real content. */
export interface UnsupportedWebNode {
  readonly type: string;
  readonly id?: string;
  readonly path: string;
  /**
   * `assetNotInlined`: the host has no bytes for the asset; `assetOverBudget`: it has them, but the
   * page's 2 MiB budget left no room for them. `shaderFallback`: the node drew without its
   * `style.shader`, as a device that cannot run the shader does. `iconMissing`: an icon name with no
   * glyph drew the placeholder.
   */
  readonly reason:
    | "unsupportedType"
    | "assetNotInlined"
    | "assetOverBudget"
    | "shaderFallback"
    | "iconMissing";
  /** The asset an `image` node draws, once bound. */
  readonly asset?: string;
}

/** Everything one render pass reads, plus where it records placeholders. */
export interface WebRenderScope {
  readonly style: WebStyleContext;
  readonly condition: ConditionScope;
  readonly data: unknown;
  /** The expanded spec, for its top-level `derive` entries. */
  readonly spec: Raw;
  /** Locale, time zone and a fixed clock, so derived text is the same on every render. */
  readonly format: PrototypeFormatEnvironment;
  /** Repeat item bindings, innermost last. Spec state binds after them. */
  readonly instances: readonly Instance[];
  readonly inBox: boolean;
  readonly unsupported: UnsupportedWebNode[];
  /** The platform skin components draw in; Android (Material 3) when absent. */
  readonly skin?: WebSkinId;
  /**
   * Where icons find their glyphs; without one every icon draws the placeholder and none is
   * reported, since no glyph set was asked for.
   */
  readonly glyphs?: PrototypeIconGlyphSource;
  /** The screen width in dp for the orientation, which an adaptive grid fits its columns to. */
  readonly screenWidth: number;
  /** The screen height in dp for the orientation: the most a map that fills its parent can take. */
  readonly screenHeight: number;
  /**
   * A pager's `page` and `pageCount`: text placeholders and every condition (`visibleWhen`,
   * `styleWhen`, `enabledWhen`, `errorWhen`) read them, as Android's local pager state does; a
   * control's own value and a pager's selection never do.
   */
  readonly textLocals?: Readonly<Record<string, unknown>>;
  /** The screen the outermost stack draws instead of its start; an unknown id draws the start. */
  readonly screen?: string;
  /** Collects the outermost stack drawn, the one `screen` applies to; nested stacks draw start. */
  readonly stacks?: WebStackScreens[];
  /** What the window draws above the whole tree (an open sheet, dialog or snackbar), in tree order. */
  readonly layers: WebElement[];
  /** Node ids a tooltip's `anchorTo` names, so those nodes carry an anchor name (#16536). */
  readonly anchorTargets?: ReadonlySet<string>;
  /** Encoded assets the page may inline, by asset id, to the CSS slot that would hold them. */
  readonly imageSlots?: ReadonlyMap<string, number>;
  /** Collects every image drawn with a bound asset, so the page can size and inline it. */
  readonly imageDraws?: WebImageDraw[];
  /** Safe-area edges an ancestor already applied. */
  readonly consumedInsets?: readonly string[];
  /** Safe-area edges the node being rendered applies, consumed for its descendants. */
  readonly ownInsets?: readonly string[];
  /** The content height bound in dp a row or box passes its children; a scroll passes none. */
  readonly heightBound?: number;
  /** The frame's top and bottom safe-area insets (dp), which the static height pass subtracts. */
  readonly safeInsets?: { readonly top: number; readonly bottom: number };
}

export type NodeRenderer = (node: Raw, scope: WebRenderScope, path: string) => WebElement;

/** The shared drawing helpers the control and collection renderers build on. */
export interface WebRenderKit {
  readonly base: typeof base;
  readonly child: typeof child;
  readonly children: typeof children;
  readonly bound: typeof bound;
  readonly icon: NodeRenderer;
  readonly roleCss: typeof roleCss;
  readonly disabledState: typeof disabledState;
  readonly renderNode: typeof renderWebNode;
  readonly safeAreaEdges: typeof safeAreaEdges;
  readonly fieldErrored: typeof fieldErrored;
}

/** `{key}` reads state; `{derived:name}` reads a top-level derived value, as on the devices. */
function bindBare(text: string, scope: WebRenderScope): string {
  return text.replace(/\{([^{}]+)\}/g, (whole, inner: string) => {
    if (!inner.startsWith("derived:")) {
      const key = unshield(inner);
      const locals = scope.textLocals ?? {};
      if (Object.hasOwn(locals, key)) {
        return shield(renderScalar(locals[key]));
      }
      return Object.hasOwn(scope.condition.state, key)
        ? shield(renderScalar(scope.condition.state[key]))
        : whole;
    }
    const name = inner.slice("derived:".length);
    const derive = record(scope.spec.derive);
    return derive && Object.hasOwn(derive, name)
      ? shield(
          resolvePrototypeDerived(
            scope.spec as Parameters<typeof resolvePrototypeDerived>[0],
            name,
            { data: scope.data, state: scope.condition.state, env: scope.format },
          ),
        )
      : whole;
  });
}

export function bound(text: unknown, scope: WebRenderScope): string {
  if (typeof text !== "string") {
    return "";
  }
  // Data and platform placeholders bind first, then repeat items, then state, as the devices bind
  // text. Every inserted value is shielded until the end, so it is never read again as a
  // placeholder. Authored text is escaped too, so lookups read each placeholder's key unescaped.
  const fromData = bindPrototypeDataText(escaped(text), (pointer) => {
    const value = resolvePrototypeDataPointer(scope.data, unshield(pointer));
    return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
      ? shield(renderScalar(value))
      : "";
  });
  const data = bindStillPlatformText(fromData, scope.condition.platformState, unshield, shield);
  const items = [...scope.instances]
    .reverse()
    .reduce((value, instance) => bindText(value, shieldedInstance(instance)), data);
  return unshield(bindBare(items, scope));
}

/**
 * Braces in an inserted value become escapes until binding is done. The escape character is itself
 * escaped wherever it already appears (authored or inserted), so every character survives exactly.
 */
const ESCAPE = "\uE000";
const escaped = (value: string) => value.replaceAll(ESCAPE, `${ESCAPE}e`);
const shield = (value: string) =>
  escaped(value).replaceAll("{", `${ESCAPE}o`).replaceAll("}", `${ESCAPE}c`);
const UNESCAPED: Readonly<Record<string, string>> = { e: ESCAPE, o: "{", c: "}" };
const unshield = (value: string) =>
  value.replace(/\uE000([eoc])/g, (_whole, kind: string) => UNESCAPED[kind]!);

function shieldedInstance(instance: Instance): Instance {
  const values = Object.fromEntries(
    Object.entries(instance.values).map(([key, value]) => [
      key,
      typeof value === "string" ? shield(value) : value,
    ]),
  );
  return { ...instance, values };
}

function base(node: Raw, scope: WebRenderScope, extra: Record<string, string> = {}) {
  const attrs: Record<string, string> = { "data-node": String(node.type) };
  if (typeof node.testTag === "string") {
    attrs[DATA_TESTID] = node.testTag;
  }
  // As the native mapper resolves it: semantics.label, then the legacy contentDescription.
  const label = record(node.semantics)?.label ?? node.contentDescription;
  if (typeof label === "string") {
    attrs[ARIA_LABEL] = bound(label, scope);
  }
  // Component defaults first, so the spec's own style wins, as on both devices.
  const style = {
    ...extra,
    ...nodeCss(node.style, scope.style),
    ...textCss(record(node.style), scope.style),
    ...(scope.inBox ? { [GRID_AREA]: "cell" } : {}),
  };
  // Per-corner radii are longhands; a component's default shorthand would sort after some of them
  // and reset those corners, so it goes when the spec sets its own corners.
  if ("border-start-start-radius" in style) {
    delete (style as Record<string, string>)[BORDER_RADIUS];
  }
  return { attrs, style: safeAreaCss(node, scope, style) };
}

function child(scope: WebRenderScope, patch: Partial<WebRenderScope>): WebRenderScope {
  return {
    ...scope,
    ...patch,
    style: { ...scope.style, ...patch.style },
    // Descendants see the insets this node applied as consumed.
    consumedInsets: [...(scope.consumedInsets ?? []), ...(scope.ownInsets ?? [])],
    ownInsets: [],
    // Only a row, box (or a repeat row of one) or horizontal scroll passes its height bound on.
    heightBound: patch.heightBound,
  };
}

/**
 * Lets a container decorate each child, given the child node it was drawn from. A hidden child
 * arrives as undefined, so a container that keeps a slot for every child (a carousel) can still
 * draw one; returning undefined draws nothing.
 */
export type WebCellDecorator = (
  element: WebElement | undefined,
  authored: Raw,
) => WebElement | undefined;

/** The children a container draws, each in its own scope and path: a repeat's once per row. */
export function childEntries(node: Raw, scope: WebRenderScope, path: string): WebChildEntry[] {
  const scopes = rowScopes(node, scope);
  const all = repeatInstanceChildren(node, path, scopes.map(prepareIn), scope.heightBound);
  return scopes.flatMap((s, i) =>
    all[i]!.map((entry, at) => ({ node: entry, scope: s, path: `${path}.children[${at}]` })),
  );
}

/** The scope each copy of a node's children renders in: one per repeat row, else the node's own. */
function rowScopes(node: Raw, scope: WebRenderScope): WebRenderScope[] {
  const repeat = record(node.repeat);
  if (!repeat) {
    return [scope];
  }
  return webRepeatInstances(node, scope).map((instance) =>
    child(scope, {
      instances: [...scope.instances, instance],
      heightBound: scope.heightBound,
    }),
  );
}

export interface WebChildEntry {
  readonly node: unknown;
  readonly scope: WebRenderScope;
  readonly path: string;
}

export function children(
  node: Raw,
  scope: WebRenderScope,
  path: string,
  cell?: WebCellDecorator,
): WebChild[] {
  return childEntries(node, scope, path).flatMap((entry) =>
    renderOrSkip(entry.node, entry.scope, entry.path, cell),
  );
}

function renderOrSkip(
  node: unknown,
  scope: WebRenderScope,
  path: string,
  cell?: WebCellDecorator,
): WebChild[] {
  const rendered = renderWebNode(node, scope, path);
  const drawn = cell ? cell(rendered, record(node) ?? {}) : rendered;
  return drawn ? [drawn] : [];
}

/**
 * The axes a child will fill in its line: both for a visible unsized spacer, else those its type
 * fills by default (a slider's width, or an expanded search bar's width and height). Its repeat
 * placeholders bind, its visibleWhen must keep it, and its style includes matching styleWhen entries.
 */
function childFillAxes(entry: unknown, scope: WebRenderScope, path: string): WebAxis[] {
  const prepared = preparedNode(entry, scope, path);
  if (!prepared) {
    return [];
  }
  const { styled, scope: local } = prepared;
  if (isUnsizedSpacer(styled)) {
    return ["width", "height"];
  }
  const style = record(styled.style) ?? {};
  // An authored `fill` grows the parent just as a default fill does (fillMax either way).
  const authored = (["width", "height"] as const).filter((axis) => style[axis] === "fill");
  // A nested line or card grows around its own filling child, so its parent grows too.
  const inferred = GROWING_CONTAINERS.has(String(styled.type))
    ? lineFillAxes(styled, local, path, lineMainAxis(styled)).filter(
        (axis) => style[axis] === undefined,
      )
    : styled.type === "searchBar"
      ? searchBarFillAxes(styled, local, { bound })
      : defaultFillAxes(styled);
  return [...authored, ...inferred];
}

/** Containers that pass their content height bound on to their children. */
const BOUNDING_CONTAINERS: ReadonlySet<string> = new Set(["row", "column", "box"]);

/** Containers that grow on an axis when a child fills it, as a Compose parent does. */
const GROWING_CONTAINERS: ReadonlySet<string> = new Set(["row", "column", "box", "card"]);

/** A visible child with a positive weight, which takes a share of its line's main axis. */
function isWeighted(entry: unknown, scope: WebRenderScope, path: string): boolean {
  const weight = record(preparedNode(entry, scope, path)?.styled.style)?.weight;
  return typeof weight === "number" && weight > 0;
}

/**
 * The axes on which a container grows because a child fills them; a repeat with no rows renders
 * no children. A line with a weighted child also grows on its main axis, as a bounded Compose
 * Row or Column takes its max size there and shares what is left among its weighted children.
 */
function lineFillAxes(
  raw: Raw,
  scope: WebRenderScope,
  path: string,
  mainAxis?: WebAxis,
): WebAxis[] {
  // Each repeat row binds its own placeholders, as `children` renders it (#16803).
  const rows = rowScopes(raw, scope);
  const sized = columnSized(raw, scope, path);
  if (!Array.isArray(sized.children) || rows.length === 0) {
    return [];
  }
  const list: unknown[] = sized.children;
  // One prepare per row: a repeated row measures its instances' children as one row (#16711).
  const own = rowFillAxes(raw, path, rows.map(prepareIn), scope);
  // Children see the bound this container passes them, as rendering gives it (see `line`, `box`).
  const bound = BOUNDING_CONTAINERS.has(String(raw.type))
    ? contentHeightBound(raw.style, scope.heightBound)
    : undefined;
  const slots = rows.flatMap((row) =>
    list.map((e) => [e, { ...row, heightBound: bound }] as const),
  );
  const axes = new Set([...own, ...slots.flatMap(([e, s]) => childFillAxes(e, s, path))]);
  if (mainAxis && slots.some(([e, s]) => isWeighted(e, s, path))) {
    axes.add(mainAxis);
  }
  return (["width", "height"] as const).filter((axis) => axes.has(axis));
}

const prepareIn = (s: WebRenderScope) => (e: unknown, at: string) => preparedNode(e, s, at)?.styled;

/** A column or card whose children carry the height share it hands each (see withColumnHeights). */
const columnSized = (raw: Raw, scope: WebRenderScope, path: string) => {
  const bound = contentHeightBound(raw.style, scope.heightBound);
  return withColumnHeights(raw, path, prepareIn(child(scope, {})), bound);
};

const line =
  (axis: "row" | "column"): NodeRenderer =>
  (raw, scope, path) => {
    // A wrap-sized line around a filling child grows to its parent on that axis, as a Compose
    // parent does around a fillMax child; otherwise it would shrink to nothing.
    const sized = columnSized(raw, scope, path);
    const node = filling(
      sized,
      lineFillAxes(sized, scope, path, axis === "row" ? "width" : "height"),
    );
    const inner = child(scope, {
      inBox: false,
      style: containerChildStyle(scope, node, axis),
      heightBound: contentHeightBound(node.style, scope.heightBound),
    });
    const bounds = { ...scope, style: inner.style };
    // A repeated row measures its instances' children as one row, as Compose does once
    // PrototypeRepeat has expanded them (#16711).
    const repeated =
      axis === "row" && node.repeat !== undefined
        ? rowRepeatMeasured(node, path, rowScopes(node, inner).map(prepareIn), bounds)
        : undefined;
    const rowed =
      repeated?.node ??
      (axis === "row"
        ? rowMeasured(node, path, prepareIn(inner), bounds)
        : columnMeasured(node, inner, path, spacingOf(node)));
    const { attrs, style } = base(rowed, scope, lineCss(axis, rowed.style));
    const kids = repeated
      ? instanceChildren(rowed, inner, path, repeated.instances)
      : children(rowed, inner, path);
    return el("div", { attrs, style }, kids);
  };

/**
 * A column or card with its children measured in order, as Compose's Column measures them (see
 * columnSequentialChildren). Only under a bounded height, where a filling child has height left to
 * take, and only on Android: SwiftUI's VStack shares the height with its flexible siblings
 * instead. A repeat column's children are one template, so they stay as authored. Fill axes are
 * worked out only up to the first child that takes the height.
 */
function columnMeasured(node: Raw, inner: WebRenderScope, path: string, spacing: number): Raw {
  if (
    inner.style.platform === "ios" ||
    inner.style.unboundedHeight === true ||
    node.repeat !== undefined ||
    !Array.isArray(node.children) ||
    node.children.length < 2
  ) {
    return node;
  }
  const entries: unknown[] = node.children;
  const at = (index: number) => `${path}.children[${index}]`;
  const prepare = inFlow(prepareIn(inner));
  const nodes = entries.map((entry, index) => prepare(entry, at(index)));
  const fills = (index: number) =>
    childFillAxes(entries[index], inner, at(index)).includes("height");
  const measured = columnSequentialChildren(entries, nodes, fills, spacing);
  return measured === entries ? node : { ...node, children: measured };
}

/** A column's authored `spacing`, else 0. */
const spacingOf = (node: Raw): number => {
  const spacing = record(node.style)?.spacing;
  return typeof spacing === "number" ? spacing : 0;
};

/** A repeated row's measured instances, each drawn in its own repeat scope. */
function instanceChildren(
  node: Raw,
  scope: WebRenderScope,
  path: string,
  instances: readonly (readonly unknown[])[],
): WebChild[] {
  return rowScopes(node, scope).flatMap((instance, index) =>
    (instances[index] ?? []).flatMap((entry, at) =>
      renderOrSkip(entry, instance, `${path}.children[${at}]`),
    ),
  );
}

const box: NodeRenderer = (raw, scope, path) => {
  // A wrap-sized box grows around a filling child, as a Compose Box does.
  const node = filling(raw, lineFillAxes(raw, scope, path));
  const { attrs, style } = base(node, scope, boxLayoutCss(node.style));
  const inner = child(scope, {
    inBox: true,
    style: containerChildStyle(scope, node, undefined),
    heightBound: contentHeightBound(node.style, scope.heightBound),
  });
  return el("div", { attrs, style }, children(node, inner, path));
};

const text: NodeRenderer = (node, scope) => {
  const maxLines = record(node.style)?.maxLines;
  const clamp: Record<string, string> =
    typeof maxLines === "number"
      ? {
          display: "-webkit-box",
          "-webkit-box-orient": "vertical",
          "-webkit-line-clamp": String(maxLines),
          overflow: "hidden",
        }
      : {};
  const { attrs, style } = base(node, scope, { ...clamp, [WHITE_SPACE]: "pre-wrap" });
  return el(
    "span",
    { attrs, style },
    textRuns(node, (value) => bound(value, scope), scope.style),
  );
};

const scroll: NodeRenderer = (node, scope, path) => {
  const horizontal = node.axis === "horizontal";
  const fade = fadeEdgesCss(node, scope.style);
  const { attrs, style } = base(node, scope, {
    display: FLEX,
    // A reverse scroll starts at its end, as reverseScrolling does; its one child keeps its order.
    [FLEX_DIRECTION]: `${horizontal ? "row" : "column"}${node.reverse === true ? "-reverse" : ""}`,
    // Like the native start-aligned Box, wrap-sized content keeps its own cross-axis size.
    [ALIGN_ITEMS]: "flex-start",
    [horizontal ? "overflow-x" : "overflow-y"]: "auto",
    ...fade.style,
  });
  const inner = child(scope, scrollChildPatch(scope, node));
  const scrollAttrs = { ...attrs, ...fade.attrs };
  return el("div", { attrs: scrollAttrs, style }, renderOrSkip(node.child, inner, `${path}.child`));
};

const spacer: NodeRenderer = (node, scope) => el("div", base(spacerFilled(node), scope));

const divider: NodeRenderer = (node, scope) => {
  const vertical = node.orientation === "vertical";
  // The authored colour paints the line, as natively; otherwise outlineVariant.
  const color =
    cssColor(record(node.style)?.color, scope.style) ??
    cssColor("outlineVariant", scope.style) ??
    "rgba(0,0,0,0.12)";
  return el(
    "div",
    base(
      node,
      scope,
      vertical
        ? { width: "1px", [ALIGN_SELF]: STRETCH, [BACKGROUND_COLOR]: color }
        : // Inside a box grid the line axis is horizontal, so it stretches there too.
          {
            height: "1px",
            [ALIGN_SELF]: STRETCH,
            [JUSTIFY_SELF]: STRETCH,
            [BACKGROUND_COLOR]: color,
          },
    ),
  );
};

const icon: NodeRenderer = (node, scope, path) => {
  const name = typeof node.name === "string" ? node.name : undefined;
  const glyph = name ? scope.glyphs?.glyph(name, prototypeIconVariant(node.variant)) : undefined;
  if (!glyph && scope.glyphs) {
    const id = typeof node.id === "string" ? { id: node.id } : {};
    scope.unsupported.push({ type: "icon", ...id, path, reason: "iconMissing" });
  }
  const { attrs, style } = base(node, scope, glyph ? ICON_BOX : ICON_PLACEHOLDER);
  return el("span", { attrs: { ...attrs, title: name ?? "", role: "img" }, style }, [
    glyph ? glyphSvg(glyph) : iconInitial(node.name),
  ]);
};

const image = webImageRenderer({ base, bound });

/**
 * A control whose enabledWhen is decidably false draws disabled (Material's 0.38 opacity) and
 * says so to assistive tech, as the native controls do. Undecidable conditions stay enabled.
 */
function disabledState(
  node: Raw,
  scope: WebRenderScope,
): { css: Record<string, string>; attrs: Record<string, string> } {
  const enabled =
    node.enabledWhen === undefined || conditionHolds(node.enabledWhen, presentation(scope));
  return enabled
    ? { css: {}, attrs: {} }
    : { css: { opacity: "0.38" }, attrs: { "aria-disabled": "true" } };
}

/** App-bar navigation and action slots draw as icon placeholders labelled with their action. */
function appBarIcons(slots: readonly unknown[], scope: WebRenderScope, path: string): WebElement[] {
  return slots.flatMap((slot) => {
    const action = record(slot);
    if (typeof action?.icon !== "string") {
      return [];
    }
    const glyph = icon({ type: "icon", name: action.icon }, scope, path);
    const label = typeof action.label === "string" ? bound(action.label, scope) : action.icon;
    return [
      el("span", { attrs: { role: "button", [ARIA_LABEL]: label }, style: { padding: "12px" } }, [
        glyph,
      ]),
    ];
  });
}

/**
 * Material 3 top app bar sizes: small and center-aligned are 64 dp with a 22 sp title; medium and
 * large put a 28 or 36 sp title below the icon row, in a 112 or 152 dp bar.
 */
const APP_BAR_VARIANTS: Readonly<Record<string, { height: number; title: number }>> = {
  small: { height: 64, title: 22 },
  centerAligned: { height: 64, title: 22 },
  medium: { height: 112, title: 28 },
  large: { height: 152, title: 36 },
};

/**
 * An expanded bar's title takes its own line below the icons; a center-aligned title is centred
 * on the whole bar, whatever slots sit beside it; a small bar's title fills the space between.
 */
function appBarTitleStyle(variant: string, expanded: boolean): Record<string, string> {
  if (expanded) {
    return { order: "1", [FLEX_BASIS]: "100%", [PADDING_BOTTOM]: "16px" };
  }
  return variant === "centerAligned"
    ? {
        position: ABSOLUTE,
        left: "0",
        right: "0",
        [TEXT_ALIGN]: CENTER,
        [POINTER_EVENTS]: "none",
      }
    : { flex: "1 1 auto" };
}

const topAppBar: NodeRenderer = (node, scope, path) => {
  const variant = typeof node.variant === "string" ? node.variant : "small";
  const size = APP_BAR_VARIANTS[variant] ?? APP_BAR_VARIANTS.small!;
  const expanded = variant === "medium" || variant === "large";
  const { attrs, style } = base(node, scope, {
    display: FLEX,
    "flex-wrap": expanded ? "wrap" : "nowrap",
    [ALIGN_ITEMS]: CENTER,
    "align-content": "space-between",
    // Like the native bar, it takes no window insets of its own: status-bar clearance comes only
    // from an authored safeAreaPadding.
    [MIN_HEIGHT]: `${size.height}px`,
    [PADDING_INLINE]: "16px",
    [FONT_SIZE]: fontPx(size.title, scope.style),
    [ALIGN_SELF]: STRETCH,
    position: RELATIVE,
    ...roleCss(scope, "surface", "onSurface"),
  });
  const actions = Array.isArray(node.actions) ? node.actions : [];
  const title = el("span", { style: appBarTitleStyle(variant, expanded) }, [
    bound(node.title, scope),
  ]);
  return el("div", { attrs: { ...attrs, role: "heading" }, style }, [
    ...appBarIcons([node.navigationIcon], scope, path),
    title,
    // When the title leaves the flow (its own line, or centred on the bar), a spacer keeps the
    // actions at the end.
    ...(expanded || variant === "centerAligned"
      ? [el("span", { style: { flex: "1 1 auto" } })]
      : []),
    ...appBarIcons(actions, scope, path),
  ]);
};

/** The typed value (masked when secure), or the placeholder when the field is empty. */
function fieldValue(node: Raw, scope: WebRenderScope): { shown: string; empty: boolean } {
  // A state key inside a repeat may hold item placeholders, which bind first.
  const key = typeof node.stateKey === "string" ? bound(node.stateKey, scope) : undefined;
  const value = key === undefined ? undefined : scope.condition.state[key];
  if (typeof value !== "string" || value === "") {
    return { shown: bound(node.placeholder ?? node.label, scope), empty: true };
  }
  // A secure field never shows its value, as the native password transformation does.
  const secure = node.secure === true || node.keyboardType === "password";
  return { shown: secure ? "•".repeat([...value].length) : value, empty: false };
}

/**
 * A Material field's label sits inside an empty field with no placeholder (fieldValue draws it
 * there); once the field holds a value or shows a placeholder, the label floats above it.
 */
function floatingLabel(node: Raw, empty: boolean, scope: WebRenderScope): WebElement[] {
  if (typeof node.label !== "string" || (empty && node.placeholder === undefined)) {
    return [];
  }
  return [
    el(
      "span",
      {
        attrs: { "data-slot": "label" },
        style: { [FONT_SIZE]: fontPx(12, scope.style), opacity: "0.8" },
      },
      [bound(node.label, scope)],
    ),
  ];
}

/** As on the devices: a decidable error shows errorText, else the supporting text. */
function fieldCaption(node: Raw, error: boolean, scope: WebRenderScope): WebElement[] {
  const caption = error ? (node.errorText ?? node.supportingText) : node.supportingText;
  if (typeof caption !== "string") {
    return [];
  }
  const color = cssColor(error ? "error" : "onSurfaceVariant", scope.style);
  return [
    el(
      "span",
      {
        attrs: error ? { role: "alert" } : {},
        style: {
          [FONT_SIZE]: fontPx(12, scope.style),
          padding: "0 16px",
          ...(color ? { color } : {}),
        },
      },
      [bound(caption, scope)],
    ),
  ];
}

/** Whether a field's `errorWhen` decidably holds, which shows its error as on both devices. */
function fieldErrored(node: Raw, scope: WebRenderScope): boolean {
  return node.errorWhen !== undefined && decide(node.errorWhen, presentation(scope)) === true;
}

const textField: NodeRenderer = (node, scope, path) => {
  const { shown, empty } = fieldValue(node, scope);
  const error = fieldErrored(node, scope);
  const disabled = disabledState(node, scope);
  const { attrs, style } = base(node, scope, {
    display: FLEX,
    [ALIGN_ITEMS]: CENTER,
    [MIN_HEIGHT]: "56px",
    padding: "0 16px",
    gap: "12px",
    ...fieldChrome(node, error, scope),
    ...(empty ? { opacity: "0.7" } : {}),
    ...disabled.css,
  });
  const caption = fieldCaption(node, error, scope);
  // With a caption, the wrapper is what the parent lays out, so it takes the field's sizing.
  const [outer, inner] = caption.length === 0 ? [{}, style] : splitParentFacing(style);
  const box = el("div", { attrs: { ...attrs, role: "textbox", ...disabled.attrs }, style: inner }, [
    ...namedIcon(node.leadingIcon, scope),
    el("span", { style: { display: FLEX, [FLEX_DIRECTION]: COLUMN, flex: "1 1 auto" } }, [
      ...floatingLabel(node, empty, scope),
      el("span", { style: multilineCss(node, scope.style) }, [shown]),
    ]),
    // The trailing slot is an {icon, label} action, like an app-bar action.
    ...appBarIcons([node.trailingIcon], scope, path),
  ]);
  const field = caption.length === 0 ? box : withOverContentLayers(box, node.style, scope.style);
  return caption.length === 0
    ? field
    : el("div", { style: { ...outer, display: FLEX, [FLEX_DIRECTION]: COLUMN, gap: "4px" } }, [
        field,
        ...caption,
      ]);
};

/** Whether a toggle's state key, with repeat placeholders bound first, holds `true`. */
function isOn(stateKey: unknown, scope: WebRenderScope): boolean {
  const key = typeof stateKey === "string" ? bound(stateKey, scope) : undefined;
  return key !== undefined && scope.condition.state[key] === true;
}

const toggle =
  (role: "switch" | "checkbox"): NodeRenderer =>
  (node, scope) => {
    const on = isOn(node.stateKey, scope);
    const disabled = disabledState(node, scope);
    const { attrs, style } = base(node, scope, {
      display: FLEX,
      [ALIGN_ITEMS]: CENTER,
      gap: "12px",
      [MIN_HEIGHT]: "48px",
      ...disabled.css,
    });
    const semantics = { ...attrs, role, [ARIA_CHECKED]: String(on), ...disabled.attrs };
    // Android's label is a plain Text in the theme's bodyLarge (#16611).
    const label =
      typeof node.label === "string"
        ? [
            el("span", { style: textCss({ textStyle: "bodyLarge" }, scope.style) }, [
              bound(node.label, scope),
            ]),
          ]
        : [];
    const mark = toggleMark(role, on, scope);
    // As on both devices, a switch's label leads its track and a checkbox's box leads its label.
    return el(
      "div",
      { attrs: semantics, style },
      role === "switch" ? [...label, mark] : [mark, ...label],
    );
  };

/**
 * A card's container role per variant, as CardDefaults gives them (#16611): ElevatedCard's
 * surfaceContainerLow, OutlinedCard's surface, else the filled Card's surfaceContainerHighest.
 */
const CARD_FILLED = "surfaceContainerHighest";
const CARD_CONTAINER_ROLES: Readonly<Record<string, string>> = {
  elevated: "surfaceContainerLow",
  outlined: "surface",
};

const card: NodeRenderer = (raw, scope, path) => {
  // A card hugs its content, but grows like a line around a child that fills; each child carries
  // the height the card's column hands it.
  const sized = columnSized(raw, scope, path);
  const node = filling(sized, lineFillAxes(sized, scope, path));
  const { attrs, style } = base(node, scope, {
    display: FLEX,
    [FLEX_DIRECTION]: COLUMN,
    // Material's ColumnScope keeps wrap-sized content at its own width.
    [ALIGN_ITEMS]: "flex-start",
    [BORDER_RADIUS]: "12px",
    // The container is a skin metric; the layout is shared.
    ...(scope.skin === "ios"
      ? iosCardChrome(node.variant, scope)
      : roleCss(scope, CARD_CONTAINER_ROLES[String(node.variant)] ?? CARD_FILLED, "onSurface")),
  });
  const inner = child(scope, { inBox: false, style: containerChildStyle(scope, node, "column") });
  // Material's Card lays out its content in a Column, with no spacing.
  return el("div", { attrs, style }, children(columnMeasured(node, inner, path, 0), inner, path));
};

/** A list item's trailing switch, checkbox or icon, drawn from spec state. */
/** An icon slot named by an icon name, drawn with the icon placeholder; nothing when absent. */
function namedIcon(name: unknown, scope: WebRenderScope): WebElement[] {
  return typeof name === "string" ? [icon({ type: "icon", name }, scope, "")] : [];
}

const KIT: WebRenderKit = {
  base,
  child,
  children,
  bound,
  icon,
  roleCss,
  disabledState,
  renderNode: renderWebNode,
  safeAreaEdges,
  fieldErrored,
};

const materialButton = materialButtonRenderer(KIT);
const listItem = listItemRenderer(KIT);

export const WEB_NODE_RENDERERS: Readonly<Record<string, NodeRenderer>> = {
  box,
  row: line("row"),
  column: line("column"),
  scroll,
  text,
  spacer,
  divider,
  icon,
  image,
  topAppBar,
  textField,
  switch: toggle("switch"),
  checkbox: toggle("checkbox"),
  card,
  listItem,
  button: materialButton,
  ...webCollectionRenderers(KIT),
  ...webControlRenderers(KIT),
  ...webSelectionRenderers(KIT, materialButton),
  ...webMediaRenderers(KIT),
  ...webMapRenderers(KIT),
  ...webStackRenderers(KIT),
  ...webIndicatorRenderers(KIT),
};

const WEB_LAYER_RENDERERS = { ...webSheetLayers(KIT), ...webModalLayers(KIT) };
export const WEB_LAYER_RENDERED_TYPES: readonly string[] = Object.keys(WEB_LAYER_RENDERERS);

const WEB_SKINS = webSkins(KIT);

function placeholder(node: Raw, scope: WebRenderScope, path: string): WebElement {
  const type = String(node.type);
  const id = typeof node.id === "string" ? node.id : undefined;
  scope.unsupported.push({ type, ...(id ? { id } : {}), path, reason: "unsupportedType" });
  const { attrs, style } = base(node, scope, {
    border: "1px dashed currentColor",
    padding: "4px",
    [FONT_SIZE]: "11px",
    opacity: "0.7",
  });
  return el("div", { attrs: { ...attrs, "data-unsupported": type }, style }, [
    id ? `${type} #${id}` : type,
  ]);
}

/** One node and its subtree, or undefined when its `visibleWhen` does not hold. */
/**
 * Binds a repeat instance into a node's conditions, typed operands and state keys, through the
 * devices' own field walk. Text fields are left for `bound()`, so each text binds exactly once, in
 * the device order (data, then repeat items, then state). Actions never run in a still, so their
 * emit bindings stay as authored.
 */
function bindStructure(node: Raw, path: string, instance: Instance): Raw {
  return mapBindableFields(node, path, (value, _at, kind) => {
    if (kind === "text" || typeof value !== "string") {
      return value;
    }
    return kind === "operand" ? bindTyped(value, instance) : bindText(value, instance);
  });
}

/** The scope every condition reads: spec state with any pager locals over it. */
function presentation(scope: WebRenderScope): ConditionScope {
  return scope.textLocals
    ? { ...scope.condition, state: { ...scope.condition.state, ...scope.textLocals } }
    : scope.condition;
}

/**
 * The node's style with every `styleWhen` entry whose condition holds merged over it in authored
 * order, as the devices resolve it. An entry the still cannot decide is not applied.
 */
function resolvedStyle(node: Raw, scope: WebRenderScope): Raw | undefined {
  const entries = Array.isArray(node.styleWhen) ? node.styleWhen : [];
  return entries.reduce<Raw | undefined>((style, entry) => {
    const when = record(entry);
    return when && decide(when.when, presentation(scope)) === true
      ? { ...style, ...record(when.style) }
      : style;
  }, record(node.style));
}

/**
 * What rendering and parent fill inference both see of a node: its repeat placeholders bound
 * (through the devices' own contract), a pager's locals set before its own conditions run, its
 * `visibleWhen` (undefined when hidden) and its `styleWhen` merged. One path, so the two agree.
 */
export function preparedNode(
  node: unknown,
  scope: WebRenderScope,
  path: string,
): { styled: Raw; scope: WebRenderScope } | undefined {
  const authored = record(node);
  if (!authored || typeof authored.type !== "string") {
    return undefined;
  }
  const instance = scope.instances.at(-1);
  const raw = instance ? bindStructure(authored, path, instance) : authored;
  const local = withPagerLocals(raw, scope, KIT);
  if (raw.visibleWhen !== undefined && !conditionHolds(raw.visibleWhen, presentation(local))) {
    return undefined;
  }
  const style = withSafeInset(resolvedStyle(raw, local), raw, local);
  return { styled: { ...raw, style }, scope: local };
}

export function renderWebNode(
  node: unknown,
  scope: WebRenderScope,
  path: string,
): WebElement | undefined {
  const prepared = preparedNode(node, scope, path);
  if (!prepared) {
    return undefined;
  }
  const { styled, scope: local } = prepared;
  const own: WebRenderScope = { ...local, ownInsets: safeAreaEdges(styled) };
  const layer = WEB_LAYER_RENDERERS[String(styled.type)];
  if (layer) {
    layer(styled, own, path);
    return undefined;
  }
  const type = String(styled.type);
  const renderer = WEB_SKINS[own.skin ?? "android"].renderers[type] ?? WEB_NODE_RENDERERS[type];
  const element = renderer
    ? withSwipeActions(renderer(styled, own, path), styled, own, KIT)
    : placeholder(styled, own, path);
  const shaded = shaderFallback(styled, path);
  if (shaded) {
    own.unsupported.push(shaded);
  }
  // The layers belong to the node's own box; a wrapper (a captioned field) layers its box itself.
  const layered =
    element.attrs["data-node"] === undefined
      ? element
      : withOverContentLayers(element, styled.style, own.style);
  return withAnchorNames(withLaterMinStrut(layered, styled, own.style), styled, path, own);
}

/** A node a menu or tooltip anchors to, named for CSS anchor positioning (#16536). */
function withAnchorNames(
  element: WebElement,
  node: Raw,
  path: string,
  scope: WebRenderScope,
): WebElement {
  const names = webAnchorNames(node, path, scope);
  return names.length === 0
    ? element
    : { ...element, style: { ...element.style, "anchor-name": names.join(", ") } };
}
