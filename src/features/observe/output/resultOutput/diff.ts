import type { Element } from "../../../../models/Element";
import type { ObserveResult, SkeletonElement } from "../../../../models/ObserveResult";
import type { ViewHierarchyNode } from "../../../../models/ViewHierarchyResult";
import { projectSkeletonElement } from "../SkeletonProjection";
import { SearchableHierarchy, type SearchableEntry } from "../../../utility/SearchableNode";
import { GENERATED_VIEW_ID_PATTERN } from "../../android/StableNodeIdentity";
import { boundsKey, flattenForDiff, isIosObservation, groupByKey, toNodeArray } from "./hierarchy";
import {
  type ObserveDiffSelector,
  type ObserveDiffNode,
  type ObserveDiffNodeChange,
  type ObserveDiffNodeSummary,
  type ObserveDiffRelayout,
  MAX_DIFF_SUMMARY_LABELS,
  MAX_DIFF_SUMMARY_LABEL_LENGTH,
  type ObserveDiff,
  type DiffObserveConfig,
  type FlatObserveNode,
  type DiffRepairNode,
} from "./diffTypes";
import {
  diffElementId,
  diffLabel,
  deriveDiffSelector,
  distinctSelectorCandidates,
  computeSelectorOccurrenceIndexes,
  selectorGroupKey,
} from "./diffSelectors";
import { diffAttributes, appendFieldChanges } from "./diffComparison";
import { truncateBodyText } from "../../../../utils/truncateBodyText";

/**
 * A node's *stable content* identity key (issue #3053): `resource-id / view-id /
 * content-desc / text`, NUL-joined. Deliberately excludes `bounds` and sibling
 * index (the fields a scroll/insert perturbs) so a node keeps this key when it
 * only moves. Returns `null` when the node carries no stable identity at all (all
 * four empty) — an empty key is not identity and must never be used to re-pair.
 *
 * For id-less/text-less Android nodes the `view-id` slot is the capture layer's
 * content-derived stable id (`assignStableViewIds`, issue #3228) — stable across
 * a scroll and text-suffixed when descendant labels distinguish structural
 * duplicates (otherwise ordinal-suffixed) — which is what
 * lets this key re-pair rows the other three fields cannot describe.
 */
function contentIdentityKey(attrs: Record<string, unknown>): string | null {
  const resourceId = String(attrs["resource-id"] ?? "");
  const viewId = String(attrs["view-id"] ?? "");
  const contentDesc = String(attrs["content-desc"] ?? "");
  const text = String(attrs["text"] ?? "");
  if (resourceId === "" && viewId === "" && contentDesc === "" && text === "") {
    return null;
  }
  // NUL-joined: `text`/`content-desc` can contain spaces, so a space separator
  // could let a value straddle a field boundary and collide; NUL cannot appear
  // in these attribute strings.
  return [resourceId, viewId, contentDesc, text].join("\0");
}

/** Attributes whose flip a client reads as "this control was toggled". */
const DIFF_STATE_ATTRS: readonly string[] = ["checked", "selected", "state-description"];

function hasOwnLabel(attributes: Record<string, unknown>): boolean {
  return String(attributes["text"] ?? "") !== "" || String(attributes["content-desc"] ?? "") !== "";
}

/** Ancestors searched for a label-less control's row title. */
const ROW_TITLE_MAX_ANCESTORS = 3;

/** Resource-id suffix of a row's title label (`android:id/title`, `<app>:id/title`). */
const ROW_TITLE_RESOURCE_ID_SUFFIX = ":id/title";

interface RowLabel {
  resourceId: string;
  label: string;
}

/** Labelled nodes in `node`'s subtree in document order, skipping the `exclude` subtree. */
function subtreeLabels(
  node: ViewHierarchyNode,
  exclude: ViewHierarchyNode,
  labels: RowLabel[],
): RowLabel[] {
  if (node === exclude) {
    return labels;
  }
  const attributes: Record<string, unknown> = node;
  const label = String(attributes["text"] ?? "") || String(attributes["content-desc"] ?? "");
  if (label !== "") {
    labels.push({ resourceId: String(attributes["resource-id"] ?? ""), label });
  }
  toNodeArray(node.node).forEach((child) => subtreeLabels(child, exclude, labels));
  return labels;
}

