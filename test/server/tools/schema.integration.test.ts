import { parseJsonSchemaNode } from "../../helpers/jsonSchemaNode";
import { installHermeticServerFixture } from "../../helpers/hermeticServerFixture";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  resetDeviceToolsDependencies,
  setDeviceToolsDependencies,
} from "../../../src/server/deviceTools";
import { createMcpServer } from "../../../src/server/index";
import { ToolRegistry } from "../../../src/server/toolRegistry";
import { DeviceInfo } from "../../../src/models";
import { McpTestFixture } from "../../fixtures/mcpTestFixture";
import { FakeDeviceUtils } from "../../fakes/FakeDeviceUtils";
import { FakeAvdManager } from "../../fakes/FakeAvdManager";
import { compileJsonSchema } from "../../helpers/jsonSchemaCompile";
import { z } from "zod/v4";

// Collection-time registration below needs the fake before any server is created.
const restoreHermeticServer = installHermeticServerFixture();
afterAll(() => restoreHermeticServer());

// Issue #4181, rank 5 (R1): populate the registry at MODULE scope so a
// collection-time test.each iterates over real advertised tools. Building the
// table inside a describe/beforeAll would run the table factory against an
// EMPTY registry (describe bodies evaluate at collection time, before
// beforeAll) and silently produce ZERO tests — the refuted remedy.
createMcpServer();
const ADVERTISED_TOOLS = ToolRegistry.getToolDefinitions();

describe("MCP Tools inputSchema compiles under Ajv 2020 (issue #4181 rank 5)", () => {
  const compilationErrors = new Map<string, unknown>();
  beforeAll(() => {
    // Schema compilation is fixture setup; retain each failure for its own table assertion.
    for (const tool of ADVERTISED_TOOLS) {
      try {
        compileJsonSchema(tool.inputSchema);
      } catch (error) {
        compilationErrors.set(tool.name, error);
      }
    }
  });
  test("the advertised roster is non-empty (guards against a zero-test table)", () => {
    expect(ADVERTISED_TOOLS.length).toBeGreaterThan(0);
  });

  test.each(ADVERTISED_TOOLS.map((tool) => [tool.name, tool.inputSchema] as const))(
    "%s inputSchema is a valid JSON Schema Ajv 2020 can compile",
    (name) => {
      // A malformed/invalid schema still fails its own test, without charging compilation
      // against the unit-test timing budget.
      expect(() => {
        if (compilationErrors.has(name)) {
          throw compilationErrors.get(name);
        }
      }).not.toThrow();
    },
  );
});

