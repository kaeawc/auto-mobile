import { describe, expect, spyOn, test } from "bun:test";
import type {
  SettleObserve,
  SettleResult,
} from "../../src/features/observe/interfaces/SettleObserve";
import type { ObserveResult } from "../../src/models/ObserveResult";
import {
  deferTerminalScreenshot,
  runWithPostActionCaptureScope,
} from "../../src/utils/PostActionCaptureContext";
import {
  ANDROID_ADB_SCREENCAP_FALLBACK_BUDGET_MS,
  EMBEDDED_OBSERVATION_SETTLE_TIMEOUT_MS,
  embeddedObservationCaptureTimeoutMs,
  embeddedObservationSettleCapMs,
  EMBEDDED_OBSERVATION_CAPTURE_TIMEOUT_WARNING,
  EMBEDDED_OBSERVATION_SETTLE_POLL_MS,
  settleEmbeddedObservation,
} from "../../src/server/embeddedObservationSettle";
import { logger } from "../../src/utils/logger";
import { FakeTimer } from "../fakes/FakeTimer";

/**
 * `settleMs` measures polling only, and the adopted observation's screenshot capture is
 * reported as `captureMs` under its own deadline (#19495). FakeTimer + fakes only.
 */

const POLLING_MS = 3 * EMBEDDED_OBSERVATION_SETTLE_POLL_MS;
const CAPTURE_TIMEOUT_MS = embeddedObservationCaptureTimeoutMs("android");

function observation(updatedAt: number, observationId: string): ObserveResult {
  return {
    updatedAt,
    observationId,
    deviceId: "emulator-5554",
    screenshotCaptureAttempted: true,
    screenSize: { width: 1080, height: 1920 },
    systemInsets: { top: 0, bottom: 0, left: 0, right: 0 },
    activeWindow: { appId: "com.example", activityName: ".Main", layoutSeqSum: 1 },
    viewHierarchy: {
      packageName: "com.example",
      hierarchy: { node: { class: "android.widget.TextView", text: "hello" } },
      updatedAt,
    },
  } as ObserveResult;
}

type Capture = (observation: ObserveResult, signal?: AbortSignal) => Promise<void>;

/** A settle delegate that spends `POLLING_MS` of fake time polling, then settles. */
function settleWith(timer: FakeTimer, capture: Capture): SettleObserve {
  return {
    async execute(): Promise<SettleResult> {
      await timer.sleep(POLLING_MS);
      return {
        observation: observation(20, "settled"),
        settled: true,
        polls: 3,
        waitMs: POLLING_MS,
        terminalReason: "settled",
      };
    },
    captureScreenshot: capture,
  };
}

/** Per-device capture queue: each capture starts only after the one before it ended. */
class SerialCaptureQueue {
  private tail: Promise<unknown> = Promise.resolve();

  enqueue(run: Capture): Capture {
    return (target, signal) => {
      const started = this.tail.then(() => run(target, signal));
      this.tail = started.catch(() => {});
      return started;
    };
  }
}

const neverResolves: Capture = () => new Promise(() => {});

function run(timer: FakeTimer, capture: Capture): ReturnType<typeof settleEmbeddedObservation> {
  return settleEmbeddedObservation({
    actionClass: "navigation",
    observation: observation(10, "action"),
    settleObserve: settleWith(timer, capture),
    platform: "android",
    timer,
  });
}