/**
 * The title of the row a label-less control sits in, read from the nearest
 * ancestor (within {@link ROW_TITLE_MAX_ANCESTORS}) whose subtree holds a label
 * outside the control itself: the label whose resource id ends in `:id/title`,
 * else the first label in document order (the title on Android preference rows
 * and iOS cells). Later labels such as a summary that follows the toggle ("On"
 * to "Off") are ignored (#19148). Empty when no such ancestor has a label.
 */
function rowTitle(node: DiffRepairNode): string {
  let ancestor = node.parent;
  for (let depth = 0; ancestor && node.source && depth < ROW_TITLE_MAX_ANCESTORS; depth++) {
    const labels = subtreeLabels(ancestor.source, node.source, []);
    if (labels.length > 0) {
      const title = labels.find((entry) => entry.resourceId.endsWith(ROW_TITLE_RESOURCE_ID_SUFFIX));
      return (title ?? labels[0]).label;
    }
    ancestor = ancestor.parent;
  }
  return "";
}

/**
 * A control that carries no label of its own (no text, no content-desc) is
 * identified only by a resource id that sibling rows share (`switchWidget`), so
 * a leftover pair keyed by it may be two different controls — the previous
 * screen's Airplane switch and the new screen's Wi-Fi switch. Reporting that
 * pair as one switch whose state flipped asserts a toggle that never happened
 * (#11638); leave it as removed + added instead.
 *
 * A pair that has not moved and sits in a row with the same title is the
 * exception (#19122): a list relayout that resizes an ancestor re-keys every row
 * under it, and the one control with that id left in exactly the same place in
 * the same row is the same control, so its flip is real. Two sub-screens can
 * each place one switch at the same bounds, so the title must match too
 * (#19145). The caller already requires the id to be unique on both sides.
 */
function isUnlabelledStateFlip(
  removedNode: DiffRepairNode,
  addedNode: DiffRepairNode,
  attrChanges: Record<string, unknown>,
): boolean {
  if (hasOwnLabel(addedNode.attributes) || !DIFF_STATE_ATTRS.some((attr) => attr in attrChanges)) {
    return false;
  }
  const samePlace = !("bounds" in attrChanges) && boundsKey(addedNode.attributes.bounds) !== "";
  return !samePlace || rowTitle(removedNode) !== rowTitle(addedNode);
}

/** Index leftover diff nodes by their content-identity key, dropping keyless nodes. */
function indexByContentKey(nodes: ObserveDiffNode[]): Map<string, number[]> {
  const byKey = new Map<string, number[]>();
  nodes.forEach((node, index) => {
    const key = contentIdentityKey(node.attributes);
    if (key === null) {
      return;
    }
    const bucket = byKey.get(key);
    if (bucket) {
      bucket.push(index);
    } else {
      byKey.set(key, [index]);
    }
  });
  return byKey;
}

/**
 * Re-pair leftover remove+add nodes that share a stable content key (issue #3053).
 * A leftover *removed* and *added* node are collapsed into one `changed` entry when
 * their content key is unique among the leftovers on BOTH sides — exactly one
 * candidate each side, so distinct content can never false-merge. This turns a
 * scroll/insert (position shifted, identity intact) into a small bounds delta
 * instead of remove+add churn. Purely additive: only nodes positional matching
 * already left unpaired are considered. `changed` is appended in place; the pruned
 * `added`/`removed` are returned. A re-paired pair with identical attributes emits
 * no `changed` entry (a pure sibling-index move with no visible change).
 */
