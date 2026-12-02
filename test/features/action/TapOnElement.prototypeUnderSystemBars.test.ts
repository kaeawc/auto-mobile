import { runBlockWith } from "../../helpers/observedInteractionStub";
import { recordObservationRead } from "../../../src/features/observe/observationReadScope";
import { afterEach, describe, expect, mock, spyOn, test, beforeEach } from "bun:test";
import { CTRL_PROXY_PACKAGE } from "../../../src/ctrlProxy/constants";
import { TapOnElement } from "../../../src/features/action/TapOnElement";
import { AndroidCtrlProxyClient } from "../../../src/features/observe/android";
import type { ObservationInsets } from "../../../src/models/ObservationInsets";
import { FakeAccessibilityDetector } from "../../fakes/FakeAccessibilityDetector";
import { FakeAdbExecutor } from "../../fakes/FakeAdbExecutor";
import { FakeCtrlProxy } from "../../fakes/FakeCtrlProxy";
import { FakeTimer } from "../../fakes/FakeTimer";
import { androidControlObservation } from "../../helpers/androidDisabledControlCapture";

let clientSpy: ReturnType<typeof spyOn<typeof AndroidCtrlProxyClient, "getInstance">>;
beforeEach(() => {
  clientSpy = spyOn(AndroidCtrlProxyClient, "getInstance");
});

// The captured control is tapped at (517, 1479). Raising the status bar inset above that
// point stands in for a control drawn under the bar (#10086).
const screen = { left: 0, top: 0, right: 1080, bottom: 2400 };

function barInsets(visibleTop: number, stableTop: number = visibleTop): ObservationInsets {
  return {
    available: true,
    source: "android-window-metrics",
    units: "physical-pixels",
    systemBars: {
      visible: { top: visibleTop, bottom: 63, left: 0, right: 0 },
      stable: { top: stableTop, bottom: 63, left: 0, right: 0 },
    },
  };
}

/** Insets with a bottom bar of `bottom` px; `tappableBottom` is how much of it takes touches. */
function bottomBarInsets(bottom: number, tappableBottom?: number): ObservationInsets {
  return {
    available: true,
    source: "android-window-metrics",
    units: "physical-pixels",
    systemBars: {
      visible: { top: 0, bottom, left: 0, right: 0 },
      stable: { top: 136, bottom, left: 0, right: 0 },
    },
    ...(tappableBottom === undefined
      ? {}
      : { tappableElement: { top: 136, bottom: tappableBottom, left: 0, right: 0 } }),
  };
}

interface Scenario {
  /** The captured control is rendered by the prototype window (otherwise by the app). */
  prototypeOwnsControl: boolean;
  /** Another window that renders the captured control instead of the main (app) tree. */
  ownerWindow?: { type: number; packageName: string };
  /** An own prototype window is on screen at all. */
  prototypeShown?: boolean;
  /** Typed insets; omitted means the capture carries no per-bar visibility. */
  insets?: ObservationInsets;
  /** The gesture-merged stable alias the host has always kept. */
  legacyTop: number;
}

function createCommand(scenario: Scenario) {
  const observation = androidControlObservation("enabled");
  const hierarchy = observation.viewHierarchy;
  if (!hierarchy) {
    throw new Error("Expected converted captured hierarchy");
  }
  hierarchy.screenWidth = 1080;
  hierarchy.screenHeight = 2400;
  hierarchy.systemInsets = {
    top: scenario.legacyTop,
    bottom: scenario.insets?.systemBars?.visible.bottom ?? 63,
    left: 0,
    right: 0,
  };
  hierarchy.insets = scenario.insets;
  const shown = scenario.prototypeShown ?? scenario.prototypeOwnsControl;
  const capturedRoot = hierarchy.hierarchy.node;
  hierarchy.windows = shown
    ? [
        {
          id: 2,
          type: 4,
          packageName: CTRL_PROXY_PACKAGE,
          bounds: screen,
          ...(scenario.prototypeOwnsControl ? { hierarchy: capturedRoot } : {}),
        },
      ]
    : [];
  if (scenario.ownerWindow) {
    hierarchy.windows.push({
      id: 3,
      ...scenario.ownerWindow,
      bounds: screen,
      hierarchy: capturedRoot,
    });
    hierarchy.hierarchy = {};
  }
  if (scenario.prototypeOwnsControl) {
    // The prototype window renders the control; the main (app) tree no longer does.
    hierarchy.hierarchy = {};
  }
  const timer = new FakeTimer();
  timer.enableAutoAdvance();
  const service = new FakeCtrlProxy(timer);
  clientSpy.mockReturnValue(service);
  const detector = new FakeAccessibilityDetector();
  detector.setDefaultResult(false);
  const command = new TapOnElement(
    { name: "Fake Android", deviceId: "fake-android", platform: "android" },
    new FakeAdbExecutor(),
    {
      timer,
      accessibilityDetector: detector,
      selectionStateTracker: { prepare: async () => null, finalize: async () => [] },
    },
  );
  command.observedInteraction = runBlockWith(() => recordObservationRead(observation));
  return { command, service };
}