describe("embedded settle capture timing (#19495)", () => {
  test("settleMs excludes a slow capture, which captureMs reports", async () => {
    const timer = new FakeTimer();
    timer.enableAutoAdvance();
    const slowMs = CAPTURE_TIMEOUT_MS - 500;
    const result = await run(timer, async () => {
      await timer.sleep(slowMs);
    });
    expect(result.settled).toBe(true);
    expect(result.settleMs).toBe(POLLING_MS);
    expect(result.captureMs).toBe(slowMs);
    expect(result.observation.freshness?.warning).toBeUndefined();
  });

  test("a capture that outlasts the deadline is cut off and reported at the deadline", async () => {
    const timer = new FakeTimer();
    timer.enableAutoAdvance();
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const result = await run(timer, async () => {
        await timer.sleep(10_000);
      });
      expect(result.settleMs).toBe(POLLING_MS);
      expect(result.captureMs).toBe(CAPTURE_TIMEOUT_MS);
    } finally {
      warn.mockRestore();
    }
  });

  test("a stalled capture returns within the deadline, settled, with a warning", async () => {
    const timer = new FakeTimer();
    timer.enableAutoAdvance();
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const result = await run(timer, neverResolves);
      expect(result.settled).toBe(true);
      expect(result.observation.observationId).toBe("settled");
      expect(result.observation.screenshotPath).toBeUndefined();
      expect(result.settleMs).toBe(POLLING_MS);
      expect(result.captureMs).toBe(CAPTURE_TIMEOUT_MS);
      expect(timer.now()).toBe(POLLING_MS + CAPTURE_TIMEOUT_MS);
      expect(result.observation.freshness?.warning).toContain(
        EMBEDDED_OBSERVATION_CAPTURE_TIMEOUT_WARNING,
      );
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test("a stalled capture is told to stop, and its late pixels are discarded", async () => {
    const timer = new FakeTimer();
    timer.enableAutoAdvance();
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    let handedSignal: AbortSignal | undefined;
    let finish: () => void = () => {};
    try {
      const result = await run(timer, (target, signal) => {
        handedSignal = signal;
        return new Promise<void>((resolve) => {
          finish = () => {
            target.screenshotPath = "/late.png";
            resolve();
          };
        });
      });
      expect(handedSignal?.aborted).toBe(true);
      finish();
      await Promise.resolve();
      expect(result.observation.screenshotPath).toBeUndefined();
    } finally {
      warn.mockRestore();
    }
  });

  test("a capture queued behind a stalled one still returns within its own deadline", async () => {
    const timer = new FakeTimer();
    timer.enableAutoAdvance();
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    const queue = new SerialCaptureQueue();
    let secondRan = false;
    try {
      void queue.enqueue(neverResolves)(observation(1, "stalled"));
      const result = await run(
        timer,
        queue.enqueue(async () => {
          secondRan = true;
        }),
      );
      expect(secondRan).toBe(false);
      expect(result.settled).toBe(true);
      expect(result.captureMs).toBe(CAPTURE_TIMEOUT_MS);
      expect(timer.now()).toBe(POLLING_MS + CAPTURE_TIMEOUT_MS);
      expect(result.observation.freshness?.warning).toContain(
        EMBEDDED_OBSERVATION_CAPTURE_TIMEOUT_WARNING,
      );
    } finally {
      warn.mockRestore();
    }
  });

  test("an action that took no screenshot reports no captureMs", async () => {
    const timer = new FakeTimer();
    timer.enableAutoAdvance();
    const action = { ...observation(10, "action"), screenshotCaptureAttempted: false };
    const result = await settleEmbeddedObservation({
      actionClass: "navigation",
      observation: action,
      settleObserve: settleWith(timer, neverResolves),
      timer,
    });
    expect(result.settled).toBe(true);
    expect(result.settleMs).toBe(POLLING_MS);
    expect(result.captureMs).toBeUndefined();
  });

  test("the deadline follows the platform: a slow iOS capture is kept where Android drops it", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const slowMs = embeddedObservationCaptureTimeoutMs("android") + 500;
      expect(embeddedObservationCaptureTimeoutMs("ios")).toBeGreaterThan(slowMs);
      for (const [platform, kept] of [
        ["android", false],
        ["ios", true],
      ] as const) {
        const timer = new FakeTimer();
        timer.enableAutoAdvance();
        const result = await settleEmbeddedObservation({
          actionClass: "navigation",
          observation: observation(10, "action"),
          settleObserve: settleWith(timer, async () => {
            await timer.sleep(slowMs);
          }),
          platform,
          timer,
        });
        expect(result.observation.freshness?.warning === undefined).toBe(kept);
        expect(result.captureMs).toBe(
          kept ? slowMs : embeddedObservationCaptureTimeoutMs(platform),
        );
      }
    } finally {
      warn.mockRestore();
    }
  });

  test("an unknown platform gets the larger budget, and Android leaves room for the ADB fallback", () => {
    expect(embeddedObservationCaptureTimeoutMs()).toBe(embeddedObservationCaptureTimeoutMs("ios"));
    expect(embeddedObservationCaptureTimeoutMs("android")).toBeGreaterThanOrEqual(
      3000 + ANDROID_ADB_SCREENCAP_FALLBACK_BUDGET_MS,
    );
  });

  test("a stalled capture writes nothing onto the observation it already returned", async () => {
    const timer = new FakeTimer();
    timer.enableAutoAdvance();
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    let finish: () => void = () => {};
    try {
      const result = await run(timer, (target) => {
        target.screenshotPath = "/half-written.png";
        target.screenshotCapturedAt = "2026-12-01T00:00:00Z";
        return new Promise<void>((resolve) => {
          finish = () => {
            target.screenshotSource = "cached";
            resolve();
          };
        });
      });
      expect(result.observation.screenshotPath).toBeUndefined();
      expect(result.observation.screenshotCapturedAt).toBeUndefined();
      finish();
      await Promise.resolve();
      expect(result.observation.screenshotSource).toBeUndefined();
    } finally {
      warn.mockRestore();
    }
  });

  test("a cancelled request publishes no late pixels and logs the cancellation", async () => {
    const timer = new FakeTimer();
    timer.enableAutoAdvance();
    const debug = spyOn(logger, "debug").mockImplementation(() => {});
    const controller = new AbortController();
    try {
      const result = await settleEmbeddedObservation({
        actionClass: "navigation",
        observation: observation(10, "action"),
        settleObserve: settleWith(timer, async (target) => {
          void timer.sleep(100).then(() => controller.abort());
          await timer.sleep(1000);
          target.screenshotPath = "/late.png";
        }),
        platform: "android",
        signal: controller.signal,
        timer,
      });
      expect(result.observation.screenshotPath).toBeUndefined();
      expect(debug).toHaveBeenCalled();
      expect(timer.now()).toBe(POLLING_MS + 100);
    } finally {
      debug.mockRestore();
    }
  });
});