function repairByContentIdentity(
  added: DiffRepairNode[],
  removed: DiffRepairNode[],
  changed: ObserveDiffNodeChange[],
  selectorForNode: (node: DiffRepairNode) => ObserveDiffSelector | undefined,
): { added: DiffRepairNode[]; removed: DiffRepairNode[] } {
  const addedByKey = indexByContentKey(added);
  const removedByKey = indexByContentKey(removed);
  const consumedAdded = new Set<number>();
  const consumedRemoved = new Set<number>();

  for (const [key, addedIndices] of addedByKey) {
    const removedIndices = removedByKey.get(key);
    // Require a unique candidate on both sides; ambiguous (duplicate) content
    // keys stay as positional remove+add so interchangeable cells never mis-pair.
    if (!removedIndices || addedIndices.length !== 1 || removedIndices.length !== 1) {
      continue;
    }
    const addedNode = added[addedIndices[0]];
    const removedNode = removed[removedIndices[0]];
    const attrChanges = diffAttributes(removedNode.attributes, addedNode.attributes);
    if (isUnlabelledStateFlip(removedNode, addedNode, attrChanges)) {
      continue;
    }
    consumedAdded.add(addedIndices[0]);
    consumedRemoved.add(removedIndices[0]);
    if (Object.keys(attrChanges).length > 0) {
      // `key` is the post-move (added-side) key; `fromKey` carries the pre-move
      // (removed-side) key so a consumer can locate the node in the baseline
      // (#3088 limitation 2, #3107). Emitted only on re-paired entries.
      recordChange(
        changed,
        {
          key: addedNode.key,
          fromKey: removedNode.key,
          selector: selectorForNode(addedNode),
          changes: attrChanges,
        },
        addedNode.attributes,
      );
    }
  }

  if (consumedAdded.size === 0 && consumedRemoved.size === 0) {
    return { added, removed };
  }
  return {
    added: added.filter((_, index) => !consumedAdded.has(index)),
    removed: removed.filter((_, index) => !consumedRemoved.has(index)),
  };
}

function stringAttr(attrs: Record<string, unknown>, key: string): string {
  const value = attrs[key];
  return typeof value === "string" ? value : "";
}

function iosStableId(attrs: Record<string, unknown>): string {
  const resourceId = stringAttr(attrs, "resource-id");
  if (resourceId !== "") {
    return resourceId;
  }
  const accessibilityIdentifier = stringAttr(attrs, "accessibilityIdentifier");
  if (accessibilityIdentifier !== "") {
    return accessibilityIdentifier;
  }
  const viewId = stringAttr(attrs, "view-id");
  if (viewId !== "" && !GENERATED_VIEW_ID_PATTERN.test(viewId)) {
    return viewId;
  }
  return "";
}

function quantizedBoundsKey(bounds: unknown): string {
  const parts = boundsKey(bounds)
    .split(",")
    .map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part))) {
    return "";
  }
  return parts.map((part) => Math.round(part / 8)).join(",");
}

function isIosEditableClass(className: string): boolean {
  return (
    className === "XCUIElementTypeTextField" ||
    className === "XCUIElementTypeSecureTextField" ||
    className === "XCUIElementTypeTextView" ||
    className === "XCUIElementTypeSearchField" ||
    className === "UITextField" ||
    className === "UISecureTextField" ||
    className === "UITextView" ||
    className === "UISearchBar"
  );
}

function isIosListCellClass(className: string): boolean {
  return (
    className === "XCUIElementTypeCell" ||
    className === "UITableViewCell" ||
    className === "UICollectionViewCell" ||
    className === "XCUIElementTypeTable" ||
    className === "XCUIElementTypeCollectionView" ||
    className === "UITableView" ||
    className === "UICollectionView"
  );
}

function hasIosListCellAncestor(node: DiffRepairNode): boolean {
  return node.ancestorClasses.some((className) => isIosListCellClass(className));
}

/**
 * Conservative iOS identity for in-place editable controls (#3318). UIKit /
 * SwiftUI wrappers commonly churn text/value/focus while preserving an
 * accessibility identifier and screen region; pairing those as `changed` makes
 * text entry readable. Reused table/collection cell identifiers deliberately
 * opt out because a lone reused id can describe a different logical row.
 */
function iosStableIdentityKey(node: DiffRepairNode): string | null {
  const className =
    stringAttr(node.attributes, "className") || stringAttr(node.attributes, "class");
  if (hasIosListCellAncestor(node)) {
    return null;
  }
  if (isIosListCellClass(className) || !isIosEditableClass(className)) {
    return null;
  }
  const stableId = iosStableId(node.attributes);
  if (stableId === "") {
    return null;
  }
  const boundsRegion = quantizedBoundsKey(node.attributes.bounds);
  if (boundsRegion === "") {
    return null;
  }
  return [stableId, className, boundsRegion].join("\0");
}