afterEach(() => {
  mock.restore();
});

describe("Android tapOn under a system bar while an AutoMobile prototype is shown (#10086)", () => {
  test("fails instead of reporting a tap the prototype control cannot receive", async () => {
    const { command, service } = createCommand({
      prototypeOwnsControl: true,
      insets: barInsets(2000),
      legacyTop: 2000,
    });
    const result = await command.execute({ action: "tap", text: "Disabled" });
    expect(result.success).toBe(false);
    expect(result.error).toContain("under the status bar");
    expect(result.error).toContain("safeAreaPadding");
    expect(service.getTapHistory()).toEqual([]);
  });

  test("a control that is not the prototype's never gets the prototype refusal, whatever the prototype covers", async () => {
    const { command, service } = createCommand({
      prototypeOwnsControl: false,
      prototypeShown: true,
      insets: barInsets(2000),
      legacyTop: 2000,
    });
    const result = await command.execute({ action: "tap", text: "Disabled" });
    expect(result.success).toBe(false);
    expect(result.error).toContain("covered by the status bar");
    expect(result.error).not.toContain("safeAreaPadding");
    expect(service.getTapHistory()).toEqual([]);
  });

  test("a prototype control inside the safe area taps normally", async () => {
    const { command, service } = createCommand({
      prototypeOwnsControl: true,
      insets: barInsets(136),
      legacyTop: 168,
    });
    const result = await command.execute({ action: "tap", text: "Disabled" });
    expect(result.success).toBe(true);
    expect(result.warnings).toBeUndefined();
    expect(service.getTapHistory()).toEqual([{ x: 517, y: 1479, duration: 10 }]);
  });

  test("hidden bars do not refuse: only the visible insets count, not the stable ones", async () => {
    const { command, service } = createCommand({
      prototypeOwnsControl: true,
      insets: barInsets(0, 2000),
      legacyTop: 2000,
    });
    const result = await command.execute({ action: "tap", text: "Disabled" });
    expect(result.success).toBe(true);
    expect(service.getTapHistory()).toEqual([{ x: 517, y: 1479, duration: 10 }]);
  });

  test("without per-bar visibility the tap proceeds with a warning instead of a refusal", async () => {
    const { command, service } = createCommand({ prototypeOwnsControl: true, legacyTop: 2000 });
    const result = await command.execute({ action: "tap", text: "Disabled" });
    expect(result.success).toBe(true);
    expect(result.warnings?.join(" ")).toContain("does not say whether the bars are showing");
    expect(service.getTapHistory()).toEqual([{ x: 517, y: 1479, duration: 10 }]);
  });

  test("a control partly under the bar is tapped in its reachable part", async () => {
    // The bar ends inside the control, below its centre.
    const probe = createCommand({
      prototypeOwnsControl: true,
      insets: barInsets(136),
      legacyTop: 136,
    });
    const bounds = (await probe.command.execute({ action: "tap", text: "Disabled" })).element
      ?.bounds;
    if (!bounds) {
      throw new Error("Expected the captured control bounds");
    }
    const barEnd = bounds.bottom - 5;
    mock.restore();
    clientSpy = spyOn(AndroidCtrlProxyClient, "getInstance");

    const { command, service } = createCommand({
      prototypeOwnsControl: true,
      insets: barInsets(barEnd),
      legacyTop: barEnd,
    });
    const result = await command.execute({ action: "tap", text: "Disabled" });
    expect(result.success).toBe(true);
    expect(service.getTapHistory()).toEqual([
      { x: 517, y: Math.floor((barEnd + bounds.bottom) / 2), duration: 10 },
    ]);
  });

  test("a control wholly inside the gesture navigation bar is tapped, a three-button bar refuses it (#10156)", async () => {
    const probe = createCommand({
      prototypeOwnsControl: true,
      insets: barInsets(136),
      legacyTop: 136,
    });
    const bounds = (await probe.command.execute({ action: "tap", text: "Disabled" })).element
      ?.bounds;
    if (!bounds) {
      throw new Error("Expected the captured control bounds");
    }
    mock.restore();
    clientSpy = spyOn(AndroidCtrlProxyClient, "getInstance");
    // A bottom bar tall enough to cover the whole control.
    const barHeight = 2400 - bounds.top + 1;

    const gesture = createCommand({
      prototypeOwnsControl: true,
      insets: bottomBarInsets(barHeight, 0),
      legacyTop: 0,
    });
    const tapped = await gesture.command.execute({ action: "tap", text: "Disabled" });
    expect(tapped.success).toBe(true);
    expect(tapped.warnings?.join(" ")).toContain("gesture navigation bar");
    expect(gesture.service.getTapHistory()).toEqual([{ x: 517, y: 1479, duration: 10 }]);
    mock.restore();
    clientSpy = spyOn(AndroidCtrlProxyClient, "getInstance");

    const buttons = createCommand({
      prototypeOwnsControl: true,
      insets: bottomBarInsets(barHeight, barHeight),
      legacyTop: 0,
    });
    const refused = await buttons.command.execute({ action: "tap", text: "Disabled" });
    expect(refused.success).toBe(false);
    expect(refused.error).toContain("under the navigation bar");
    expect(buttons.service.getTapHistory()).toEqual([]);
  });
});

