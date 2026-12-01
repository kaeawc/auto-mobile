import { describe, expect, test } from "bun:test";
import {
  A11Y_SCREENSHOT_MAX_FAILURES,
  A11Y_SCREENSHOT_REPROBE_COOLDOWN_MS,
  AndroidScreenshotCapture,
  type AndroidScreenshotCaptureContext,
} from "../../../../src/features/observe/android/AndroidScreenshotCapture";
import { FakeAdbExecutor } from "../../../fakes/FakeAdbExecutor";
import { FakeTimer } from "../../../fakes/FakeTimer";
import { AndroidPhysicalDisplayIdResolver } from "../../../../src/features/observe/android/AndroidPhysicalDisplayId";
import { TrackedScreenGeometry } from "../../../../src/features/observe/TrackedScreenGeometry";
import { RequestManager } from "../../../../src/utils/RequestManager";
import { CountingIdGenerator } from "../../../../src/utils/IdGenerator";
import { logger } from "../../../../src/utils/logger";
import { CTRLPROXY_SCREENSHOT_TIMEOUT_ERROR } from "../../../../src/features/observe/android/screenshotFallbackReason";
import type { ScreenshotResult } from "../../../../src/features/observe/android/types";
import { FakeOpenSocket } from "../../../fakes/FakeOpenSocket";
import { createExecResult } from "../../../../src/utils/execResult";
import { readFileSync } from "node:fs";

const PNG = readFileSync("test/fixtures/screenshots/black-on-white.png").toString("base64");

const CAPTURED: ScreenshotResult = { success: true, data: "AAAA" };
const TIMED_OUT: ScreenshotResult = { success: false, error: CTRLPROXY_SCREENSHOT_TIMEOUT_ERROR };

function harness(options: { closed?: boolean; replies?: ScreenshotResult[] } = {}) {
  const timer = new FakeTimer();
  const adb = new FakeAdbExecutor();
  adb.setCommandResponse("screencap", createExecResult(PNG, ""));
  const requestManager = new RequestManager(timer);
  const replies = options.replies;
  // Answers each request_screenshot with the next queued reply, as CtrlProxy would.
  const socket = replies
    ? new FakeOpenSocket((frame) => {
        const { requestId } = JSON.parse(frame) as { requestId: string };
        requestManager.resolve(requestId, replies.shift() ?? TIMED_OUT);
      })
    : null;
  const context: AndroidScreenshotCaptureContext = {
    adb,
    timer,
    deviceId: "emu",
    closed: options.closed ?? false,
    logger,
    idGenerator: new CountingIdGenerator("t"),
    physicalDisplayIdResolver: new AndroidPhysicalDisplayIdResolver(),
    screenGeometry: new TrackedScreenGeometry(),
    requestManager,
    screenshotObservationStreamSuppressions: new Set(),
    socket,
    noteScreenshotCaptureStarted: () => {},
  };
  return { capture: new AndroidScreenshotCapture(context), adb, timer };
}

describe("AndroidScreenshotCapture", () => {
  test("a closed client suppresses the ADB fallback and runs no adb command", async () => {
    const { capture, adb } = harness({ closed: true });
    capture.a11yScreenshotSupported = false;
    const result = await capture.captureForObservationStream();
    expect(result.success).toBe(false);
    expect(result.error).toContain("fallback suppressed");
    expect(adb.getExecutedArgv()).toEqual([]);
  });

  test("an unsupported latch stays latched inside the reprobe cooldown", async () => {
    const { capture, timer } = harness({ closed: true });
    capture.a11yScreenshotSupported = false;
    timer.advanceTime(A11Y_SCREENSHOT_REPROBE_COOLDOWN_MS - 1);
    await capture.captureForObservationStream();
    expect(capture.a11yScreenshotSupported).toBe(false);
  });

  test("reset clears the latch", () => {
    const { capture } = harness();
    capture.a11yScreenshotSupported = false;
    capture.resetA11yScreenshotSupport();
    expect(capture.a11yScreenshotSupported).toBeNull();
  });

  test("consecutive timeouts after an earlier success latch unsupported", async () => {
    const { capture } = harness({ replies: [CAPTURED] });
    await capture.captureForObservationStream();
    expect(capture.a11yScreenshotSupported).toBe(true);

    for (let i = 1; i < A11Y_SCREENSHOT_MAX_FAILURES; i++) {
      const result = await capture.captureForObservationStream();
      expect(result.screenshotFallbackReason).toBe("ctrlproxy_timeout");
      expect(capture.a11yScreenshotSupported).toBe(true);
    }
    await capture.captureForObservationStream();
    expect(capture.a11yScreenshotSupported).toBe(false);

    const latched = await capture.captureForObservationStream();
    expect(latched.screenshotFallbackReason).toBe("a11y_screenshot_unsupported");
  });

  test("a success between timeouts resets the count after an earlier success", async () => {
    const { capture } = harness({ replies: [CAPTURED, TIMED_OUT, TIMED_OUT, CAPTURED] });
    for (let i = 0; i < 4; i++) {
      await capture.captureForObservationStream();
    }
    for (let i = 1; i < A11Y_SCREENSHOT_MAX_FAILURES; i++) {
      await capture.captureForObservationStream();
    }
    expect(capture.a11yScreenshotSupported).toBe(true);
  });

  test("a stalled service is reprobed after the cooldown and relatches on one failure", async () => {
    const { capture, timer } = harness({ replies: [CAPTURED] });
    for (let i = 0; i <= A11Y_SCREENSHOT_MAX_FAILURES; i++) {
      await capture.captureForObservationStream();
    }
    expect(capture.a11yScreenshotSupported).toBe(false);

    timer.advanceTime(A11Y_SCREENSHOT_REPROBE_COOLDOWN_MS);
    const reprobe = await capture.captureForObservationStream();
    expect(reprobe.screenshotFallbackReason).toBe("ctrlproxy_timeout");
    expect(capture.a11yScreenshotSupported).toBe(false);
  });

  test("a stalled service that recovers is used again after the cooldown", async () => {
    const replies = [CAPTURED];
    const { capture, timer } = harness({ replies });
    for (let i = 0; i <= A11Y_SCREENSHOT_MAX_FAILURES; i++) {
      await capture.captureForObservationStream();
    }
    replies.push(CAPTURED);

    timer.advanceTime(A11Y_SCREENSHOT_REPROBE_COOLDOWN_MS);
    const recovered = await capture.captureForObservationStream();
    expect(recovered.screenshotFallbackReason).toBeUndefined();
    expect(capture.a11yScreenshotSupported).toBe(true);
  });
});