function indexByIosStableKey(nodes: DiffRepairNode[]): Map<string, number[]> {
  const byKey = new Map<string, number[]>();
  nodes.forEach((node, index) => {
    const key = iosStableIdentityKey(node);
    if (key === null) {
      return;
    }
    const bucket = byKey.get(key);
    if (bucket) {
      bucket.push(index);
    } else {
      byKey.set(key, [index]);
    }
  });
  return byKey;
}

function repairByIosStableIdentity(
  added: DiffRepairNode[],
  removed: DiffRepairNode[],
  changed: ObserveDiffNodeChange[],
  selectorForNode: (node: DiffRepairNode) => ObserveDiffSelector | undefined,
): { added: DiffRepairNode[]; removed: DiffRepairNode[] } {
  const addedByKey = indexByIosStableKey(added);
  const removedByKey = indexByIosStableKey(removed);
  const consumedAdded = new Set<number>();
  const consumedRemoved = new Set<number>();

  for (const [key, addedIndices] of addedByKey) {
    const removedIndices = removedByKey.get(key);
    if (!removedIndices || addedIndices.length !== 1 || removedIndices.length !== 1) {
      continue;
    }
    const addedNode = added[addedIndices[0]];
    const removedNode = removed[removedIndices[0]];
    consumedAdded.add(addedIndices[0]);
    consumedRemoved.add(removedIndices[0]);
    const attrChanges = diffAttributes(removedNode.attributes, addedNode.attributes);
    if (Object.keys(attrChanges).length > 0) {
      recordChange(
        changed,
        {
          key: addedNode.key,
          fromKey: removedNode.key,
          selector: selectorForNode(addedNode),
          changes: attrChanges,
        },
        addedNode.attributes,
      );
    }
  }

  if (consumedAdded.size === 0 && consumedRemoved.size === 0) {
    return { added, removed };
  }
  return {
    added: added.filter((_, index) => !consumedAdded.has(index)),
    removed: removed.filter((_, index) => !consumedRemoved.has(index)),
  };
}

/**
 * `added`/`removed` entries deliberately do NOT carry a `selector` field: they
 * already carry the node's FULL `attributes` (including `resource-id` /
 * `view-id` / `text` / `content-desc`), so the real selector is already there —
 * a synthesized `selector` would be pure duplication of bytes already on the
 * wire (it would materially erode the diff-format's whole reason to exist: see
 * the ~60%-of-full byte budget asserted in
 * `test/features/observe/output/stableIdentityScrollDiff.test.ts`). Only
 * `changed` entries lack full attributes (they carry only the delta), which is
 * where {@link deriveDiffSelector} actually earns its bytes — see its use in
 * {@link diffObserveResult}.
 */
function toObserveDiffNode(
  node: DiffRepairNode,
  projectAddedRemoved: boolean,
): ObserveDiffNode | undefined {
  if (!projectAddedRemoved) {
    return { key: node.key, attributes: node.attributes };
  }
  const skeleton = projectSkeletonElement(node.attributes as Element);
  if (!skeleton || skeleton.affordances.length === 0) {
    return undefined;
  }
  return { key: node.key, attributes: { ...skeleton } };
}

/**
 * Whether two observations describe the same screen. Cross-screen diffs are
 * meaningless (issue #2761), so the finalize hook falls back to a full emit when
 * this is false. When both sides carry non-low-confidence `screenIdentity`,
 * require identity equality. A low-confidence identity is deliberately
 * conservative and forces a full emit. Missing identities preserve the
 * historical app/activity/package fallback.
 */
export function isSameObservationScreen(baseline: ObserveResult, next: ObserveResult): boolean {
  const baselineIdentity = baseline.screenIdentity;
  const nextIdentity = next.screenIdentity;

  if (baselineIdentity?.confidence === "low" || nextIdentity?.confidence === "low") {
    return false;
  }

  if (baselineIdentity && nextIdentity) {
    return (
      baselineIdentity.platform === nextIdentity.platform &&
      baselineIdentity.source === nextIdentity.source &&
      baselineIdentity.key === nextIdentity.key
    );
  }
  return hasSameLegacyObservationScreen(baseline, next);
}

