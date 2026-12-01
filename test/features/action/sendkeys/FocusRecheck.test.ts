import { describe, expect, test } from "bun:test";
import type { ObserveResult } from "../../../../src/models";
import { buildObserveResult } from "../../../helpers/observeFixture";
import { FakeTimer } from "../../../fakes/FakeTimer";
import { android, createSendKeysHarness } from "../SendKeysTestHarness";
import {
  DefaultSendKeysCommandExecutor,
  type SendKeysCommand,
  type SendKeysObserver,
} from "../../../../src/features/action/SendKeys";
import { CommandRunner } from "../../../../src/features/action/sendkeys/CommandRunner";
import { TargetState } from "../../../../src/features/action/sendkeys/TargetState";
import { isSemanticKey } from "../../../../src/features/action/sendkeys/SendKeysSupport";
import {
  FOCUS_RECHECK_INTERVAL_MS,
  FOCUS_RECHECK_WINDOW_MS,
  PasswordRouting,
  focusHierarchyQuality,
} from "../../../../src/features/action/sendkeys/PasswordRouting";
import {
  ANDROID_TYPE_FOCUSED_INPUT_ERROR,
  NoFocusedEditableError,
  noFocusedEditableMessage,
} from "../../../../src/features/action/sendkeys/AndroidTypingConstants";

const COMPOSER = "com.example.chat:id/composer";

/** One read of a chat composer; `focused: false` is the moment a re-rendering editor drops focus. */
function composer(
  focused: boolean,
  {
    id = COMPOSER,
    freshness,
    text = "Case ",
  }: { id?: string; freshness?: ObserveResult["freshness"]; text?: string } = {},
): ObserveResult {
  return buildObserveResult({
    screenSize: { width: 1080, height: 1920 },
    systemInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    updatedAt: 1,
    viewHierarchy: {
      hierarchy: {
        node: {
          $: {
            "resource-id": id,
            class: "android.widget.EditText",
            bounds: "[0,1500][1080,1700]",
            focused: String(focused),
            text,
          },
        },
      },
    },
    ...(freshness ? { freshness } : {}),
  });
}

/** A PasswordRouting over a scripted observer; the last scripted read repeats. */
function routing(reads: ObserveResult[]) {
  const timer = new FakeTimer();
  timer.enableAutoAdvance();
  const readAt: number[] = [];
  const router = new PasswordRouting({
    platform: () => "android",
    isAndroidXr: async () => false,
    observer: {
      execute: async () => {
        readAt.push(timer.now());
        return reads.length > 1 ? reads.shift()! : reads[0]!;
      },
    },
    targetLayer: () => undefined,
    resolveMode: () => "ime",
    supportsImePasswordCommit: async () => true,
    getEventAllKeyEventPlan: async () => null,
    hasFocusedPasswordField: () => false,
    timer,
  });
  return { router, timer, readAt };
}

async function rejection(promise: Promise<unknown>): Promise<NoFocusedEditableError> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  if (!(error instanceof NoFocusedEditableError)) {
    throw new Error(`expected NoFocusedEditableError, got ${String(error)}`);
  }
  return error;
}

describe("focus pre-check after a same-call commit (#19496)", () => {
  test("re-reads through a transient focus drop and proceeds", async () => {
    const h = routing([composer(true), composer(false), composer(false), composer(true)]);
    await h.router.resolveAutoPasswordMode("auto", "insert");
    const mode = await h.router.resolveAutoPasswordMode("auto", "insert", {
      afterSameCallCommit: true,
    });
    expect(mode).toMatchObject({ mode: "ime", focusedInputVerified: true });
    // One read for the first command, then three for the second: two misses and the hit.
    expect(h.readAt).toEqual([0, 0, 100, 200]);
  });

  test("without a previous commit in the call it fails on the first read", async () => {
    const h = routing([composer(false)]);
    const error = await rejection(h.router.resolveAutoPasswordMode("auto", "insert"));
    expect(h.readAt).toEqual([0]);
    expect(h.timer.getSleepHistory()).toEqual([]);
    expect(error.evidence).toEqual({ hierarchy: { kind: "fresh" }, reads: 1, recheckMs: 0 });
    expect(error.message).toBe(
      `${ANDROID_TYPE_FOCUSED_INPUT_ERROR} A fresh, complete view hierarchy showed no focused editable field.`,
    );
  });

  test("stops rechecking inside the window when focus never returns", async () => {
    const h = routing([composer(true), composer(false)]);
    await h.router.resolveAutoPasswordMode("auto", "insert");
    const error = await rejection(
      h.router.resolveAutoPasswordMode("auto", "insert", { afterSameCallCommit: true }),
    );
    expect(h.readAt.slice(1)).toEqual([0, 100, 200, 300, 400, 500]);
    expect(Math.max(...h.readAt)).toBeLessThanOrEqual(FOCUS_RECHECK_WINDOW_MS);
    expect(h.timer.getSleepHistory().every((ms) => ms === FOCUS_RECHECK_INTERVAL_MS)).toBe(true);
    expect(error.evidence).toEqual({
      hierarchy: { kind: "fresh" },
      reads: 6,
      recheckMs: 500,
      previousField: "present",
    });
    expect(error.message).toContain("after 6 reads over 500 ms");
    expect(error.message).toContain("is on screen but not focused");
  });

  test("names a previous field that left the hierarchy", async () => {
    const h = routing([composer(true), composer(false, { id: "com.example.chat:id/search" })]);
    await h.router.resolveAutoPasswordMode("auto", "insert");
    const error = await rejection(
      h.router.resolveAutoPasswordMode("auto", "insert", { afterSameCallCommit: true }),
    );
    expect(error.evidence?.previousField).toBe("missing");
    expect(error.message).toContain("no longer in the hierarchy");
  });

  test("replace never waits: it dispatches without a focused field", async () => {
    const h = routing([composer(false)]);
    const mode = await h.router.resolveAutoPasswordMode("auto", "replace", {
      afterSameCallCommit: true,
    });
    expect(mode).toMatchObject({ focusedInputVerified: false });
    expect(h.readAt).toEqual([0]);
  });
});

