import { isDeepStrictEqual } from "node:util";
import { serverConfig } from "../../utils/ServerConfig";
import { observationOfPayload, stringifyToolResponse } from "../../utils/toolUtils";
import type { readToolEnvelopePayload } from "../../daemon/toolEnvelopePayload";
import { isRecord } from "../pipeline/isRecord";
import type { FinalizeToolResponseContext } from "./contracts";
import { isReducedBackStack, reduceBackStackToCurrentTask } from "./actionBackStack";

/** Skipped for a response the client will never receive (#10081). */
export function commitDeliveredActionMetadata(
  ctx: FinalizeToolResponseContext,
  originalPayload: Record<string, unknown>,
  servedPayload: Record<string, unknown>,
): void {
  if (ctx.delivered !== false && canRecordActionMetadata(ctx)) {
    recordInlineActionMetadata(
      servedPayload,
      ctx,
      actionMetadataDeviceId(originalPayload, ctx.name),
    );
  }
}

/** Unchanged blocks are omitted (the lock variants form one block); join keys and screen identity stay inline. */
const ACTION_METADATA_FIELDS = [
  "insets",
  "systemInsets",
  "backStack",
  "gfxMetrics",
  "displayedTimeMetrics",
  "deviceLock",
  "deviceLockUnknown",
  "accessibilityState",
  "freshness",
  // Device facts a new screen does not change (#19468).
  "rotation",
  "wakefulness",
  "wakefulnessSource",
  "intentChooserDetected",
  "notificationPermissionDetected",
] as const;

/** Detections whose `true` is a per-call warning the client must act on. */
const DETECTION_FIELDS: ReadonlySet<string> = new Set([
  "intentChooserDetected",
  "notificationPermissionDetected",
]);

/** Frame-timing fields of `gfxMetrics`; all null means no frame was measured. */
const GFX_FRAME_FIELDS = [
  "percentile50thMs",
  "percentile90thMs",
  "percentile95thMs",
  "percentile99thMs",
  "missedVsyncCount",
  "slowUiThreadCount",
  "frameDeadlineMissedCount",
] as const;
const HIERARCHY_METADATA_FIELDS = ["insets", "systemInsets"] as const;

function canRecordActionMetadata(ctx: FinalizeToolResponseContext): boolean {
  return (
    (ctx.actionsCompactMetadata ?? serverConfig.isActionsCompactMetadataEnabled()) &&
    !ctx.internal &&
    !!ctx.sessionUuid &&
    !!ctx.baselineStore?.getActionMetadata &&
    !!ctx.baselineStore.setActionMetadata
  );
}

function canCompactActionMetadata(
  ctx: FinalizeToolResponseContext,
  payload: Record<string, unknown>,
  envelope: object,
): boolean {
  return (
    canRecordActionMetadata(ctx) &&
    ctx.name !== "observe" &&
    payload.success !== false &&
    payload.error === undefined &&
    (envelope as { isError?: boolean }).isError !== true
  );
}

function actionMetadataBlocks(
  payload: Record<string, unknown>,
  name: string,
): Record<string, unknown> {
  const observation = observationOfPayload(name, payload);
  if (!isRecord(observation)) {
    return {};
  }
  const blocks: Record<string, unknown> = {};
  for (const field of ACTION_METADATA_FIELDS) {
    if (observation[field] !== undefined) {
      blocks[field] = observation[field];
    }
  }
  if (isRecord(observation.viewHierarchy)) {
    for (const field of HIERARCHY_METADATA_FIELDS) {
      if (observation.viewHierarchy[field] !== undefined) {
        blocks[`viewHierarchy.${field}`] = observation.viewHierarchy[field];
      }
    }
  }
  return blocks;
}

function actionMetadataDeviceId(
  payload: Record<string, unknown>,
  name: string,
): string | undefined {
  const observation = observationOfPayload(name, payload);
  const deviceId = isRecord(observation) ? observation.deviceId : undefined;
  return typeof deviceId === "string" && deviceId.length > 0 ? deviceId : undefined;
}

/**
 * Per-capture stamps inside an otherwise static block. They change on every call
 * and nothing reads them, so they must not keep an unchanged block inline.
 * `freshness` is deliberately absent: its `ageMs` is documented for a consumer
 * working to a tighter budget, so any change there is a real change.
 */
