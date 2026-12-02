import { beforeAll, describe, expect, test } from "bun:test";
import generatedDefinitions from "../../schemas/tool-definitions.json";
import { isolateToolRegistry } from "../helpers/withTemporaryTool";
import { skeletonDefaultActionTools } from "../helpers/skeletonDefaultTools";

isolateToolRegistry();

let SKELETON_DEFAULT_ACTION_TOOLS: ReadonlySet<string>;
beforeAll(() => {
  SKELETON_DEFAULT_ACTION_TOOLS = skeletonDefaultActionTools();
});

// Import the generated contract directly: no registry, DB, daemon or device setup.
const definitions: readonly {
  name: string;
  inputSchema: {
    properties?: Record<string, { description?: string; [keyword: string]: unknown } | undefined>;
  };
  outputSchema?: { properties?: Record<string, unknown> };
}[] = generatedDefinitions;

/**
 * Tools whose output embeds an observe-shaped `observation` (its diff arm carries `isDiff`)
 * without the skeleton default, each with the reason. Every other such tool must declare
 * `defaultsToSkeletonObservation`: one without it served the full tree and diffed
 * `layoutWarnings` back into every response (#11637, #17464, #19467).
 */
const observationWithoutSkeletonDefault = {
  explore:
    "A long-running exploration that returns graph and coverage results; its observation is the last screen it read, not one action's effect.",
};

function embedsObserveResult(definition: (typeof definitions)[number]): boolean {
  const observation = definition.outputSchema?.properties?.observation;
  return observation !== undefined && JSON.stringify(observation).includes('"isDiff"');
}

const exemptions = {
  observe: "Owns projection at the payload top level, rather than under .observation.",
};

const advertisers = definitions.filter((definition) =>
  definition.inputSchema.properties?.project?.description?.includes("'skeleton' (default)"),
);

describe("skeleton default schema drift", () => {
  test.each(["hitTest", "setPosture"])("%s has no generated observation controls", (name) => {
    const definition = definitions.find((definition) => definition.name === name);
    expect(definition).toBeDefined();
    expect(definition!.inputSchema.properties).not.toHaveProperty("raw");
    expect(definition!.inputSchema.properties).not.toHaveProperty("project");
    expect(definition!.inputSchema.properties).not.toHaveProperty("includeExtras");
  });

  test("only hierarchy-producing tools advertise includeExtras", () => {
    const names = definitions
      .filter(({ inputSchema }) => Object.hasOwn(inputSchema.properties ?? {}, "includeExtras"))
      .map(({ name }) => name)
      .sort();
    expect(names).toEqual(["observe", ...SKELETON_DEFAULT_ACTION_TOOLS].sort());
    for (const name of names) {
      const field = definitions.find((definition) => definition.name === name)!.inputSchema
        .properties!.includeExtras;
      expect(field?.type).toBe("boolean");
      expect(field?.description).toContain("structuredContent only");
    }
  });

  test("observation control properties match the action set regardless of descriptions", () => {
    const names = definitions
      .filter(
        ({ inputSchema }) =>
          Object.hasOwn(inputSchema.properties ?? {}, "raw") &&
          Object.hasOwn(inputSchema.properties ?? {}, "project"),
      )
      .map(({ name }) => name)
      .filter((name) => !Object.hasOwn(exemptions, name))
      .sort();
    expect(names).toEqual([...SKELETON_DEFAULT_ACTION_TOOLS].sort());
  });
  test("every advertised skeleton default is implemented or explicitly exempted", () => {
    expect(advertisers.length).toBeGreaterThan(0);
    expect(
      advertisers
        .map(({ name }) => name)
        .filter((name) => !Object.hasOwn(exemptions, name))
        .sort(),
    ).toEqual([...SKELETON_DEFAULT_ACTION_TOOLS].sort());
  });

  test("exemptions still advertise a skeleton default and remain outside the action set", () => {
    for (const name of Object.keys(exemptions)) {
      expect(advertisers.some((definition) => definition.name === name)).toBe(true);
      expect(SKELETON_DEFAULT_ACTION_TOOLS.has(name)).toBe(false);
    }
  });

  test("every tool that returns an observation declares the skeleton default or an exemption", () => {
    const returnsObservation = definitions
      .filter(embedsObserveResult)
      .map(({ name }) => name)
      .filter((name) => name !== "observe");
    expect(returnsObservation).toContain("setUIState");
    // A subset check: some actions advertise a loose `observation` shape that this cannot see.
    expect(
      returnsObservation.filter(
        (name) =>
          !Object.hasOwn(observationWithoutSkeletonDefault, name) &&
          !SKELETON_DEFAULT_ACTION_TOOLS.has(name),
      ),
    ).toEqual([]);
  });

  test("observation exemptions still return an observation and stay outside the action set", () => {
    for (const name of Object.keys(observationWithoutSkeletonDefault)) {
      const definition = definitions.find((definition) => definition.name === name);
      expect(definition && embedsObserveResult(definition)).toBe(true);
      expect(SKELETON_DEFAULT_ACTION_TOOLS.has(name)).toBe(false);
    }
  });

  test("every skeleton-default action advertises both raw and project controls", () => {
    expect(SKELETON_DEFAULT_ACTION_TOOLS.size).toBeGreaterThan(0);
    for (const name of SKELETON_DEFAULT_ACTION_TOOLS) {
      const properties = definitions.find((definition) => definition.name === name)?.inputSchema
        .properties;
      expect(properties).toHaveProperty("raw");
      expect(properties).toHaveProperty("project");
    }
  });
});
