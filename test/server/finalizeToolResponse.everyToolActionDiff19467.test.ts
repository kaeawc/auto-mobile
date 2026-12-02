import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import generatedDefinitions from "../../schemas/tool-definitions.json";
import { finalizeToolResponse } from "../../src/server/finalizeToolResponse";
import { registerAllTools } from "../../src/server/registerAllTools";
import { ToolRegistry } from "../../src/server/toolRegistry";
import { createStructuredToolResponse, getStructuredPayload } from "../../src/utils/toolUtils";
import { serverConfig } from "../../src/utils/ServerConfig";
import { DefaultObserveElementCollector } from "../../src/features/observe/ObserveElementCollector";
import type { ObserveResult } from "../../src/models/ObserveResult";
import type { LayoutWarning } from "../../src/models/ObservationInsets";
import { isolateToolRegistry } from "../helpers/withTemporaryTool";

// `layoutWarnings` came back on action diffs four times (#7217, #11637, #17464,
// #19467), each time through a tool the earlier fix did not cover: the omission
// keyed on the skeleton trait, and `setUIState` returned an observation without
// it. This runs every tool in the generated contract through the action
// finalizer with its registered traits, so a tool added later is covered too.

isolateToolRegistry();

const capture: ObserveResult = JSON.parse(
  readFileSync(
    new URL(
      "../fixtures/android-settings/open-by-default-radio-rows.observe.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

const keyboardKey: LayoutWarning = {
  type: "interaction-in-system-gesture-region",
  severity: "info",
  element: { contentDesc: "q", bounds: { left: 0, top: 1900, right: 98, bottom: 2050 } },
  categories: ["interaction"],
  insetTypes: ["systemGestures"],
  sides: ["left"],
  overflowPx: { left: 20 },
  insetPx: { left: 78 },
  overlapPercent: 20,
  confidence: "medium",
};

function observation(mutate?: (copy: ObserveResult) => void): ObserveResult {
  const copy: ObserveResult = structuredClone(capture);
  mutate?.(copy);
  return {
    ...copy,
    elements: new DefaultObserveElementCollector().collect(copy.viewHierarchy!, "android"),
  };
}

/** A checkbox toggled while the warnings changed: a real diff with a warning delta beside it. */
function toggledWithNewWarning(copy: ObserveResult): void {
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
    } else if (node && typeof node === "object") {
      const record = node as Record<string, unknown>;
      if (record["resource-id"] === "android:id/checkbox" && record.checked === "true") {
        record.checked = "false";
      }
      Object.values(record).forEach(visit);
    }
  };
  visit(copy.viewHierarchy);
  copy.layoutWarnings = {
    scope: "full",
    warnings: [...copy.layoutWarnings!.warnings, keyboardKey],
  };
}

// Built once and cloned per call: collecting elements is the costly part.
const baselineObservation = observation();
const nextObservation = observation(toggledWithNewWarning);

function makeStore(seed?: ObserveResult) {
  const map = new Map<string, ObserveResult>(seed ? [["s1", seed]] : []);
  return {
    get: (u: string) => map.get(u),
    set: (u: string, o: ObserveResult) => void map.set(u, o),
  };
}

/** The baseline an `observe` call leaves, finalized once and shared: actions only replace it. */
let observedBaseline: ObserveResult;

function actionObservation(name: string, args?: Record<string, unknown>) {
  const store = makeStore(observedBaseline);
  const traits = ToolRegistry.getTool(name);
  return getStructuredPayload<Record<string, any>>(
    finalizeToolResponse(
      createStructuredToolResponse({ success: true, observation: nextObservation }),
      {
        name,
        args,
        defaultsToSkeletonObservation: traits?.defaultsToSkeletonObservation,
        sessionUuid: "s1",
        baselineStore: store,
      },
    ),
  )!.observation;
}

const toolNames = (generatedDefinitions as readonly { name: string }[])
  .map(({ name }) => name)
  .filter((name) => name !== "observe");

describe("#19467 no action diff carries layoutWarnings", () => {
  let diffEnabled: boolean;
  beforeAll(() => {
    registerAllTools({ daemonMode: true, includeDoctor: true });
    diffEnabled = serverConfig.isActionsDiffObserveEnabled();
    serverConfig.setActionsDiffObserveEnabled(true);
    const store = makeStore();
    finalizeToolResponse(createStructuredToolResponse(baselineObservation), {
      name: "observe",
      sessionUuid: "s1",
      baselineStore: store,
    });
    observedBaseline = store.get("s1")!;
  });
  afterAll(() => serverConfig.setActionsDiffObserveEnabled(diffEnabled));

  test("the contract lists the tools this guard must cover", () => {
    expect(toolNames).toContain("setUIState");
    expect(toolNames).toContain("tapOn");
  });

  test.each(toolNames)("%s", (name) => {
    const diff = actionObservation(name);

    expect(diff.isDiff).toBe(true);
    expect(Object.keys(diff.fields ?? {})).not.toContain("layoutWarnings");
    expect("layoutWarnings" in diff).toBe(false);
  });

  test("a tool with no traits at all still leaves them out", () => {
    const diff = actionObservation("aToolRegisteredAfterThisTest");

    expect(diff.isDiff).toBe(true);
    expect(diff.fields?.layoutWarnings).toBeUndefined();
  });

  test('an explicit project:"full" still asks for them', () => {
    const diff = actionObservation("tapOn", { project: "full" });

    const { from, to } = diff.fields.layoutWarnings;
    expect(to.warnings.length).toBe(from.warnings.length + 1);
  });
});

/** Drop the clickable row whose child text is `title`, as a list that lost the row would. */
function withoutRow(title: string) {
  return (copy: ObserveResult): void => {
    const hasTitle = (node: unknown): boolean =>
      Array.isArray(node)
        ? node.some(hasTitle)
        : !!node &&
          typeof node === "object" &&
          ((node as Record<string, unknown>).text === title ||
            hasTitle((node as Record<string, unknown>).node));
    const prune = (node: unknown): void => {
      if (!node || typeof node !== "object") {
        return;
      }
      const record = node as Record<string, unknown>;
      const children = Array.isArray(record.node) ? record.node : record.node ? [record.node] : [];
      const kept = children.filter(
        (child) =>
          !(
            (child as Record<string, unknown>).clickable === "true" &&
            hasTitle((child as Record<string, unknown>).node)
          ),
      );
      if (kept.length !== children.length) {
        record.node = kept;
      }
      kept.forEach(prune);
    };
    prune(copy.viewHierarchy!.hierarchy);
  };
}

describe("#19467 diff summaries name rows by their skeleton label", () => {
  let diffEnabled: boolean;
  beforeAll(() => {
    diffEnabled = serverConfig.isActionsDiffObserveEnabled();
    serverConfig.setActionsDiffObserveEnabled(true);
  });
  afterAll(() => serverConfig.setActionsDiffObserveEnabled(diffEnabled));

  function act(before: ObserveResult, after: ObserveResult) {
    const store = makeStore();
    finalizeToolResponse(createStructuredToolResponse(before), {
      name: "observe",
      sessionUuid: "s1",
      baselineStore: store,
    });
    return getStructuredPayload<Record<string, any>>(
      finalizeToolResponse(createStructuredToolResponse({ success: true, observation: after }), {
        name: "tapOn",
        defaultsToSkeletonObservation: true,
        sessionUuid: "s1",
        baselineStore: store,
      }),
    )!.observation;
  }

  test("a removed row reads as the label the baseline's skeleton gave it", () => {
    const diff = act(baselineObservation, observation(withoutRow("In your browser")));

    expect(diff.isDiff).toBe(true);
    expect(diff.removedSummary.labels).toContain("In your browser");
    expect(diff.removedSummary.labels.some((label: string) => label.startsWith("s2-"))).toBe(false);
  });

  test("an added row reads as the label this diff's skeleton gives it", () => {
    const diff = act(observation(withoutRow("In your browser")), baselineObservation);

    expect(diff.isDiff).toBe(true);
    expect(diff.addedSummary.labels).toContain("In your browser");
    expect(diff.addedSummary.labels.some((label: string) => label.startsWith("s2-"))).toBe(false);
  });
});
