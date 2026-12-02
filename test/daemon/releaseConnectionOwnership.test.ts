import { deliverDaemonHeartbeat } from "../helpers/daemonHeartbeatHandler";
import { makePool } from "../helpers/makePool";
import { afterEach, describe, expect, test } from "bun:test";
import {
  handleDaemonRequest,
  type DaemonStateAccess,
} from "../../src/daemon/daemonRequestHandlers";
import { DevicePool } from "../../src/daemon/devicePool";
import {
  OWNER_DISCONNECT_GRACE_MS,
  OWNER_DISCONNECTED_RELEASE_REASON,
} from "../../src/daemon/ownerDisconnectRelease";
import { SessionManager } from "../../src/daemon/sessionManager";
import {
  CLI_SESSION_LIVENESS_POLICY,
  DAEMON_RELEASE_CONNECTION_OWNERSHIP_METHOD,
} from "../../src/daemon/wire/constants";
import type { BootedDevice } from "../../src/models";
import { FakeDeviceManager } from "../fakes/FakeDeviceManager";
import { FakeDeviceSessionPersistence } from "../fakes/FakeDeviceSessionPersistence";
import { FakeTimer } from "../fakes/FakeTimer";
import { createFakeDaemonState } from "./helpers/inputSocketHarness";
import { drainMicrotasks, drainUntil, FAKE_TIMER_QUIET_TURNS } from "../helpers/fakeTimerStepping";

// #19492: a stdio proxy that adopted a CLI-minted session fenced it on its own idle clock
// (replay-lease-expired), but the daemon kept the proxy's connection as the session's owner, so the
// CLI that minted it (and anyone else) was refused as foreign until the CLI idle deadline.

const DEVICE: BootedDevice = { name: "Pixel 8", platform: "android", deviceId: "emulator-5554" };
const SESSION = "cli-session";
const CLI_CONNECTION = "cli-connection";
const PROXY_CONNECTION = "proxy-connection";
const NEXT_CLI_CONNECTION = "next-cli-connection";
const CLI_IDLE_TIMEOUT_MS = 900_000;

describe("daemon/releaseConnectionOwnership (#19492)", () => {
  let timer: FakeTimer;
  let sessionManager: SessionManager;
  let devicePool: DevicePool;
  let releaseReasons: string[];

  async function arrangeHarness(): Promise<void> {
    timer = new FakeTimer();
    sessionManager = new SessionManager(timer, new FakeDeviceSessionPersistence());
    releaseReasons = [];
    sessionManager.onSessionRelease((_sessionId, _deviceId, reason) => {
      releaseReasons.push(reason);
    });
    const deviceManager = new FakeDeviceManager();
    deviceManager.bootedDevices = [DEVICE];
    devicePool = makePool(sessionManager, "release-connection-ownership-daemon", {
      timer,
      deviceManager,
    });
    await devicePool.initializeWithDevices([DEVICE]);
    await devicePool.bindOrReuseDeviceSession({
      sessionId: SESSION,
      deviceId: DEVICE.deviceId,
      platform: "android",
      allowSessionRebind: false,
      mcpSessionId: CLI_CONNECTION,
    });
  }

  function arranged(name: string, fn: () => void | Promise<void>): void {
    test(name, async () => {
      await arrangeHarness();
      await fn();
    });
  }

  afterEach(() => {
    sessionManager.stopCleanupTimer();
  });

  /** The one-shot CLI declares its session CLI-owned and exits; a proxy then names it. */
  async function proxyAdoptsCliSession(): Promise<void> {
    await deliverDaemonHeartbeat(sessionManager, SESSION, {
      livenessPolicy: CLI_SESSION_LIVENESS_POLICY,
      idleTimeoutMs: CLI_IDLE_TIMEOUT_MS,
    });
    devicePool.releaseMcpSessionBindings(CLI_CONNECTION);
    await devicePool.restoreOwnedDeviceSessionsForMcpSession([SESSION], PROXY_CONNECTION);
  }

  async function releaseOwnership(
    socketSessionId: string | undefined,
    sessionId = SESSION,
  ): Promise<{ success: boolean; result?: unknown }> {
    const state: DaemonStateAccess = {
      ...createFakeDaemonState(),
      isInitialized: () => true,
      getSessionManager: () => sessionManager,
      getDevicePool: () => devicePool,
    };
    return await handleDaemonRequest(
      {
        id: "release",
        type: "daemon_request",
        method: DAEMON_RELEASE_CONNECTION_OWNERSHIP_METHOD,
        params: { sessionId },
      },
      state,
      { context: socketSessionId === undefined ? {} : { socketSessionId } },
    );
  }

  arranged(
    "the proxy's release frees a CLI session for its CLI without ending the session",
    async () => {
      await proxyAdoptsCliSession();
      expect(devicePool.isSessionOwnedByOtherConnection(SESSION, NEXT_CLI_CONNECTION)).toBe(true);

      const response = await releaseOwnership(PROXY_CONNECTION);

      expect(response).toEqual({ success: true, result: { sessionId: SESSION, released: true } });
      expect(devicePool.isSessionOwnedByOtherConnection(SESSION, NEXT_CLI_CONNECTION)).toBe(false);
      expect(devicePool.isSessionOwnedByConnection(SESSION, PROXY_CONNECTION)).toBe(false);
      // The CLI-idle policy governs the session, not the proxy's departure.
      timer.advanceTime(OWNER_DISCONNECT_GRACE_MS * 2);
      await drainMicrotasks(FAKE_TIMER_QUIET_TURNS);
      expect(sessionManager.hasSession(SESSION)).toBe(true);
      expect(devicePool.getDevice(DEVICE.deviceId)?.sessionId).toBe(SESSION);
      expect(releaseReasons).toEqual([]);
      // The CLI's next invocation takes the session back as its own.
      await devicePool.restoreOwnedDeviceSessionsForMcpSession([SESSION], NEXT_CLI_CONNECTION);
      expect(devicePool.isSessionOwnedByConnection(SESSION, NEXT_CLI_CONNECTION)).toBe(true);
    },
  );

  arranged("another connection cannot release the proxy's ownership", async () => {
    await proxyAdoptsCliSession();

    const response = await releaseOwnership(NEXT_CLI_CONNECTION);

    expect(response).toEqual({ success: true, result: { sessionId: SESSION, released: false } });
    expect(devicePool.isSessionOwnedByOtherConnection(SESSION, NEXT_CLI_CONNECTION)).toBe(true);
  });

  arranged("a request with no socket connection is refused and changes nothing", async () => {
    await proxyAdoptsCliSession();

    const response = await releaseOwnership(undefined);

    expect(response.success).toBe(false);
    expect(devicePool.isSessionOwnedByOtherConnection(SESSION, NEXT_CLI_CONNECTION)).toBe(true);
  });

  arranged("a heartbeat session gets the owner-disconnect grace, as a closed socket", async () => {
    const response = await releaseOwnership(CLI_CONNECTION);

    expect(response).toEqual({ success: true, result: { sessionId: SESSION, released: true } });
    timer.advanceTime(OWNER_DISCONNECT_GRACE_MS);
    await drainUntil(() => devicePool.getDevice(DEVICE.deviceId)?.sessionId === null, {
      description: "the released owner's device to return to the pool",
    });
    expect(releaseReasons).toEqual([OWNER_DISCONNECTED_RELEASE_REASON]);
  });
});
