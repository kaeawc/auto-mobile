import { describe, expect, mock, spyOn, test } from "bun:test";
import {
  INPUT_KEY_CODE_MAP,
  INPUT_LETTER_KEYS,
  InputKey,
} from "../../../src/features/action/InputKey";
import { ActionableError, type BootedDevice } from "../../../src/models";
import { DeviceLostError } from "../../../src/models/DeviceLostError";
import type { AdbClientFactory } from "../../../src/utils/android-cmdline-tools/AdbClientFactory";
import { FakeAdbExecutor } from "../../fakes/FakeAdbExecutor";
import { RUNNER_FOCUS_QUERY_FAILED_FALLBACK_MESSAGE } from "../../../src/features/observe/ios/runnerErrorCodes";
import { FakeTimer } from "../../fakes/FakeTimer";

const androidDevice: BootedDevice = {
  deviceId: "emulator-5554",
  name: "Pixel",
  platform: "android",
};

const iosDevice: BootedDevice = {
  deviceId: "ios-sim-1",
  name: "iPhone 16",
  platform: "ios",
};

function createAdbFactory(fakeAdb: FakeAdbExecutor): AdbClientFactory {
  return {
    create: () => fakeAdb,
  };
}

describe("InputKey", () => {
  test.each(["refused", "cancelled", "deadline", "sent"] as const)(
    "modifier API probe is a read; only the key event marks dispatch: %s",
    async (outcome) => {
      const adb = new FakeAdbExecutor();
      const timer = new FakeTimer();
      const controller = new AbortController();
      const events: string[] = [];
      const probe = spyOn(adb, "getAndroidApiLevel").mockImplementation(async () => {
        events.push("probe");
        return 31;
      });
      const validator = {
        validateFrameContext: async () => {
          events.push("validation");
          if (outcome === "cancelled") {
            controller.abort();
          }
          if (outcome === "deadline") {
            timer.advanceTime(500);
          }
          return { success: outcome !== "refused", error: "Stale frame context" };
        },
      };
      const key = new InputKey(androidDevice, {
        adbFactory: createAdbFactory(adb),
        frameContextValidator: validator,
        timer,
      });
      const pending = key.press("enter", 500, "frame", {
        modifiers: ["ctrl"],
        signal: controller.signal,
        onDispatch: () => {
          expect(adb.getExecutedArgv()).toEqual([]);
          events.push("dispatch");
        },
      });
      if (outcome === "cancelled") {
        await expect(pending).rejects.toThrow();
      } else {
        expect((await pending).success).toBe(outcome === "sent");
      }
      expect(events).toEqual(
        outcome === "sent" ? ["probe", "validation", "dispatch"] : ["probe", "validation"],
      );
      expect(adb.getExecutedArgv().length).toBe(outcome === "sent" ? 1 : 0);
      probe.mockRestore();
    },
  );

  test.each(["cancelled", "timed out", "closed"])(
    "reports an indeterminate outcome when ADB fails after dispatch: %s",
    async (reason) => {
      const fakeAdb = new FakeAdbExecutor();
      const controller = new AbortController();
      const onDispatch = mock(() => {});
      spyOn(fakeAdb, "execute").mockImplementation(async (_args, options) => {
        await options?.beforeDispatch?.(options.timeoutMs);
        if (reason === "cancelled") {
          controller.abort();
        }
        throw new Error(`ADB keyevent ${reason}`);
      });
      const inputKey = new InputKey(androidDevice, {
        adbFactory: createAdbFactory(fakeAdb),
        timer: new FakeTimer(),
      });
      const result = inputKey.press("enter", 500, undefined, {
        modifiers: [],
        signal: controller.signal,
        onDispatch,
      });

      await expect(result).rejects.toBeInstanceOf(ActionableError);
      await expect(result).rejects.toThrow(
        `Key outcome is indeterminate: the request was dispatched but did not complete normally (ADB keyevent ${reason}). The key may have been delivered. Do not retry automatically.`,
      );
      expect(onDispatch).toHaveBeenCalledTimes(1);
    },
  );

  test("tracks dispatch even when the direct caller supplies no onDispatch", async () => {
    const fakeAdb = new FakeAdbExecutor();
    fakeAdb.setCommandError("KEYCODE_ENTER", new Error("ADB reply timed out"));
    const inputKey = new InputKey(androidDevice, {
      adbFactory: createAdbFactory(fakeAdb),
      timer: new FakeTimer(),
    });

    await expect(inputKey.press("enter", 500)).rejects.toThrow("Key outcome is indeterminate");
    expect(fakeAdb.getExecutedCommands()).toEqual(["shell input keyevent KEYCODE_ENTER"]);
  });

  test.each([undefined, new DeviceLostError(androidDevice.deviceId, "device disconnected")])(
    "preserves pre-dispatch cancellation without invoking ADB: %s",
    async (reason) => {
      const fakeAdb = new FakeAdbExecutor();
      const execute = spyOn(fakeAdb, "execute");
      const controller = new AbortController();
      controller.abort(reason);
      const onDispatch = mock(() => {});
      const inputKey = new InputKey(androidDevice, {
        adbFactory: createAdbFactory(fakeAdb),
        timer: new FakeTimer(),
      });
      const result = inputKey.press("enter", 500, undefined, {
        modifiers: [],
        signal: controller.signal,
        onDispatch,
      });

      if (reason) {
        await expect(result).rejects.toBe(reason);
      } else {
        await expect(result).rejects.toThrow("Operation cancelled");
      }
      expect(execute).not.toHaveBeenCalled();
      expect(fakeAdb.getExecutedCommands()).toEqual([]);
      expect(onDispatch).not.toHaveBeenCalled();
    },
  );

  test.each([false, true])(
    "does not dispatch when cancellation arrives during frame validation: %s",
    async (success) => {
      const fakeAdb = new FakeAdbExecutor();
      const controller = new AbortController();
      const onDispatch = mock(() => {});
      const validator = {
        validateFrameContext: async () => {
          controller.abort();
          return { success, error: success ? undefined : "Stale frame context" };
        },
      };
      const inputKey = new InputKey(androidDevice, {
        adbFactory: createAdbFactory(fakeAdb),
        frameContextValidator: validator,
        timer: new FakeTimer(),
      });

      await expect(
        inputKey.press("enter", 500, "frame-1", {
          modifiers: [],
          signal: controller.signal,
          onDispatch,
        }),
      ).rejects.toThrow("Operation cancelled");
      expect(onDispatch).not.toHaveBeenCalled();
      expect(fakeAdb.getExecutedCommands()).toEqual([]);
    },
  );

  test("reports an indeterminate outcome if ADB resolves after cancellation", async () => {
    const fakeAdb = new FakeAdbExecutor();
    const controller = new AbortController();
    fakeAdb.abortAfterCommand("KEYCODE_ENTER", controller);
    const inputKey = new InputKey(androidDevice, {
      adbFactory: createAdbFactory(fakeAdb),
      timer: new FakeTimer(),
    });

    const result = inputKey.press("enter", 500, undefined, {
      modifiers: [],
      signal: controller.signal,
    });
    await expect(result).rejects.toThrow("Key outcome is indeterminate");
    await expect(result).rejects.toThrow("Do not retry automatically");
    await expect(result).rejects.not.toThrow("no result was confirmed");
    expect(fakeAdb.getExecutedCommands()).toEqual(["shell input keyevent KEYCODE_ENTER"]);
  });

  test("throws Operation cancelled when the ADB keyevent is cancelled", async () => {
    const fakeAdb = new FakeAdbExecutor();
    const controller = new AbortController();
    const execute = spyOn(fakeAdb, "execute").mockImplementation(async (_args, options) => {
      expect(options?.signal).toBe(controller.signal);
      controller.abort();
      throw new Error("ADB keyevent cancelled");
    });
    const inputKey = new InputKey(androidDevice, {
      adbFactory: createAdbFactory(fakeAdb),
      timer: new FakeTimer(),
    });

    await expect(
      inputKey.press("enter", 500, undefined, { modifiers: [], signal: controller.signal }),
    ).rejects.toThrow("Operation cancelled");
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test("preserves an iOS arrow failure and an unverified result from the runner", async () => {
    let response: Awaited<
      ReturnType<
        import("../../../src/features/action/InputKey").InputKeyIosClient["requestPressKey"]
      >
    > = {
      success: false,
      error:
        "arrow keys have no effect on this iOS runtime; use Cmd+arrow (line start/end) or sendKeys text editing instead",
      verified: undefined as boolean | undefined,
    };
    const requestPressKey = mock(async () => response);
    const inputKey = new InputKey(iosDevice, {
      adbFactory: createAdbFactory(new FakeAdbExecutor()),
      timer: new FakeTimer(),
      iosClientFactory: () => ({ requestPressKey }),
    });

    expect(await inputKey.press("arrow_left")).toMatchObject({
      success: false,
      error:
        "arrow keys have no effect on this iOS runtime; use Cmd+arrow (line start/end) or sendKeys text editing instead",
    });
    response = { success: true, error: undefined, verified: false };
    expect(await inputKey.press("arrow_left")).toMatchObject({ success: true, verified: false });
  });

  test("reports an iOS focus-query failure as a typed, not-sent key failure (#10924)", async () => {
    const runnerError =
      "arrow key was not sent: XCUITest failed while finding the focused text input during element resolution (XCTestException: stale); the UI likely changed mid-query, so observe again and retry";
    const requestPressKey = mock(async () => ({
      success: false,
      error: runnerError as string | undefined,
      errorCode: "focus_query_failed",
      dispatched: true,
      acknowledged: true,
    }));
    const inputKey = new InputKey(iosDevice, {
      adbFactory: createAdbFactory(new FakeAdbExecutor()),
      timer: new FakeTimer(),
      iosClientFactory: () => ({ requestPressKey }),
    });

    expect(await inputKey.press("arrow_right")).toEqual({
      success: false,
      key: "arrow_right",
      keyCode: "arrow_right",
      error: runnerError,
      errorCode: "focus_query_failed",
    });
    requestPressKey.mockImplementation(async () => ({
      success: false,
      error: undefined,
      errorCode: "focus_query_failed",
      dispatched: true,
      acknowledged: true,
    }));
    expect(await inputKey.press("arrow_right")).toMatchObject({
      success: false,
      errorCode: "focus_query_failed",
      error: RUNNER_FOCUS_QUERY_FAILED_FALLBACK_MESSAGE,
    });
  });

  test("carries an iOS delete warning and preserves a reliable-field failure", async () => {
    const requestPressKey = mock(
      async (): ReturnType<
        import("../../../src/features/action/InputKey").InputKeyIosClient["requestPressKey"]
      > => ({
        success: true,
        warning: "Key 'backspace' value did not change; delivery could not be confirmed",
        error: undefined as string | undefined,
      }),
    );
    const inputKey = new InputKey(iosDevice, {
      adbFactory: createAdbFactory(new FakeAdbExecutor()),
      timer: new FakeTimer(),
      iosClientFactory: () => ({ requestPressKey }),
    });
    expect(await inputKey.press("backspace")).toMatchObject({
      success: true,
      warning: "Key 'backspace' value did not change; delivery could not be confirmed",
    });
    requestPressKey.mockImplementation(async () => ({
      success: false,
      warning: undefined,
      error: "Key 'backspace' did not decrease text length: before 4, observed 4",
    }));
    expect(await inputKey.press("backspace")).toMatchObject({
      success: false,
      error: "Key 'backspace' did not decrease text length: before 4, observed 4",
    });
  });

  test("sends supported Android keys through ADB keyevent with the caller timeout", async () => {
    const fakeAdb = new FakeAdbExecutor();
    // Inject a FakeTimer so `now()` is constant: with the real timer, a 1ms tick between the two
    // `timer.now()` calls in press() intermittently made the forwarded timeout 1233 not 1234 (#4696).
    const inputKey = new InputKey(androidDevice, {
      adbFactory: createAdbFactory(fakeAdb),
      timer: new FakeTimer(),
    });

    const result = await inputKey.press("enter", 1234);

    expect(result).toEqual({
      success: true,
      key: "enter",
      keyCode: "KEYCODE_ENTER",
    });
    expect(fakeAdb.getExecutedCommands()).toEqual(["shell input keyevent KEYCODE_ENTER"]);
    expect(fakeAdb.getCommandCalls()).toEqual([
      {
        command: "shell input keyevent KEYCODE_ENTER",
        timeoutMs: 1234,
        maxBuffer: undefined,
        noRetry: true,
        signal: undefined,
      },
    ]);
  });

  test("maps the full first-version key set to Android keyevents", async () => {
    const fakeAdb = new FakeAdbExecutor();
    const inputKey = new InputKey(androidDevice, { adbFactory: createAdbFactory(fakeAdb) });

    for (const key of [
      "enter",
      "tab",
      "escape",
      "backspace",
      "delete",
      "arrow_up",
      "arrow_down",
      "arrow_left",
      "arrow_right",
    ] as const) {
      await inputKey.press(key, 500);
    }

    expect(fakeAdb.getExecutedCommands()).toEqual([
      "shell input keyevent KEYCODE_ENTER",
      "shell input keyevent KEYCODE_TAB",
      "shell input keyevent KEYCODE_ESCAPE",
      "shell input keyevent KEYCODE_DEL",
      "shell input keyevent KEYCODE_FORWARD_DEL",
      "shell input keyevent KEYCODE_DPAD_UP",
      "shell input keyevent KEYCODE_DPAD_DOWN",
      "shell input keyevent KEYCODE_DPAD_LEFT",
      "shell input keyevent KEYCODE_DPAD_RIGHT",
    ]);
  });

  test("sends modifier chords through Android input keycombination", async () => {
    const fakeAdb = new FakeAdbExecutor();
    fakeAdb.setAndroidApiLevel(31);
    const inputKey = new InputKey(androidDevice, { adbFactory: createAdbFactory(fakeAdb) });

    const result = await inputKey.press("tab", 500, undefined, { modifiers: ["shift", "ctrl"] });

    expect(result.success).toBe(true);
    expect(fakeAdb.getExecutedCommands()).toEqual([
      "shell input keycombination KEYCODE_SHIFT_LEFT KEYCODE_CTRL_LEFT KEYCODE_TAB",
    ]);
  });

  test("sends letter keys as Android keyevents and letter chords as keycombination", async () => {
    const fakeAdb = new FakeAdbExecutor();
    fakeAdb.setAndroidApiLevel(31);
    const inputKey = new InputKey(androidDevice, { adbFactory: createAdbFactory(fakeAdb) });

    const plain = await inputKey.press("a", 500);
    const chord = await inputKey.press("h", 500, undefined, { modifiers: ["meta", "alt"] });

    expect(plain).toEqual({ success: true, key: "a", keyCode: "KEYCODE_A" });
    expect(chord).toEqual({ success: true, key: "h", keyCode: "KEYCODE_H" });
    expect(fakeAdb.getExecutedCommands()).toEqual([
      "shell input keyevent KEYCODE_A",
      "shell input keycombination KEYCODE_META_LEFT KEYCODE_ALT_LEFT KEYCODE_H",
    ]);
  });

  test("maps every letter a-z to its Android keycode", () => {
    for (const letter of INPUT_LETTER_KEYS) {
      const keyCode: string = INPUT_KEY_CODE_MAP[letter];
      expect(keyCode).toBe(`KEYCODE_${letter.toUpperCase()}`);
    }
    expect(INPUT_LETTER_KEYS).toHaveLength(26);
  });

  test("rejects modifier chords below Android API 31", async () => {
    const fakeAdb = new FakeAdbExecutor();
    fakeAdb.setAndroidApiLevel(30);
    const inputKey = new InputKey(androidDevice, { adbFactory: createAdbFactory(fakeAdb) });

    const result = await inputKey.press("tab", 500, undefined, { modifiers: ["shift"] });

    expect(result.success).toBe(false);
    expect(result.error).toContain("Android API 31+");
    expect(fakeAdb.getExecutedCommands()).toEqual([]);
  });

  test("does not issue an ADB keyevent when device validation rejects a frame context", async () => {
    const fakeAdb = new FakeAdbExecutor();
    const validator = {
      validateFrameContext: async () => ({
        success: false,
        error: "Stale frame context for input/key; observe a fresh frame before retrying",
      }),
    };
    const inputKey = new InputKey(androidDevice, {
      adbFactory: createAdbFactory(fakeAdb),
      frameContextValidator: validator,
      timer: new FakeTimer(),
    });

    const result = await inputKey.press("enter", 1234, "epoch:2");

    expect(result).toEqual({
      success: false,
      key: "enter",
      keyCode: "KEYCODE_ENTER",
      error: "Stale frame context for input/key; observe a fresh frame before retrying",
    });
    expect(fakeAdb.getExecutedCommands()).toEqual([]);
  });

  test("validates a supplied frame context before issuing an ADB keyevent", async () => {
    const fakeAdb = new FakeAdbExecutor();
    const calls: Array<[string, number | undefined]> = [];
    const validator = {
      validateFrameContext: async (frameContext: string, timeoutMs?: number) => {
        calls.push([frameContext, timeoutMs]);
        return { success: true };
      },
    };
    const inputKey = new InputKey(androidDevice, {
      adbFactory: createAdbFactory(fakeAdb),
      frameContextValidator: validator,
      timer: new FakeTimer(),
    });

    await inputKey.press("tab", 1234, "epoch:3");

    expect(calls).toEqual([["epoch:3", 1234]]);
    expect(fakeAdb.getExecutedCommands()).toEqual(["shell input keyevent KEYCODE_TAB"]);
  });

  test("shares one deadline between frame validation and the ADB keyevent", async () => {
    const fakeAdb = new FakeAdbExecutor();
    const timer = new FakeTimer();
    const validationTimeouts: number[] = [];
    const validator = {
      validateFrameContext: async (_frameContext: string, timeoutMs?: number) => {
        validationTimeouts.push(timeoutMs ?? -1);
        timer.advanceTime(400);
        return { success: true };
      },
    };
    const inputKey = new InputKey(androidDevice, {
      adbFactory: createAdbFactory(fakeAdb),
      frameContextValidator: validator,
      timer,
    });

    const result = await inputKey.press("tab", 1_000, "epoch:4");

    expect(result.success).toBe(true);
    expect(validationTimeouts).toEqual([1_000]);
    expect(fakeAdb.getCommandCalls()).toEqual([
      {
        command: "shell input keyevent KEYCODE_TAB",
        timeoutMs: 1_000,
        maxBuffer: undefined,
        noRetry: true,
        signal: undefined,
      },
    ]);
  });

  test("does not issue an ADB keyevent after validation exhausts the shared deadline", async () => {
    const fakeAdb = new FakeAdbExecutor();
    const timer = new FakeTimer();
    const validator = {
      validateFrameContext: async () => {
        timer.advanceTime(1_000);
        return { success: true };
      },
    };
    const inputKey = new InputKey(androidDevice, {
      adbFactory: createAdbFactory(fakeAdb),
      frameContextValidator: validator,
      timer,
    });

    const result = await inputKey.press("tab", 1_000, "epoch:5");

    expect(result.success).toBe(false);
    expect(result.error).toContain("deadline exhausted");
    expect(fakeAdb.getExecutedCommands()).toEqual([]);
  });

  test.each([
    new Error("device offline"),
    new Error("device 'x' not found"),
    Object.assign(new Error("spawn adb ENOENT"), { code: "ENOENT" }),
    Object.assign(new Error("spawn adb EACCES"), { code: "EACCES" }),
    new Error("ADB unavailable", {
      cause: Object.assign(new Error("spawn adb ENOENT"), { code: "ENOENT" }),
    }),
    new Error("ADB unavailable", {
      cause: Object.assign(new Error("spawn adb EACCES"), { code: "EACCES" }),
    }),
    Object.assign(new Error("spawn adb ENOENT", { cause: new Error("unknown") }), {
      code: "ENOENT",
    }),
    new Error("executable not found: adb"),
    new Error("error: no devices/emulators found"),
    new Error("error: cannot connect to daemon at tcp:5037"),
    new Error("error: cannot connect to the daemon at tcp:5037"),
    new Error("error: cannot connect to adb at tcp:5037"),
    Object.assign(new Error("Command failed: adb shell input keyevent KEYCODE_TAB"), {
      stderr: "error: device offline",
    }),
    Object.assign(new Error("Command failed: adb shell input keyevent KEYCODE_TAB"), {
      stderr: Buffer.from("error: device 'x' not found"),
    }),
    new Error("ADB command failed", {
      cause: Object.assign(new Error("Command failed: adb shell input keyevent KEYCODE_TAB"), {
        stderr: "error: cannot connect to daemon",
      }),
    }),
  ])("wraps an ADB keyevent failure in a stable error envelope: %s", async (error) => {
    const fakeAdb = new FakeAdbExecutor();
    const onDispatch = mock(() => {});
    spyOn(fakeAdb, "execute").mockImplementation(async (_args, options) => {
      await options?.beforeDispatch?.(options.timeoutMs);
      throw error;
    });
    const inputKey = new InputKey(androidDevice, {
      adbFactory: createAdbFactory(fakeAdb),
      timer: new FakeTimer(),
    });

    const result = await inputKey.press("tab", 500, undefined, {
      modifiers: [],
      signal: new AbortController().signal,
      onDispatch,
    });

    expect(result).toEqual({
      success: false,
      key: "tab",
      keyCode: "KEYCODE_TAB",
      error: `Failed to press key "tab": ${error.message}`,
    });
    expect(onDispatch).toHaveBeenCalledTimes(1);
  });

  test("preserves plain cancellation for a provably undelivered key after the hook", async () => {
    const fakeAdb = new FakeAdbExecutor();
    const controller = new AbortController();
    spyOn(fakeAdb, "execute").mockImplementation(async (_args, options) => {
      await options?.beforeDispatch?.(options.timeoutMs);
      controller.abort();
      throw new Error("device offline");
    });
    const inputKey = new InputKey(androidDevice, {
      adbFactory: createAdbFactory(fakeAdb),
      timer: new FakeTimer(),
    });

    const result = inputKey.press("tab", 500, undefined, {
      modifiers: [],
      signal: controller.signal,
    });
    await expect(result).rejects.toThrow("Operation cancelled");
    await expect(result).rejects.not.toThrow("Key outcome is indeterminate");
  });

  test.each([
    new Error("Command failed: adb shell input keyevent 'device offline'"),
    new Error("Command failed: adb shell input keyevent \"device 'x' not found\""),
    new Error("Command failed: adb shell input keyevent 'no devices/emulators found'"),
    new Error("Command failed: adb shell input keyevent 'cannot connect to daemon'"),
    new Error("Command failed: adb shell input keyevent 'cannot connect to the daemon'"),
    new Error("Command failed: adb shell input keyevent 'cannot connect to adb'"),
    Object.assign(new Error("Command failed: adb shell input keyevent 'device offline'"), {
      stderr: "closed",
    }),
    Object.assign(new Error("device offline"), { stderr: "unknown ADB failure" }),
  ])(
    "keeps unknown failures indeterminate without trusting command arguments: %s",
    async (error) => {
      const fakeAdb = new FakeAdbExecutor();
      fakeAdb.setCommandError("KEYCODE_TAB", error);
      const inputKey = new InputKey(androidDevice, {
        adbFactory: createAdbFactory(fakeAdb),
        timer: new FakeTimer(),
      });

      await expect(inputKey.press("tab", 500)).rejects.toThrow("Key outcome is indeterminate");
    },
  );

  test("routes iOS discrete keys and modifiers through CtrlProxy", async () => {
    const fakeAdb = new FakeAdbExecutor();
    const requestPressKey = mock(async () => ({ success: true }));
    const inputKey = new InputKey(iosDevice, {
      adbFactory: createAdbFactory(fakeAdb),
      timer: new FakeTimer(),
      iosClientFactory: () => ({ requestPressKey }),
    });

    const result = await inputKey.press("enter", 500, undefined, { modifiers: ["meta"] });

    expect(result).toEqual({
      success: true,
      key: "enter",
      keyCode: "enter",
    });
    expect(requestPressKey).toHaveBeenCalledWith("enter", ["meta"], 500, {
      signal: undefined,
      onDispatch: undefined,
    });
    expect(fakeAdb.getExecutedCommands()).toEqual([]);
  });

  test("forwards an iOS letter chord to CtrlProxy unchanged", async () => {
    const fakeAdb = new FakeAdbExecutor();
    const requestPressKey = mock(async () => ({ success: true }));
    const inputKey = new InputKey(iosDevice, {
      adbFactory: createAdbFactory(fakeAdb),
      timer: new FakeTimer(),
      iosClientFactory: () => ({ requestPressKey }),
    });

    const result = await inputKey.press("d", 500, undefined, {
      modifiers: ["meta", "alt", "meta"],
    });

    expect(result).toEqual({ success: true, key: "d", keyCode: "d" });
    expect(requestPressKey).toHaveBeenCalledWith("d", ["meta", "alt"], 500, {
      signal: undefined,
      onDispatch: undefined,
    });
    expect(fakeAdb.getExecutedCommands()).toEqual([]);
  });

  describe("meta+h a simulator ignored (#19062)", () => {
    // The runner's reply when an iPhone Duo's SpringBoard accepts Cmd+H without going home.
    const ignored = {
      success: false,
      error:
        "Key 'h' with meta was not delivered: the home screen did not appear after Cmd+H. This simulator accepts the chord without acting on it (seen on iPhone Duo); use pressButton home or homeScreen instead",
    };

    test("falls back to the verified Home route and warns", async () => {
      const requestPressKey = mock(async () => ignored);
      const iosHome = mock(async () => {});
      const inputKey = new InputKey(iosDevice, {
        adbFactory: createAdbFactory(new FakeAdbExecutor()),
        timer: new FakeTimer(),
        iosClientFactory: () => ({ requestPressKey }),
        iosHome,
      });

      const result = await inputKey.press("h", 500, undefined, { modifiers: ["meta"] });

      expect(iosHome).toHaveBeenCalledTimes(1);
      expect(result).toEqual({
        success: true,
        key: "h",
        keyCode: "h",
        warning: expect.stringContaining("Home button was pressed instead"),
      });
    });

    test("keeps the not-delivered failure when the Home route fails too", async () => {
      const iosHome = mock(async () => {
        throw new ActionableError("Home press did not bring SpringBoard to the foreground");
      });
      const inputKey = new InputKey(iosDevice, {
        adbFactory: createAdbFactory(new FakeAdbExecutor()),
        timer: new FakeTimer(),
        iosClientFactory: () => ({ requestPressKey: mock(async () => ignored) }),
        iosHome,
      });

      const result = await inputKey.press("h", 500, undefined, { modifiers: ["meta"] });

      expect(result.success).toBe(false);
      expect(result.error).toContain("was not delivered");
    });

    test("other failures do not press Home", async () => {
      const iosHome = mock(async () => {});
      const inputKey = new InputKey(iosDevice, {
        adbFactory: createAdbFactory(new FakeAdbExecutor()),
        timer: new FakeTimer(),
        iosClientFactory: () => ({
          requestPressKey: mock(async () => ({ success: false, error: "runner busy" })),
        }),
        iosHome,
      });

      await inputKey.press("h", 500, undefined, { modifiers: ["meta"] });

      expect(iosHome).not.toHaveBeenCalled();
    });
  });

  describe("meta+h the runner reported delivered (#19491)", () => {
    const delivered = mock(async () => ({ success: true }));

    function homeChordInput(
      foregroundApp: () => Promise<string | undefined>,
      iosHome = mock(async () => {}),
    ) {
      const iosForegroundApp = mock(foregroundApp);
      const inputKey = new InputKey(iosDevice, {
        adbFactory: createAdbFactory(new FakeAdbExecutor()),
        timer: new FakeTimer(),
        iosClientFactory: () => ({ requestPressKey: delivered }),
        iosHome,
        iosForegroundApp,
      });
      return { inputKey, iosForegroundApp, iosHome };
    }

    test("an app still in front takes the Home route and warns", async () => {
      // On an iPhone Duo the runner sees the icon list while Safari stays in front.
      const { inputKey, iosHome } = homeChordInput(async () => "com.apple.mobilesafari");

      const result = await inputKey.press("h", 500, undefined, { modifiers: ["meta"] });

      expect(iosHome).toHaveBeenCalledTimes(1);
      expect(result).toEqual({
        success: true,
        key: "h",
        keyCode: "h",
        warning: expect.stringContaining("Home button was pressed instead"),
      });
    });

    test("an app still in front fails naming it when the Home route fails too", async () => {
      const { inputKey } = homeChordInput(
        async () => "com.apple.Preferences",
        mock(async () => {
          throw new ActionableError("Home press did not bring SpringBoard to the foreground");
        }),
      );

      const result = await inputKey.press("h", 500, undefined, { modifiers: ["meta"] });

      expect(result.success).toBe(false);
      expect(result.error).toContain("was not delivered");
      expect(result.error).toContain("com.apple.Preferences is still in front");
    });

    test("SpringBoard in front keeps the runner's success without pressing Home", async () => {
      const { inputKey, iosForegroundApp, iosHome } = homeChordInput(
        async () => "com.apple.springboard",
      );

      const result = await inputKey.press("h", 500, undefined, { modifiers: ["meta"] });

      expect(iosForegroundApp).toHaveBeenCalledTimes(1);
      expect(iosHome).not.toHaveBeenCalled();
      expect(result).toEqual({ success: true, key: "h", keyCode: "h" });
    });

    test("an unreadable foreground keeps the runner's success", async () => {
      for (const foregroundApp of [
        async () => undefined,
        async () => {
          throw new Error("hierarchy timed out");
        },
      ]) {
        const { inputKey, iosHome } = homeChordInput(foregroundApp);

        const result = await inputKey.press("h", 500, undefined, { modifiers: ["meta"] });

        expect(iosHome).not.toHaveBeenCalled();
        expect(result).toEqual({ success: true, key: "h", keyCode: "h" });
      }
    });

    test("other delivered chords do not read the foreground", async () => {
      const { inputKey, iosForegroundApp, iosHome } = homeChordInput(
        async () => "com.apple.mobilesafari",
      );

      await inputKey.press("h", 500, undefined, { modifiers: ["meta", "alt"] });
      await inputKey.press("d", 500, undefined, { modifiers: ["meta"] });

      expect(iosForegroundApp).not.toHaveBeenCalled();
      expect(iosHome).not.toHaveBeenCalled();
    });
  });
});