function hasSameLegacyObservationScreen(baseline: ObserveResult, next: ObserveResult): boolean {
  const windowFields = ["appId", "activityName"] as const;
  const sameWindow = windowFields.every(
    (field) => (baseline.activeWindow?.[field] ?? "") === (next.activeWindow?.[field] ?? ""),
  );
  if (!sameWindow) {
    return false;
  }
  return (baseline.viewHierarchy?.packageName ?? "") === (next.viewHierarchy?.packageName ?? "");
}

/**
 * Diff `next` against `baseline` into a compact {added, removed, changed, fields}
 * shape. Pure — neither input is mutated. Node identity is the positional
 * `pathKey` (ancestor chain + local `nodeKey`), so a node keeps its identity
 * across state-only changes but a same-key cell in a different subtree never
 * collides. Any residual same-path duplicates (truly identical siblings) are
 * paired positionally in encounter order — a best-effort heuristic, since with
 * no stable ids interchangeable rows cannot be told apart. The emitted `key` is
 * the node's readable local key. Callers gate on `isSameObservationScreen` first.
 */
export function diffObserveResult(
  baseline: ObserveResult,
  next: ObserveResult,
  cfg?: DiffObserveConfig,
): ObserveDiff {
  const nextFlatNodes = flattenForDiff(next, cfg?.collapseKeyboard, cfg?.skipStatusBar);
  const baseByKey = groupByKey(flattenForDiff(baseline, cfg?.collapseKeyboard, cfg?.skipStatusBar));
  const nextByKey = groupByKey(nextFlatNodes);
  let projected: readonly SearchableEntry[] | undefined;
  let candidates: readonly SearchableEntry[] | undefined;
  let replayByPathKey: ReturnType<typeof computeSelectorOccurrenceIndexes> | undefined;
  const selectorForNode = (node: Pick<FlatObserveNode, "attributes" | "pathKey">) => {
    const selector = deriveDiffSelector(node.attributes);
    if (!selector || !next.viewHierarchy) {
      return selector;
    }
    projected ??= new SearchableHierarchy().project(next.viewHierarchy);
    candidates ??= distinctSelectorCandidates(projected);
    // A unique selector cannot need an index or ambiguity metadata. Check the
    // captured matches first so it never requests the full skeleton projection.
    const sources = new Set<ViewHierarchyNode>();
    for (const candidate of candidates) {
      const matches =
        selector.elementId !== undefined
          ? diffElementId(candidate.properties) === selector.elementId
          : selectorGroupKey(undefined, diffLabel(candidate.properties)) ===
            selectorGroupKey(undefined, selector.label);
      if (matches) {
        sources.add(candidate.source);
      }
    }
    if (sources.size < 2) {
      return selector;
    }
    replayByPathKey ??= computeSelectorOccurrenceIndexes(nextFlatNodes, next, projected);
    return deriveDiffSelector(node.attributes, replayByPathKey.get(node.pathKey));
  };

  const added: DiffRepairNode[] = [];
  const removed: DiffRepairNode[] = [];
  const changed: ObserveDiffNodeChange[] = [];

  collectPositionalNodeDiffs({
    baseByKey,
    nextByKey,
    selectorForNode,
    added,
    removed,
    changed,
  });

  // Content-hash node identity (issue #3053, default on): re-pair leftover
  // remove+add nodes that share a unique stable content key into a `changed`
  // delta, collapsing scroll/insert churn. Positional matching above already
  // disambiguated cross-subtree collisions, so this only touches true leftovers.
  let finalAdded = added;
  let finalRemoved = removed;
  if (cfg?.contentIdentity !== false) {
    const repaired = repairByContentIdentity(added, removed, changed, selectorForNode);
    finalAdded = repaired.added;
    finalRemoved = repaired.removed;
    if (isIosObservation(baseline) && isIosObservation(next)) {
      const iosRepaired = repairByIosStableIdentity(
        finalAdded,
        finalRemoved,
        changed,
        selectorForNode,
      );
      finalAdded = iosRepaired.added;
      finalRemoved = iosRepaired.removed;
    }
  }

  const diff: ObserveDiff = {
    isDiff: true,
    // Placeholder — `elements` is already dropped from `next` by the time it
    // reaches this function (issue #6221 item 4.1), so the caller
    // (`finalizeToolResponse`) overwrites this with the actionable-only
    // skeleton it independently re-projects from the pre-drop payload.
    skeleton: [],
    added: finalAdded
      .map((node) => toObserveDiffNode(node, cfg?.projectAddedRemoved === true))
      .filter((node): node is ObserveDiffNode => node !== undefined),
    removed: finalRemoved
      .map((node) => toObserveDiffNode(node, cfg?.projectAddedRemoved === true))
      .filter((node): node is ObserveDiffNode => node !== undefined),
    changed,
  };
  if (cfg?.projectAddedRemoved === true) {
    const projected = summarizeRelayout(changed);
    diff.changed = projected.changed;
    if (projected.relayout) {
      diff.relayout = projected.relayout;
    }
  }
  appendDisplayChange(diff, baseline, next);

  appendFieldChanges(diff, baseline, next, cfg);

  // A diff can retain imported text from the previous screen in removed/from fields.
  preserveImportedPrototypeContent(diff, baseline, next);

  return diff;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** Reads the label a delivered skeleton row gives a diff node; see {@link skeletonLabelLookup}. */
export type SkeletonLabelLookup = (attributes: Record<string, unknown>) => string | undefined;

/**
 * A diff node's readable name: its own `label ?? elementId` (or the raw-attribute
 * equivalent), with the skeleton row's label in front of the id. A node the
 * skeleton labels from its descendants (a clickable row around a `TextView`)
 * has no label of its own, so without it the summary showed an opaque `s2-` id (#19467).
 */
function diffNodeSummaryLabel(
  attributes: Record<string, unknown>,
  skeletonLabel?: SkeletonLabelLookup,
): string | undefined {
  return (
    nonEmptyString(attributes.label) ??
    diffLabel(attributes) ??
    skeletonLabel?.(attributes) ??
    nonEmptyString(attributes.elementId) ??
    diffElementId(attributes)
  );
}

/** `[left, top, right, bottom]` from either bounds shape, or undefined. */
function boundsBox(bounds: unknown): number[] | undefined {
  const parts = boundsKey(bounds).split(",").map(Number);
  return parts.length === 4 && parts.every(Number.isFinite) ? parts : undefined;
}

function boxContains(outer: readonly number[], inner: readonly number[]): boolean {
  return (
    outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3]
  );
}

