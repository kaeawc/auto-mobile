import { record, type Raw } from "../prototypeTemplate";
import { boundsOwnHeight, COLUMN_MEASURE_KEY, type ColumnMeasure } from "./webStyle";

/** A column child as the sequential measure sees it: as rendering resolves it, and its fill. */
export interface ColumnEntry {
  /** The child as rendering will see it, or undefined when it is hidden or drawn in a layer. */
  readonly node: Raw | undefined;
  /** Whether it fills the column's height, authored or by default, as Compose's fillMaxHeight. */
  readonly fillsHeight: boolean;
}

const weighted = (node: Raw): boolean => {
  const weight = record(node.style)?.weight;
  return typeof weight === "number" && weight > 0;
};

/**
 * Whether a child takes every height its earlier siblings left: a visible, unweighted child that
 * fills the height with nothing capping it. A dp height or `maxHeight` applies after the fill, so
 * such a child may leave height for its later siblings, and CSS flex already sizes it that way.
 */
const takes = ({ node, fillsHeight }: ColumnEntry): boolean =>
  node !== undefined && fillsHeight && !weighted(node) && !boundsOwnHeight(node.style);

function withMeasure(entry: unknown, measure: ColumnMeasure): unknown {
  const node = record(entry);
  return node
    ? { ...node, style: { ...record(node.style), [COLUMN_MEASURE_KEY]: measure } }
    : entry;
}

/**
 * A column's children as Compose's `Column` measures them under a bounded height: each unweighted
 * child in order against the height the earlier ones left, then the weighted children against what
 * remains. The first child that fills the height (see takes) therefore takes all of it, and every
 * later unweighted child and every weighted child is measured against none: a `bottomNav` after a
 * pager draws nothing on Android (#19365).
 *
 * CSS flex has no sequential measure, so the taker becomes the column's lone grower (`flex: 1 1
 * 0`) and those siblings are zeroed (`max-height: 0`), the later ones also taking back the column's
 * `spacing` before them, which Compose only gives while height is left. Children before the taker
 * keep their content height. With no taker, or no sibling it zeroes, the entries come back
 * unchanged: a lone filling child already takes the rest as a `fill` grows (`flex: 1 1 auto`).
 *
 * `children` pairs each authored entry with how rendering resolves it, in order.
 */
export function columnSequentialChildren(
  entries: readonly unknown[],
  children: readonly ColumnEntry[],
  spacing: number,
): readonly unknown[] {
  const taker = children.findIndex(takes);
  const zeroes = children.some(
    ({ node }, index) => node !== undefined && index !== taker && (index > taker || weighted(node)),
  );
  if (taker < 0 || !zeroes) {
    return entries;
  }
  return entries.map((entry, index) => {
    const node = children[index]?.node;
    if (!node) {
      return entry;
    }
    if (index === taker) {
      return withMeasure(entry, { take: true });
    }
    const later = index > taker;
    if (!later && !weighted(node)) {
      return entry;
    }
    return withMeasure(
      entry,
      later && spacing > 0 ? { zero: true, dropGap: spacing } : { zero: true },
    );
  });
}