// The captured control spans y 1416-1542, its matched label y 1455-1504; both centre on (517, 1479).
describe("Android tapOn on an app control under a system bar (#18901)", () => {
  async function tap(scenario: Omit<Scenario, "prototypeOwnsControl">) {
    const { command, service } = createCommand({ prototypeOwnsControl: false, ...scenario });
    const result = await command.execute({ action: "tap", text: "Disabled" });
    return { result, taps: service.getTapHistory() };
  }

  test("a control wholly under the visible status bar fails instead of reporting a tap the bar takes", async () => {
    const { result, taps } = await tap({ insets: barInsets(2000), legacyTop: 2000 });
    expect(result.success).toBe(false);
    expect(result.error).toContain("covered by the status bar");
    expect(result.error).toContain("insets");
    expect(taps).toEqual([]);
  });

  test("a control partly under the status bar is tapped in its reachable part", async () => {
    const { result, taps } = await tap({ insets: barInsets(1490), legacyTop: 1490 });
    expect(result.success).toBe(true);
    expect(result.warnings).toBeUndefined();
    // The point moves into the part of the matched label (y 1455-1504) below the bar.
    expect(taps).toEqual([{ x: 517, y: Math.floor((1490 + 1504) / 2), duration: 10 }]);
  });

  test("a control below the status bar taps at its centre", async () => {
    const { result, taps } = await tap({ insets: barInsets(136), legacyTop: 136 });
    expect(result.success).toBe(true);
    expect(result.warnings).toBeUndefined();
    expect(taps).toEqual([{ x: 517, y: 1479, duration: 10 }]);
  });

  test("a hidden status bar does not count, only the visible insets do", async () => {
    const { result, taps } = await tap({ insets: barInsets(0, 2000), legacyTop: 2000 });
    expect(result.success).toBe(true);
    expect(taps).toEqual([{ x: 517, y: 1479, duration: 10 }]);
  });

  test("without window-metrics insets the tap is unchanged", async () => {
    const legacy = await tap({ legacyTop: 2000 });
    expect(legacy.result.success).toBe(true);
    expect(legacy.result.warnings).toBeUndefined();
    expect(legacy.taps).toEqual([{ x: 517, y: 1479, duration: 10 }]);
    mock.restore();
    clientSpy = spyOn(AndroidCtrlProxyClient, "getInstance");

    // API 24-29 report resource dimensions, which cannot say whether the bar is showing.
    const fallback = await tap({
      insets: { ...barInsets(2000), source: "android-resource-fallback" },
      legacyTop: 2000,
    });
    expect(fallback.result.success).toBe(true);
    expect(fallback.taps).toEqual([{ x: 517, y: 1479, duration: 10 }]);
  });

  test("a control in a SystemUI window is never judged against the bars", async () => {
    const { result, taps } = await tap({
      ownerWindow: { type: 3, packageName: "com.android.systemui" },
      insets: barInsets(2000),
      legacyTop: 2000,
    });
    expect(result.success).toBe(true);
    expect(taps).toEqual([{ x: 517, y: 1479, duration: 10 }]);
  });

  test("a control in another app's application window is judged", async () => {
    const { result, taps } = await tap({
      ownerWindow: { type: 1, packageName: "com.example.dialog" },
      insets: barInsets(2000),
      legacyTop: 2000,
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("covered by the status bar");
    expect(taps).toEqual([]);
  });

  test("a three-button navigation bar over the whole control refuses it; the gesture bar does not", async () => {
    // A bottom bar tall enough to cover the whole control.
    const barHeight = 2400 - 1416 + 1;
    const buttons = await tap({ insets: bottomBarInsets(barHeight, barHeight), legacyTop: 0 });
    expect(buttons.result.success).toBe(false);
    expect(buttons.result.error).toContain("covered by the navigation bar");
    expect(buttons.taps).toEqual([]);
    mock.restore();
    clientSpy = spyOn(AndroidCtrlProxyClient, "getInstance");

    const gesture = await tap({ insets: bottomBarInsets(barHeight, 0), legacyTop: 0 });
    expect(gesture.result.success).toBe(true);
    expect(gesture.result.warnings).toBeUndefined();
    expect(gesture.taps).toEqual([{ x: 517, y: 1479, duration: 10 }]);
  });
});