/**
 * The label of the skeleton row a diff node stands for: the row with the same
 * elementId and bounds, else the rows with that elementId whose bounds contain
 * the node's (a checkbox merged into its row), else every row with that
 * elementId. Rows that disagree on the label, or include an unlabelled row, leave
 * the node to fall back to its id.
 */
export function skeletonLabelLookup(rows: readonly SkeletonElement[]): SkeletonLabelLookup {
  const byId = new Map<string, SkeletonElement[]>();
  for (const row of rows) {
    if (row.elementId !== undefined) {
      byId.set(row.elementId, [...(byId.get(row.elementId) ?? []), row]);
    }
  }
  const only = (candidates: readonly SkeletonElement[]): string | undefined => {
    // An unlabelled candidate could be the node itself, so it names nothing.
    const labels = new Set(candidates.map((row) => row.label));
    return labels.size === 1 ? [...labels][0] || undefined : undefined;
  };
  return (attributes) => {
    const elementId = nonEmptyString(attributes.elementId) ?? diffElementId(attributes);
    const candidates = elementId === undefined ? undefined : byId.get(elementId);
    if (!candidates) {
      return undefined;
    }
    const key = boundsKey(attributes.bounds);
    const placed = candidates.filter((row) => boundsKey(row.bounds) === key);
    if (placed.length > 0) {
      return only(placed);
    }
    const box = boundsBox(attributes.bounds);
    const containing = box ? candidates.filter((row) => boxContains(row.bounds, box)) : [];
    return only(containing.length > 0 ? containing : candidates);
  };
}