describe("the no-focus error says whether the hierarchy could be trusted (#19496)", () => {
  test("a stale observation is reported as degraded, not as lost focus", async () => {
    const stale = composer(false, {
      freshness: { isFresh: false, category: "cache_age", warning: "served from cache" },
    });
    expect(focusHierarchyQuality(stale)).toEqual({
      kind: "degraded",
      reason: "cache_age: served from cache",
    });
    const error = await rejection(
      routing([stale]).router.resolveAutoPasswordMode("auto", "insert"),
    );
    expect(error.message.startsWith(ANDROID_TYPE_FOCUSED_INPUT_ERROR)).toBe(true);
    expect(error.message).toContain(
      "the view hierarchy was stale or degraded (cache_age: served from cache)",
    );
    expect(error.message).toContain("observe again before refocusing");
  });

  test("a missing hierarchy is degraded and carries the unavailable reason", () => {
    const missing = buildObserveResult({
      screenSize: { width: 1080, height: 1920 },
      systemInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      updatedAt: 1,
      freshness: { isFresh: false, unavailableReason: "request_timed_out" },
    });
    expect(focusHierarchyQuality(missing)).toEqual({
      kind: "degraded",
      reason: "no view hierarchy was returned: request_timed_out",
    });
  });

  test("a fresh observation is trusted", () => {
    expect(focusHierarchyQuality(composer(false, { freshness: { isFresh: true } }))).toEqual({
      kind: "fresh",
    });
    expect(noFocusedEditableMessage()).toBe(ANDROID_TYPE_FOCUSED_INPUT_ERROR);
  });
});

describe("sendKeys passes the same-call commit to the next type command (#19496)", () => {
  /** A composer that drops focus for `dropMs` after each commit ending in a space. */
  function chat(dropMs: number) {
    const timer = new FakeTimer();
    timer.enableAutoAdvance();
    let unfocusedUntil = -1;
    let text = "";
    const observer: SendKeysObserver = {
      execute: async () => composer(timer.now() >= unfocusedUntil, { text }),
    };
    const h = createSendKeysHarness(android, observer, timer);
    const committed: string[] = [];
    h.client.commitViaIme = async (committedText) => {
      committed.push(committedText);
      text += committedText;
      if (committedText.endsWith(" ")) {
        unfocusedUntil = timer.now() + dropMs;
      }
      return { success: true };
    };
    const executor = new DefaultSendKeysCommandExecutor(android, h.adbFactory, observer, {
      pendingImeRestores: h.pendingImeRestores,
      timer,
      textClient: h.client,
    });
    const runner = new CommandRunner({
      device: android,
      adbFactory: h.adbFactory,
      executor,
      timer,
      target: new TargetState(),
      isSemanticKey,
      prototypeTextTarget: {
        read: async () => ({ kind: "unverifiable", reason: "not a prototype" }),
      },
    });
    const run = (commands: SendKeysCommand[]) => runner.executeCommands(commands);
    return { run, committed };
  }

  test("the second type command survives a 250 ms focus drop", async () => {
    const h = chat(250);
    const result = await h.run([
      { action: "type", text: "Case " },
      { action: "type", text: "2" },
    ]);
    expect(result.failure).toBeUndefined();
    expect(h.committed).toEqual(["Case ", "2"]);
  });

  test("a first command with no focus fails without rechecking", async () => {
    const h = chat(250);
    await h.run([{ action: "type", text: "Case " }]);
    const result = await h.run([{ action: "type", text: "2" }]);
    expect(result.results[0]).toMatchObject({ success: false, errorCode: "NO_FOCUSED_EDITABLE" });
    expect(result.results[0]?.error).toContain("A fresh, complete view hierarchy");
    expect(result.results[0]?.error).not.toContain("reads over");
    expect(h.committed).toEqual(["Case "]);
  });
});
