import type { ElementBounds } from "../../../../models/ElementBounds";
import type { ObserveResult, SkeletonElement } from "../../../../models/ObserveResult";
import { boundsArea, intersectBounds } from "../../../../utils/bounds";
import { isEditableElementProperties } from "../../../utility/elementProperties";
import { isImeKeyEntry, type SearchableEntry } from "../../../utility/SearchableNode";
import { subtractCover, uniqueBySource } from "../../ApplicationWindowCover";
import { getHierarchyNodeSource } from "../elementProvenance";
import { area, nonEmptyString, type Bounds, type SkeletonAccumulator } from "./rowModel";

/** A row with less than this share of its area visible is `clipped` (#19469). */
export const CLIPPED_VISIBLE_FRACTION = 0.5;

type Viewport = Pick<ObserveResult["screenSize"], "width" | "height">;
type Owners = ReadonlyMap<SearchableEntry["source"], SearchableEntry>;

/** The captured entry each row was merged from, by its owning (lowest window rank) copy. */
function ownerEntries(nodes: readonly SearchableEntry[]): Owners {
  return new Map(uniqueBySource(nodes).map((entry) => [entry.source, entry]));
}

function ownerOf(acc: SkeletonAccumulator, owners: Owners): SearchableEntry | undefined {
  const source = acc.target && getHierarchyNodeSource(acc.target);
  return source ? owners.get(source) : undefined;
}

/**
 * A scroll container's first item is content, not its label, and a scroll container that is mostly
 * out of view still scrolls, so only the other actionable rows are labelled or judged clipped.
 */
function isTargetRow(acc: SkeletonAccumulator): boolean {
  return acc.affordances.size > 0 && !acc.affordances.has("scroll");
}

/** An editable field's placeholder, which tapOn's hint tier also matches. */
function fieldHint(entry: SearchableEntry): string | undefined {
  return isEditableElementProperties(entry.properties)
    ? nonEmptyString(entry.properties["hint-text"])?.trim()
    : undefined;
}

/**
 * A separate tap target or scroll container names itself or its content, not the row around it.
 * A tappable child filling the row's exact frame is the same target (a wrapper and its content
 * panel, #17465), so its text still labels the row.
 */
function ownsItsSubtree(entry: SearchableEntry, owner: SearchableEntry): boolean {
  if (entry.affordances.includes("scroll")) {
    return true;
  }
  const [a, b] = [entry.bounds, owner.bounds];
  const sameFrame =
    !!a &&
    !!b &&
    a.left === b.left &&
    a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom;
  return entry.affordances.includes("tap") && !sameFrame;
}

/** The index just past `entry`'s subtree; entries are pre-order per root. */
function subtreeEnd(nodes: readonly SearchableEntry[], entry: SearchableEntry): number {
  let end = entry.index + 1;
  while (end < nodes.length && nodes[end].depth > entry.depth) {
    end += 1;
  }
  return end;
}

/**
 * The first labelled node of `owner`'s subtree in capture order. Nested tap targets and scroll
 * containers are skipped with their subtrees, so a card holding only a "Delete" button is not
 * labelled "Delete".
 */
function firstDescendantLabel(
  nodes: readonly SearchableEntry[],
  owner: SearchableEntry,
): string | undefined {
  const end = subtreeEnd(nodes, owner);
  let at = owner.index + 1;
  while (at < end) {
    const entry = nodes[at];
    if (ownsItsSubtree(entry, owner) || isImeKeyEntry(entry)) {
      at = subtreeEnd(nodes, entry);
      continue;
    }
    const label = entry.displayedLabel ?? fieldHint(entry);
    if (label !== undefined) {
      return label;
    }
    at += 1;
  }
  return undefined;
}

/**
 * Label each still-unlabelled actionable row (#19469). The #5869 hoist only folds plain text, so a
 * row whose label sits on a descendant with its own non-tap affordance (a long-press text, a
 * field), or only in a field's hint, came through with no label. It now takes its own field hint,
 * else the first such descendant label. A row with none is marked `unlabeled` rather than silently
 * omitting the key. Run on the emitted actionable rows, after shadow dedup, so two bare twins at
 * one frame still collapse into one row.
 */
function labelUnlabelledRows(
  rows: readonly SkeletonAccumulator[],
  nodes: readonly SearchableEntry[],
  owners: Owners,
): void {
  for (const acc of rows) {
    if (acc.label !== undefined || !isTargetRow(acc)) {
      continue;
    }
    const owner = ownerOf(acc, owners);
    const label = owner && (fieldHint(owner) ?? firstDescendantLabel(nodes, owner));
    if (label === undefined) {
      acc.unlabeled = true;
    } else {
      acc.label = label;
      acc.inheritedLabel = true;
    }
  }
}