/** `label` cut to {@link MAX_DIFF_SUMMARY_LABEL_LENGTH}, ending in an ellipsis when cut. */
function capSummaryLabel(label: string): string {
  if (label.length <= MAX_DIFF_SUMMARY_LABEL_LENGTH) {
    return label;
  }
  return `${truncateBodyText(label, MAX_DIFF_SUMMARY_LABEL_LENGTH - 1) ?? ""}…`;
}

/**
 * What an `added` or `removed` list held, for the wire diff that drops the list
 * itself (#11637 item 2, #19122): its count and up to
 * {@link MAX_DIFF_SUMMARY_LABELS} distinct labels, each capped to
 * {@link MAX_DIFF_SUMMARY_LABEL_LENGTH}. `undefined` for an empty list.
 */
export function summarizeDiffNodes(
  nodes: readonly ObserveDiffNode[],
  skeletonLabel?: SkeletonLabelLookup,
): ObserveDiffNodeSummary | undefined {
  if (nodes.length === 0) {
    return undefined;
  }
  const labels = [
    ...new Set(
      nodes
        .map((node) => diffNodeSummaryLabel(node.attributes, skeletonLabel))
        .filter((label): label is string => label !== undefined)
        .map(capSummaryLabel),
    ),
  ].slice(0, MAX_DIFF_SUMMARY_LABELS);
  return { count: nodes.length, ...(labels.length > 0 ? { labels } : {}) };
}

function preserveImportedPrototypeContent(
  diff: ObserveDiff,
  baseline: ObserveResult,
  next: ObserveResult,
): void {
  const imported = next.importedPrototypeContent ?? baseline.importedPrototypeContent;
  if (imported) {
    diff.importedPrototypeContent = { ...imported };
  }
}

/**
 * Next-side attributes of each emitted `changed` entry, so the skeleton
 * projection can tell an actionable change from a container relayout without
 * widening the wire shape (`changed` entries carry only the delta).
 */
const changeTargets = new WeakMap<ObserveDiffNodeChange, Record<string, unknown>>();

function recordChange(
  changed: ObserveDiffNodeChange[],
  entry: ObserveDiffNodeChange,
  nextAttributes: Record<string, unknown>,
): void {
  changeTargets.set(entry, nextAttributes);
  changed.push(entry);
}

/**
 * Attributes a reflow changes without changing what the node is: its bounds and
 * its place in a collection. A keyboard opening or a list row inserted above
 * moves every row and renumbers it (#19467).
 */
const REFLOW_ATTRIBUTES: ReadonlySet<string> = new Set([
  "bounds",
  "collection-row-index",
  "collection-column-index",
  "collection-item-info",
]);

function isReflowOnlyChange(entry: ObserveDiffNodeChange): boolean {
  const changedKeys = Object.keys(entry.changes);
  return changedKeys.length > 0 && changedKeys.every((key) => REFLOW_ATTRIBUTES.has(key));
}

/**
 * Whether a reflow-only change is of a node with no affordance: a relayout the
 * client cannot act on (#11637), the same node class `toObserveDiffNode`
 * already drops from added/removed.
 */
function isNonActionableNode(entry: ObserveDiffNodeChange): boolean {
  const attributes = changeTargets.get(entry);
  if (!attributes) {
    return false;
  }
  const skeleton = projectSkeletonElement(attributes as Element);
  return !skeleton || skeleton.affordances.length === 0;
}

/** Left and top edge of a bounds value in either array or object form. */
function boundsOrigin(bounds: unknown): { left: number; top: number } | undefined {
  const [left, top] = boundsKey(bounds).split(",").map(Number);
  return Number.isFinite(left) && Number.isFinite(top) ? { left, top } : undefined;
}

/** The single offset every move shares, or `undefined` when they differ or any is unknown. */
function sharedOffset(moves: ObserveDiffNodeChange[], axis: "left" | "top"): number | undefined {
  const offsets = new Set(
    moves.map((entry) => {
      const from = boundsOrigin(entry.changes.bounds?.from);
      const to = boundsOrigin(entry.changes.bounds?.to);
      return from && to ? to[axis] - from[axis] : Number.NaN;
    }),
  );
  const [offset] = offsets;
  return offsets.size === 1 && Number.isFinite(offset) && offset !== 0 ? offset : undefined;
}