describe("MCP Tools Schema", () => {
  let fixture: McpTestFixture;
  let fakeDeviceUtils: FakeDeviceUtils;

  beforeAll(async () => {
    fakeDeviceUtils = new FakeDeviceUtils();
    const androidDevices: DeviceInfo[] = [
      { name: "Pixel_6_API_34", platform: "android", isRunning: false, source: "local" },
    ];
    fakeDeviceUtils.setDeviceImages("android", androidDevices);
    setDeviceToolsDependencies({
      deviceManagerFactory: () => fakeDeviceUtils,
      avdManagerFactory: () => new FakeAvdManager(),
    });

    fixture = new McpTestFixture();
    await fixture.setup();
  });

  afterAll(async () => {
    if (fixture) {
      await fixture.teardown();
    }
    resetDeviceToolsDependencies();
  });

  test("every advertised tool carries the required MCP metadata", () => {
    const toolDefinitions = ToolRegistry.getToolDefinitions();

    toolDefinitions.forEach((tool) => {
      expect(typeof tool.name).toBe("string");
      expect(typeof tool.description).toBe("string");
      expect(typeof tool.inputSchema).toBe("object");
      expect(tool.name.length).toBeGreaterThan(0);
      expect(tool.description.length).toBeGreaterThan(0);

      // #16 (issue #4181): the previous `hasType || hasCombinator` guard had a
      // provably-dead second operand — the "should not publish top-level schema
      // combinators" test below asserts every top-level anyOf/oneOf/allOf is
      // undefined, so hasCombinator was always false. Assert `type` directly.
      const schema = tool.inputSchema;
      expect(Object.prototype.hasOwnProperty.call(schema, "type")).toBe(true);
      if (parseJsonSchemaNode(schema).type === "object") {
        expect(schema).toHaveProperty("properties");
      }
    });
  });

  // Issue #5769: the advertised JSON Schema for tapOn/tapAny duration must
  // declare `minimum: 0`, matching the bounded sibling gesture params, so a
  // negative long-press duration is rejected at the envelope.
  test.each(["tapOn", "tapAny"])("%s advertises duration minimum 0", (toolName) => {
    const tool = ToolRegistry.getToolDefinitions().find((t) => t.name === toolName);
    expect(tool, `${toolName} should be advertised`).toBeDefined();
    const duration = parseJsonSchemaNode(tool!.inputSchema).properties?.duration;
    expect(duration?.type).toBe("number");
    expect(duration?.minimum).toBe(0);
  });

  test("publishes no top-level schema combinators", () => {
    const toolDefinitions = ToolRegistry.getToolDefinitions();

    for (const tool of toolDefinitions) {
      const schema = parseJsonSchemaNode(tool.inputSchema);
      expect(schema.anyOf, `${tool.name} should not publish top-level anyOf`).toBeUndefined();
      expect(schema.oneOf, `${tool.name} should not publish top-level oneOf`).toBeUndefined();
      expect(schema.allOf, `${tool.name} should not publish top-level allOf`).toBeUndefined();
    }
  });

  test("given a request that matches valid schema, should return a valid response", async function () {
    const { client } = fixture.getContext();

    const toolResponseSchema = z
      .object({
        content: z
          .array(
            z.object({
              type: z.string(),
              text: z.string().optional(),
            }),
          )
          .optional(),
      })
      .passthrough();

    const result = await client.request(
      {
        method: "tools/call",
        params: {
          name: "listDeviceImages",
          arguments: {
            platform: "android",
          },
        },
      },
      toolResponseSchema,
    );

    expect(typeof result).toBe("object");
  });

  // D8 (issue #4181): the "omits optional fields" test was byte-identical to
  // the "matches valid schema" test above (same listDeviceImages call, same
  // assertion) — removed as a pure duplicate.

  test("listDeviceImages rejects an unlisted top-level field", async function () {
    const { client } = fixture.getContext();

    await expect(
      client.request(
        {
          method: "tools/call",
          params: {
            name: "listDeviceImages",
            arguments: {
              platform: "android",
              unknownField: "rejected",
            },
          },
        },
        z.object({ content: z.array(z.any()).optional() }).passthrough(),
      ),
    ).rejects.toThrow('Unrecognized key: "unknownField"');
  });

  test("tapOn rejects a defined field with the wrong type", async function () {
    const { client } = fixture.getContext();

    // Test tapOn with string instead of number
    try {
      await client.request(
        {
          method: "tools/call",
          params: {
            name: "tapOn",
            arguments: {
              x: "not a number",
              y: 200,
            },
          },
        },
        z.any(),
      );
      throw new Error("Should have thrown an error for incorrect type");
    } catch (error: any) {
      expect(error.message).toContain("Invalid parameters");
    }
  });

  test("tapOn should report helpful errors for malformed container", async () => {
    const { client } = fixture.getContext();

    try {
      await client.request(
        {
          method: "tools/call",
          params: {
            name: "tapOn",
            arguments: {
              platform: "android",
              selector: { text: "Duluth" },
              container: "MN",
            },
          },
        },
        z.any(),
      );
      throw new Error("Should have thrown an error for invalid container");
    } catch (error: any) {
      expect(error.message).toContain("container expected object");
    }
  });

  test("tapOn leaves action unset when omitted; the handler resolves tap or longPress", async () => {
    const { tapOnSchema } = await import("../../../src/server/interactionTools");
    const result = tapOnSchema.parse({ platform: "android", selector: { text: "Online" } });
    expect(result.action).toBeUndefined();
  });

  // Issue #5872 / #5886: every observation-producing action tool gains observe's
  // response-shape control so a client can opt out of the skeleton default back
  // to the raw hierarchy. #5872 shipped the first three; #5886 extends both the
  // default and the opt-out to the full set (never one without the other).
  test.each([
    "tapOn",
    "sendKeys",
    "launchApp",
    "tapAny",
    "dragAndDrop",
    "selectAllText",
    "pressButton",
    "systemTray",
    "swipeOn",
    "pinchOn",
    "openLink",
    "shake",
    "recentApps",
    "homeScreen",
    "rotate",
    "terminateApp",
    "biometricAuth",
  ])("%s advertises the raw/project response-shape control", async (toolName) => {
    const tool = ADVERTISED_TOOLS.find((t) => t.name === toolName);
    expect(tool).toBeDefined();
    const props = parseJsonSchemaNode(tool!.inputSchema).properties ?? {};
    expect(props.raw).toBeDefined();
    expect(props.project).toBeDefined();
  });

  // Issue #5886: structural anti-divergence gate. The skeleton default and the
  // raw/project opt-out must move together — a tool that skeletonizes its
  // observation by default but cannot be asked for the raw tree is a silent
  // one-way door (the footgun PR #5885 avoided). Every tool the finalize step
  // skeletonizes by default MUST therefore advertise the opt-out.
  test("every defaultsToSkeletonObservation tool advertises the raw/project opt-out", async () => {
    const { skeletonDefaultActionTools } = await import("../../helpers/skeletonDefaultTools");
    const SKELETON_DEFAULT_ACTION_TOOLS = skeletonDefaultActionTools();
    expect(SKELETON_DEFAULT_ACTION_TOOLS.size).toBeGreaterThan(0);
    // Debug-only and off-by-default tools (setUIState, siri) are skeletonized too when enabled.
    const everyTool = ToolRegistry.getToolDefinitions({ includeUnavailable: true });
    for (const toolName of SKELETON_DEFAULT_ACTION_TOOLS) {
      const tool = everyTool.find((t) => t.name === toolName);
      expect(tool, `${toolName} should be an advertised tool`).toBeDefined();
      const props = parseJsonSchemaNode(tool!.inputSchema).properties ?? {};
      expect(props.raw, `${toolName} must advertise raw`).toBeDefined();
      expect(props.project, `${toolName} must advertise project`).toBeDefined();
    }
  });

  test("sendKeys accepts a project override and a selector", async () => {
    const { sendKeysSchema } = await import("../../../src/server/interactionTools");
    const parsed = sendKeysSchema.parse({
      platform: "android",
      commands: [{ action: "type", text: "Ada" }],
      project: "full",
      selector: { text: "First name" },
    });
    expect(parsed.project).toBe("full");
    expect(parsed.selector).toEqual({ text: "First name" });
  });

  test("launchApp accepts raw:true to opt back into the full hierarchy", async () => {
    const { launchAppSchema } = await import("../../../src/server/appTools");
    const parsed = launchAppSchema.parse({
      platform: "android",
      appId: "com.example",
      raw: true,
    });
    expect(parsed.raw).toBe(true);
  });

  test("an unknown tool name is rejected with an Unknown tool error", async function () {
    const { client } = fixture.getContext();

    // NAME (issue #4181): the old title claimed "fields ... have incorrect
    // values" but the body calls a nonexistent tool and asserts "Unknown tool".
    try {
      const { z } = await import("zod/v3");
      await client.request(
        {
          method: "tools/call",
          params: {
            name: "nonExistentTool",
            arguments: {},
          },
        },
        z.any(),
      );
      throw new Error("Should have thrown an error for unknown tool");
    } catch (error: any) {
      // This should fail because the tool doesn't exist
      expect(error.message).toContain("Unknown tool");
    }
  });
});