function toBox([left, top, right, bottom]: Bounds): ElementBounds {
  return { left, top, right, bottom };
}

/** Bounds of every scroll container above `owner` that has an area; each one clips its content. */
function scrollAncestorClips(
  nodes: readonly SearchableEntry[],
  owner: SearchableEntry,
): ElementBounds[] {
  const clips: ElementBounds[] = [];
  for (
    let parent = owner.parentIndex === undefined ? undefined : nodes[owner.parentIndex];
    parent;
    parent = parent.parentIndex === undefined ? undefined : nodes[parent.parentIndex]
  ) {
    if (parent.categories.scrollable && parent.bounds && boundsArea(parent.bounds) > 0) {
      clips.push(parent.bounds);
    }
  }
  return clips;
}

/** The area of `bounds` left after the clips and partial covers. */
function visibleArea(
  bounds: ElementBounds,
  clips: readonly ElementBounds[],
  covers: readonly ElementBounds[],
): number {
  let visible: ElementBounds | null = bounds;
  for (const clip of clips) {
    visible = visible && intersectBounds(visible, clip);
  }
  if (!visible) {
    return 0;
  }
  const exposed = covers.reduce(
    (regions, cover) => regions.flatMap((region) => subtractCover(region, cover)),
    [visible],
  );
  return exposed.reduce((sum, region) => sum + boundsArea(region), 0);
}

/** Rows the clipped check judges: actionable non-scroll rows in screen space with an area. */
function isJudgedForClipping(acc: SkeletonAccumulator): boolean {
  return (
    !acc.occluded && isTargetRow(acc) && !acc.space && !acc.boundsSpace && area(acc.bounds) > 0
  );
}

function screenClips(screen: Viewport | undefined): ElementBounds[] {
  return screen && screen.width > 0 && screen.height > 0
    ? [{ left: 0, top: 0, right: screen.width, bottom: screen.height }]
    : [];
}

/**
 * Mark actionable rows with less than half their area visible as `clipped` (#19469): the part
 * inside every enclosing scroll container (and, given a `screen`, the screen), minus the keyboard's
 * partial cover. Android reports bounds already cut to their scrolling parent and the screen, and
 * an Android XR `screenSize` is not the capture's coordinate space, so Android callers pass no
 * screen and the flag there mostly comes from the keyboard. A row under an app bar is not detected.
 * Scroll containers, occluded rows, rows with no area and rows outside screen space (XR panels,
 * visionOS ornaments) are not judged.
 */
function markClippedRows(
  rows: readonly SkeletonAccumulator[],
  { nodes, owners }: { nodes: readonly SearchableEntry[]; owners: Owners },
  screen: Viewport | undefined,
): void {
  const screenClip = screenClips(screen);
  for (const acc of rows.filter(isJudgedForClipping)) {
    const owner = ownerOf(acc, owners);
    const clips = [...screenClip, ...(owner ? scrollAncestorClips(nodes, owner) : [])];
    const covers = (acc.partialCovers ?? []).map(toBox);
    if (
      visibleArea(toBox(acc.bounds), clips, covers) <
      area(acc.bounds) * CLIPPED_VISIBLE_FRACTION
    ) {
      acc.clipped = true;
    }
  }
}

/**
 * Label or mark every actionable row and flag the mostly hidden ones (#19469). Only iOS rows are
 * clipped by the screen; see {@link markClippedRows}. Without a capture (hand-built element sets)
 * no descendant or scroll container is known, so unlabelled rows are marked `unlabeled`.
 */
export function describeActionableRows(
  rows: readonly SkeletonAccumulator[],
  nodes: readonly SearchableEntry[] | undefined,
  { viewport, ios }: { viewport?: Viewport; ios?: boolean },
): void {
  const captured = nodes ?? [];
  const owners = ownerEntries(captured);
  labelUnlabelledRows(rows, captured, owners);
  markClippedRows(rows, { nodes: captured, owners }, ios ? viewport : undefined);
}

/** Emit `occluded`, `clipped` and `unlabeled` only when set, so plain rows cost no bytes. */
export function copyVisibilityFlags(
  acc: SkeletonAccumulator,
  entry: Pick<SkeletonElement, "occluded" | "clipped" | "unlabeled">,
): void {
  if (acc.occluded) {
    entry.occluded = true;
  }
  if (acc.clipped) {
    entry.clipped = true;
  }
  if (acc.unlabeled) {
    entry.unlabeled = true;
  }
}