const ACTION_METADATA_VOLATILE_FIELDS: Partial<
  Record<(typeof ACTION_METADATA_FIELDS)[number], readonly string[]>
> = { backStack: ["capturedAt"] };

/** Blocks whose per-call warning shape must stay visible even when unchanged. */
function isAlwaysSentActionBlock(field: string, block: unknown): boolean {
  if (field === "freshness") {
    return !isRecord(block) || block.isFresh !== true;
  }
  if (field === "gfxMetrics") {
    return isRecord(block) && block.isStable === false;
  }
  if (DETECTION_FIELDS.has(field)) {
    return block === true;
  }
  // The error-fallback shape (partial) is otherwise identical call to call once capturedAt is ignored.
  return field === "backStack" && isRecord(block) && block.partial === true;
}

/** Wire form of a block with its volatile keys removed, so in-memory `undefined` keys cannot differ from the recorded JSON round-trip. */
function comparableActionBlock(field: string, block: unknown): unknown {
  const wire: unknown = JSON.parse(stringifyToolResponse(block));
  const volatile =
    ACTION_METADATA_VOLATILE_FIELDS[field as keyof typeof ACTION_METADATA_VOLATILE_FIELDS];
  if (!isRecord(wire) || !volatile) {
    return wire;
  }
  return Object.fromEntries(Object.entries(wire).filter(([key]) => !volatile.includes(key)));
}

function isUnchangedActionBlock(field: string, block: unknown, previous: unknown): boolean {
  if (block === undefined || previous === undefined || isAlwaysSentActionBlock(field, block)) {
    return false;
  }
  return isDeepStrictEqual(
    comparableActionBlock(field, block),
    comparableActionBlock(field, previous),
  );
}

/**
 * `gfxMetrics` that measured no frame: every frame-timing field `null`. Its
 * `isStable: false` then says only that no frame stats came back, so it is not
 * worth a line on every action (#19468). An absent field is not `null`: the
 * debug-perf reduction removes the ones `performanceAudit` measured.
 */
function hasNoFrameData(gfxMetrics: unknown): boolean {
  return isRecord(gfxMetrics) && GFX_FRAME_FIELDS.every((field) => gfxMetrics[field] === null);
}

/** The whole `backStack` each compacted response reduced to its current task, for the record. */
const wholeBackStacks = new WeakMap<FinalizeToolResponseContext, unknown>();

/** Drop blocks that carry nothing whatever the record holds. */
function withoutEmptyBlocks(payload: Record<string, unknown>): Record<string, unknown> {
  const observation = payload.observation;
  if (!isRecord(observation) || !hasNoFrameData(observation.gfxMetrics)) {
    return payload;
  }
  const rest = { ...observation };
  delete rest.gfxMetrics;
  return { ...payload, observation: rest };
}

/** Top-level blocks equal to the record, so the response can leave them out. */
function unchangedActionFields(
  observation: Record<string, unknown>,
  previous: Record<string, unknown>,
): (typeof ACTION_METADATA_FIELDS)[number][] {
  return ACTION_METADATA_FIELDS.filter((field) => {
    const sibling =
      field === "deviceLock"
        ? "deviceLockUnknown"
        : field === "deviceLockUnknown"
          ? "deviceLock"
          : undefined;
    // A delivered lock variant replaces its sibling in the client's baseline.
    return (
      !(sibling && previous[sibling] !== undefined) &&
      isUnchangedActionBlock(field, observation[field], previous[field])
    );
  });
}