/**
 * The skeleton-projected `changed` list. A reflow-only change (a move, a resize,
 * a new collection row/column index, or any of them together) is a relayout,
 * not a change the client acts on: the skeleton shipped beside the diff already
 * carries the new bounds. Moves of non-actionable nodes are dropped (#11637);
 * moves of actionable ones are counted in one `relayout` line, with the shared
 * offset when every move has the same one (#18348, #19467).
 */
function summarizeRelayout(changed: ObserveDiffNodeChange[]): {
  changed: ObserveDiffNodeChange[];
  relayout?: ObserveDiffRelayout;
} {
  const kept = changed.filter((entry) => !isReflowOnlyChange(entry));
  const moves = changed.filter((entry) => isReflowOnlyChange(entry) && !isNonActionableNode(entry));
  if (moves.length === 0) {
    return { changed: kept };
  }
  const dx = sharedOffset(moves, "left");
  const dy = sharedOffset(moves, "top");
  return {
    changed: kept,
    relayout: {
      count: moves.length,
      ...(dx === undefined ? {} : { dx }),
      ...(dy === undefined ? {} : { dy }),
    },
  };
}

function collectPositionalNodeDiffs({
  baseByKey,
  nextByKey,
  selectorForNode,
  added,
  removed,
  changed,
}: {
  baseByKey: Map<string, FlatObserveNode[]>;
  nextByKey: Map<string, FlatObserveNode[]>;
  selectorForNode: (node: FlatObserveNode) => ObserveDiffSelector | undefined;
  added: DiffRepairNode[];
  removed: DiffRepairNode[];
  changed: ObserveDiffNodeChange[];
}): void {
  for (const pathKey of new Set([...baseByKey.keys(), ...nextByKey.keys()])) {
    const baseNodes = baseByKey.get(pathKey) ?? [];
    const nextNodes = nextByKey.get(pathKey) ?? [];
    const paired = Math.min(baseNodes.length, nextNodes.length);
    for (let i = 0; i < paired; i++) {
      const attrChanges = diffAttributes(baseNodes[i].attributes, nextNodes[i].attributes);
      if (Object.keys(attrChanges).length > 0) {
        recordChange(
          changed,
          {
            key: nextNodes[i].key,
            selector: selectorForNode(nextNodes[i]),
            changes: attrChanges,
          },
          nextNodes[i].attributes,
        );
      }
    }
    for (let i = paired; i < nextNodes.length; i++) {
      added.push({
        pathKey: nextNodes[i].pathKey,
        key: nextNodes[i].key,
        attributes: nextNodes[i].attributes,
        ancestorClasses: nextNodes[i].ancestorClasses,
        source: nextNodes[i].source,
        ...(nextNodes[i].parent ? { parent: nextNodes[i].parent } : {}),
      });
    }
    for (let i = paired; i < baseNodes.length; i++) {
      removed.push({
        pathKey: baseNodes[i].pathKey,
        key: baseNodes[i].key,
        attributes: baseNodes[i].attributes,
        ancestorClasses: baseNodes[i].ancestorClasses,
        source: baseNodes[i].source,
        ...(baseNodes[i].parent ? { parent: baseNodes[i].parent } : {}),
      });
    }
  }
}

function appendDisplayChange(
  diff: ObserveDiff,
  baseline: ObserveResult,
  next: ObserveResult,
): void {
  if (
    baseline.display &&
    next.display &&
    !(baseline.display.key === "0" && baseline.display.role === "unknown") &&
    !(next.display.key === "0" && next.display.role === "unknown") &&
    (baseline.display.key !== next.display.key ||
      baseline.display.role !== next.display.role ||
      baseline.display.posture !== next.display.posture)
  ) {
    const { key: fromKey, role: fromRole, posture: fromPosture } = baseline.display;
    const { key: toKey, role: toRole, posture: toPosture } = next.display;
    diff.displayChanged = {
      from: { key: fromKey, role: fromRole, posture: fromPosture },
      to: { key: toKey, role: toRole, posture: toPosture },
    };
  }
}