describe("embedded settle returns that skip adoption stay bounded (#19495)", () => {
  /** Run the settle gate inside a capture scope with the action's screenshot deferred and stalled. */
  function runPending(
    timer: FakeTimer,
    settleObserve: SettleObserve,
    action: ObserveResult,
  ): ReturnType<typeof settleEmbeddedObservation> {
    const queue = new SerialCaptureQueue();
    return runWithPostActionCaptureScope(undefined, async () => {
      // The screenshot job tracker queues this capture behind one that never ends.
      void queue.enqueue(neverResolves)(observation(1, "stalled"));
      deferTerminalScreenshot(action, queue.enqueue(neverResolves));
      return settleEmbeddedObservation({
        actionClass: "navigation",
        observation: action,
        settleObserve,
        platform: "android",
        timer,
      });
    });
  }

  test("a settle read that is not adopted reads settleMs before a queued capture, which is bounded", async () => {
    const timer = new FakeTimer();
    timer.enableAutoAdvance();
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const unusable: SettleObserve = {
        async execute(): Promise<SettleResult> {
          await timer.sleep(POLLING_MS);
          const bad = observation(20, "settled");
          bad.viewHierarchy = {
            hierarchy: { error: "unreadable" },
          } as ObserveResult["viewHierarchy"];
          return {
            observation: bad,
            settled: false,
            polls: 3,
            waitMs: POLLING_MS,
            terminalReason: "timeout",
          };
        },
      };
      const result = await runPending(timer, unusable, observation(10, "action"));
      expect(result.observation.observationId).toBe("action");
      expect(result.settleMs).toBe(POLLING_MS);
      expect(result.captureMs).toBe(CAPTURE_TIMEOUT_MS);
      expect(timer.now()).toBe(POLLING_MS + CAPTURE_TIMEOUT_MS);
      expect(result.observation.freshness?.warning).toContain(
        EMBEDDED_OBSERVATION_CAPTURE_TIMEOUT_WARNING,
      );
    } finally {
      warn.mockRestore();
    }
  });

  test("a settle read that times out reads settleMs before a queued capture, which is bounded", async () => {
    const timer = new FakeTimer();
    timer.enableAutoAdvance();
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const hangs: SettleObserve = { execute: () => new Promise<SettleResult>(() => {}) };
      const result = await runPending(timer, hangs, observation(10, "action"));
      const capMs = embeddedObservationSettleCapMs(EMBEDDED_OBSERVATION_SETTLE_TIMEOUT_MS);
      expect(result.settled).toBe(false);
      expect(result.settleMs).toBe(capMs);
      expect(result.captureMs).toBe(CAPTURE_TIMEOUT_MS);
      expect(timer.now()).toBe(capMs + CAPTURE_TIMEOUT_MS);
      expect(result.observation.freshness?.warning).toContain(
        EMBEDDED_OBSERVATION_CAPTURE_TIMEOUT_WARNING,
      );
    } finally {
      warn.mockRestore();
    }
  });

  test("a deferred capture that finishes in time still lands on the returned observation", async () => {
    const timer = new FakeTimer();
    timer.enableAutoAdvance();
    const hangs: SettleObserve = { execute: () => new Promise<SettleResult>(() => {}) };
    const action = observation(10, "action");
    const result = await runWithPostActionCaptureScope(undefined, async () => {
      deferTerminalScreenshot(action, async (target) => {
        await timer.sleep(200);
        target.screenshotPath = "/shot.png";
      });
      return settleEmbeddedObservation({
        actionClass: "navigation",
        observation: action,
        settleObserve: hangs,
        platform: "android",
        timer,
      });
    });
    expect(result.observation.screenshotPath).toBe("/shot.png");
    expect(result.captureMs).toBe(200);
    expect(result.observation.freshness?.warning).toBeUndefined();
  });
});