function compactActionMetadata(
  original: Record<string, unknown>,
  ctx: FinalizeToolResponseContext,
): Record<string, unknown> {
  const deviceId = actionMetadataDeviceId(original, ctx.name);
  if (!deviceId || !isRecord(original.observation)) {
    return original;
  }
  const payload = withoutEmptyBlocks(original);
  const previous = ctx.baselineStore!.getActionMetadata!(ctx.sessionUuid!, deviceId);
  if (!previous) {
    return payload;
  }
  const observation = payload.observation as Record<string, unknown>;
  const omittedFields = unchangedActionFields(observation, previous);
  const sourceHierarchy = isRecord(observation.viewHierarchy)
    ? observation.viewHierarchy
    : undefined;
  const omittedHierarchyFields = HIERARCHY_METADATA_FIELDS.filter(
    (field) =>
      sourceHierarchy?.[field] !== undefined &&
      isDeepStrictEqual(sourceHierarchy[field], previous[`viewHierarchy.${field}`]),
  );
  const reducedBackStack = omittedFields.includes("backStack")
    ? undefined
    : reduceBackStackToCurrentTask(observation.backStack, previous.backStack);
  if (
    omittedFields.length === 0 &&
    omittedHierarchyFields.length === 0 &&
    reducedBackStack === undefined
  ) {
    return payload;
  }

  if (reducedBackStack) {
    wholeBackStacks.set(ctx, observation.backStack);
  }
  const compactedObservation = withoutFields(observation, omittedFields);
  if (reducedBackStack) {
    compactedObservation.backStack = reducedBackStack;
  }
  if (omittedHierarchyFields.length > 0) {
    compactedObservation.viewHierarchy = withoutFields(sourceHierarchy!, omittedHierarchyFields);
  }
  return { ...payload, observation: compactedObservation };
}

function withoutFields(
  block: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  const rest = { ...block };
  for (const field of fields) {
    delete rest[field];
  }
  return rest;
}

/**
 * Metadata a delivered diff changed under `fields` (`{from, to}`), as the client
 * now holds it. Without this, a later full response whose value matched the
 * pre-diff record would be omitted while the client still held the diffed value.
 */
function diffedMetadataFields(
  payload: Record<string, unknown>,
  name: string,
): Record<string, unknown> {
  const observation = observationOfPayload(name, payload);
  if (!isRecord(observation) || observation.isDiff !== true || !isRecord(observation.fields)) {
    return {};
  }
  const fields = observation.fields;
  return Object.fromEntries(
    ACTION_METADATA_FIELDS.filter((field) => isRecord(fields[field])).map((field) => [
      field,
      (fields[field] as Record<string, unknown>).to,
    ]),
  );
}

/** Record only final inline blocks, including observe and errors; artifacts do not count. */
function recordInlineActionMetadata(
  payload: Record<string, unknown>,
  ctx: FinalizeToolResponseContext,
  deviceId: string | undefined,
): void {
  if (!deviceId) {
    return;
  }
  const diffed = diffedMetadataFields(payload, ctx.name);
  const blocks = { ...actionMetadataBlocks(payload, ctx.name), ...diffed };
  if (isReducedBackStack(blocks.backStack)) {
    // The client merges the current task into the tasks it holds; record them all.
    blocks.backStack = wholeBackStacks.get(ctx);
  }
  const previous = ctx.baselineStore!.getActionMetadata!(ctx.sessionUuid!, deviceId);
  if (Object.keys(blocks).length === 0 && previous) {
    return;
  }
  // An empty snapshot on a device switch invalidates the old device without
  // claiming delivery of any artifacted/stripped block.
  // Detach values from the response and use the text serializer's wire representation.
  const snapshot: Record<string, unknown> = JSON.parse(stringifyToolResponse(blocks));
  const merged = { ...previous, ...snapshot };
  // A diff that removed a field leaves the client without it.
  for (const [field, value] of Object.entries(diffed)) {
    if (value === undefined) {
      delete merged[field];
    }
  }
  if (snapshot.deviceLock !== undefined) {
    delete merged.deviceLockUnknown;
  } else if (snapshot.deviceLockUnknown !== undefined) {
    delete merged.deviceLock;
  }
  ctx.baselineStore!.setActionMetadata!(ctx.sessionUuid!, deviceId, merged);
}

export function compactRenderedPayload(
  ctx: FinalizeToolResponseContext,
  payload: Record<string, unknown>,
  envelope: NonNullable<ReturnType<typeof readToolEnvelopePayload>>["envelope"],
  sanitizedPayload: Record<string, unknown> | undefined,
) {
  if (canCompactActionMetadata(ctx, payload, envelope)) {
    const inlinePayload = sanitizedPayload ?? payload;
    const compacted = compactActionMetadata(inlinePayload, ctx);
    if (compacted !== inlinePayload) {
      sanitizedPayload = compacted;
    }
  }
  return sanitizedPayload;
}
