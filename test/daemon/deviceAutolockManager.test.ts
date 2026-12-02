import { describe, expect, test } from "bun:test";
import {
  DeviceAutolockManager,
  type DeviceAutolockPoolPort,
} from "../../src/daemon/deviceAutolockManager";
import type { PooledDevice, SessionAssignmentSnapshot } from "../../src/daemon/devicePool";
import { SessionManager } from "../../src/daemon/sessionManager";
import { CountingIdGenerator } from "../../src/utils/IdGenerator";
import { FakeTimer } from "../fakes/FakeTimer";
import { FakeDeviceSessionPersistence } from "../fakes/FakeDeviceSessionPersistence";
import type { DeviceSessionRepository } from "../../src/db/deviceSessionRepository";
import { patchDeviceBinding } from "../helpers/patchDeviceBinding";

function harness(env = { AUTOMOBILE_DEVICE_POOL_AUTOLOCK: "1" }) {
  const timer = new FakeTimer();
  const sessions = new SessionManager(timer, new FakeDeviceSessionPersistence());
  const device: PooledDevice = {
    id: "emulator-5554",
    name: "Pixel",
    platform: "android",
    sessionId: null,
    status: "idle",
    lastUsedAt: 0,
    assignmentCount: 0,
    errorCount: 0,
    incarnation: 1,
  };
  const devices = new Map([[device.id, device]]);
  const events: string[] = [];
  const quarantined = new Set<string>();
  let deviceManager = { getBootedDevices: async () => [] };
  let daemonSessionId = "daemon-test";
  let persist: DeviceSessionRepository["markAutolockSession"] = async () => {
    events.push("persist");
  };
  const port: DeviceAutolockPoolPort = {
    getSessionManager: () => sessions,
    getDaemonSessionId: () => daemonSessionId,
    getDevice: (id) => devices.get(id),
    withAssignmentLock: async (operation) => {
      events.push("lock");
      const result = await operation();
      events.push("unlock");
      return result;
    },
    withTargetDeviceDiscovery: async ({ operation, deviceId }) => {
      for (let attempt = 0; attempt < 4; attempt++) {
        const capturedEntry = devices.get(deviceId);
        const bootedDevices = capturedEntry ? undefined : await deviceManager.getBootedDevices();
        events.push("lock");
        const result = await operation({ capturedEntry, bootedDevices });
        events.push("unlock");
        if (result !== undefined) {
          return result;
        }
        events.push("retry");
      }
      throw new Error("Snapshot retries exhausted");
    },
    assertRuntimeIdentity: () => events.push("identity"),
    assertNotReservedForShutdown: () => events.push("shutdown-check"),
    assertNotReservedForOtherRehydration: () => undefined,
    recordSourceAndroidAvd: () => events.push("source"),
    notifyTargetDeviceReady: () => events.push("ready"),
    trackStartedDeviceProcess: async () => {
      events.push("process");
    },
    assertIdleDeviceAssignable: () => {
      events.push("idle-check");
    },
    validateOrReloadIdlePooledDevice: async ({ device: pooled }) => pooled,
    assertDeviceCleanupComplete: () => events.push("cleanup-check"),
    snapshotSessionAssignment: (pooled): SessionAssignmentSnapshot => ({
      sessionId: pooled.sessionId,
      status: pooled.status,
      lastUsedAt: pooled.lastUsedAt,
      assignmentCount: pooled.assignmentCount,
      errorCount: pooled.errorCount,
      autolockSessionId: pooled.autolockSessionId,
    }),
    nextLastUsedAt: () => timer.now() + 1,
    createSessionOrRestore: async (_pooled, _snapshot, create) => await create(),
    stableDeviceIdFor: (pooled) => pooled.name,
    recordBindOwnership: () => {
      events.push("ownership");
      return true;
    },
    restoreSessionAssignment: (pooled, snapshot) => {
      events.push("restore");
      Object.assign(pooled, snapshot);
    },
    isSessionAssignmentCurrent: (pooled, session) =>
      devices.get(pooled.id) === pooled && pooled.sessionId === session.sessionId,
    getPooledSessionIdentity: (pooled) =>
      pooled.sessionId ? (sessions.getSession(pooled.sessionId) ?? undefined) : undefined,
    getMcpSessionRecoveryDevice: () => undefined,
    isAdbServerResetQuarantined: (id) => quarantined.has(id),
    assertNotClaimedByForeignDaemon: async () => {},
    claimAcquiredDevice: async () => {},
  };
  const manager = new DeviceAutolockManager(
    port,
    {
      markAutolockSession: (id, input) => persist(id, input),
    },
    new CountingIdGenerator("autolock-test"),
    env,
  );
  return {
    manager,
    port,
    sessions,
    timer,
    device,
    devices,
    events,
    quarantined,
    setPersistence: (next: typeof persist) => {
      persist = next;
    },
    setDeviceManager: (next: typeof deviceManager) => {
      deviceManager = next;
    },
    setDaemonSessionId: (next: string) => {
      daemonSessionId = next;
    },
  };
}

describe("DeviceAutolockManager", () => {
  for (const retryAfterMs of [undefined, 250]) {
    test(`fresh-start holder refusal ${retryAfterMs === undefined ? "stays non-retryable when healthy" : "is retryable when leaving"}`, async () => {
      const h = harness();
      try {
        await h.sessions.createSession("holder", h.device.id, "android");
        patchDeviceBinding(h.device, { sessionId: "holder" });
        h.port.holderReleaseRemainingMs = (holder) => {
          expect(holder).toBe("holder");
          return retryAfterMs;
        };
        const refusal = await h.manager
          .autolockDevice(h.device.id, "android", undefined, {
            deviceId: h.device.id,
            name: h.device.name,
            platform: "android",
            isRunning: true,
          })
          .catch((error: unknown) => error);
        expect(refusal).toMatchObject({
          code: "device_owned_by_other_session",
          retryable: retryAfterMs !== undefined,
        });
        const message =
          "Freshly started device 'emulator-5554' was assigned to session holder before its owning session could reserve it.";
        expect(refusal).toMatchObject({
          message:
            retryAfterMs === undefined
              ? message
              : `${message} The holder is being released; retry in about 250ms.`,
        });
        if (retryAfterMs === undefined) {
          expect(refusal).not.toHaveProperty("retryAfterMs");
        } else {
          expect(refusal).toHaveProperty("retryAfterMs", retryAfterMs);
        }
      } finally {
        h.sessions.stopCleanupTimer();
        h.timer.reset();
      }
    });
  }
  for (const persistenceFails of [false, true]) {
    test(`adopts resumed R after readiness without minting; persistenceFails=${persistenceFails}`, async () => {
      const h = harness();
      try {
        const session = await h.sessions.createSession("resumed-R", h.device.id, "android");
        patchDeviceBinding(h.device, { sessionId: session.sessionId, status: "busy" });
        const recordReadiness = h.sessions.setDeviceReadiness.bind(h.sessions);
        h.sessions.setDeviceReadiness = (id, level) => {
          expect(h.manager.captureAutolockSessionForMcpSession("owner")).toBeUndefined();
          h.events.push("readiness");
          recordReadiness(id, level);
        };
        h.port.recordBindOwnership = (owner, id) => {
          expect({ owner, id }).toEqual({ owner: "owner", id: "resumed-R" });
          expect(h.sessions.getDeviceReadiness(id)).toBe("booted");
          expect(h.manager.captureAutolockSessionForMcpSession(owner)).toBeUndefined();
          h.events.push("ownership");
          return true;
        };
        h.setPersistence(async (id, input) => {
          expect(id).toBe("resumed-R");
          expect(input.mcpSessionId).toBe("owner");
          expect(h.manager.captureAutolockSessionForMcpSession("owner")).toBe("resumed-R");
          h.events.push("persist");
          if (persistenceFails) {
            throw new Error("autolock write unavailable");
          }
        });
        await h.manager.adoptResumedAutolockSession(
          "resumed-R",
          {
            deviceId: h.device.id,
            name: h.device.name,
            platform: "android",
          },
          "owner",
          "booted",
        );
        expect(h.device.autolockSessionId).toBe("resumed-R");
        expect(h.sessions.getAllSessions()).toEqual([session]);
        expect(h.device.assignmentCount).toBe(0);
        expect(h.events).toEqual([
          "lock",
          "identity",
          "readiness",
          "ownership",
          "persist",
          "unlock",
        ]);
      } finally {
        h.sessions.stopCleanupTimer();
        h.timer.reset();
      }
    });
  }

  test("resumed autolock adoption never publishes or persists a closed connection", async () => {
    const h = harness();
    try {
      await h.sessions.createSession("resumed-R", h.device.id, "android");
      patchDeviceBinding(h.device, { sessionId: "resumed-R" });
      h.port.recordBindOwnership = () => false;
      await h.manager.adoptResumedAutolockSession(
        "resumed-R",
        {
          deviceId: h.device.id,
          name: h.device.name,
          platform: "android",
        },
        "closed",
        "automationReady",
      );
      expect(h.device.autolockSessionId).toBe("resumed-R");
      expect(h.sessions.getDeviceReadiness("resumed-R")).toBe("automationReady");
      expect(h.manager.captureAutolockSessionForMcpSession("closed")).toBeUndefined();
      expect(h.events).toEqual(["lock", "identity", "unlock"]);
    } finally {
      h.sessions.stopCleanupTimer();
      h.timer.reset();
    }
  });

  test("resumed autolock adoption refuses an assignment lost while waiting for the lock", async () => {
    const h = harness();
    try {
      await h.sessions.createSession("resumed-R", h.device.id, "android");
      patchDeviceBinding(h.device, { sessionId: "resumed-R" });
      h.port.withAssignmentLock = async (operation) => {
        patchDeviceBinding(h.device, { sessionId: "rival" });
        h.device.autolockSessionId = "rival";
        return await operation();
      };
      await expect(
        h.manager.adoptResumedAutolockSession(
          "resumed-R",
          {
            deviceId: h.device.id,
            name: h.device.name,
            platform: "android",
          },
          "owner",
          "booted",
        ),
      ).rejects.toThrow("no longer holds device");
      expect(h.device.sessionId).toBe("rival");
      expect(h.device.autolockSessionId).toBe("rival");
      expect(h.manager.captureAutolockSessionForMcpSession("owner")).toBeUndefined();
      expect(h.sessions.getAllSessions()).toHaveLength(1);
      expect(h.events).toEqual([]);
    } finally {
      h.sessions.stopCleanupTimer();
      h.timer.reset();
    }
  });

  test("standalone fallback reads the injected environment for each operation", async () => {
    const env = { AUTOMOBILE_DEVICE_POOL_AUTOLOCK: "0" };
    const { manager, sessions, device, events } = harness(env);
    expect(await manager.autolockDevice(device.id, "android")).toBeUndefined();
    expect(events).toEqual([]);
    env.AUTOMOBILE_DEVICE_POOL_AUTOLOCK = "1";
    const session = await manager.autolockDevice(device.id, "android");
    expect(session).toEqual(expect.any(String));
    expect(() => manager.assertAutolockAccess(device.id, "other")).toThrow("locked");
    env.AUTOMOBILE_DEVICE_POOL_AUTOLOCK = "0";
    expect(() => manager.assertAutolockAccess(device.id, "other")).not.toThrow();
    expect(() => manager.assertAutolockAccess(device.id, "other", true)).toThrow("locked");
    sessions.stopCleanupTimer();
  });

  test("publishes readiness and ownership after the pool checks and before persistence", async () => {
    const { manager, sessions, device, events } = harness();
    const id = await manager.autolockDevice(device.id, "android", "mcp-1");

    expect<string | null | undefined>(device.sessionId).toBe(id);
    expect(device.autolockSessionId).toBe(id);
    expect(sessions.getDeviceReadiness(id!)).toBe("automationReady");
    expect(manager.resolveAutolockSessionForMcpSession("mcp-1")).toBe(id);
    expect(events).toEqual([
      "lock",
      "identity",
      "shutdown-check",
      "source",
      "ready",
      "process",
      "idle-check",
      "cleanup-check",
      "ownership",
      "persist",
      "unlock",
    ]);
    sessions.stopCleanupTimer();
  });

  test("retries when validation replaces the captured entry", async () => {
    const { manager, port, devices, device, events, sessions } = harness();
    const replacement = { ...device, incarnation: 2 };
    port.validateOrReloadIdlePooledDevice = async ({ device: current }) => {
      if (current === device) {
        devices.set(device.id, replacement);
        return undefined;
      }
      return current;
    };
    const id = await manager.autolockDevice(device.id, "android", "mcp-1");
    expect(events.filter((event) => event === "retry")).toHaveLength(1);
    expect(device.sessionId).toBeNull();
    expect<string | null | undefined>(replacement.sessionId).toBe(id);
    expect(replacement.assignmentCount).toBe(1);
    expect(events.filter((event) => event === "persist")).toHaveLength(1);
    sessions.stopCleanupTimer();
  });

  test("retries when the entry changes after owned-session reuse yields", async () => {
    const { manager, port, devices, device, events, sessions } = harness();
    const replacement = { ...device, incarnation: 2 };
    port.validateOrReloadIdlePooledDevice = async ({ device: current }) => {
      if (current === device) {
        // Validation returns this entry first; reuseOwnedAutolockSession's await
        // then lets a newer pool incarnation win before the final claim guard.
        queueMicrotask(() => devices.set(device.id, replacement));
      }
      return current;
    };
    const id = await manager.autolockDevice(device.id, "android", "mcp-1");
    expect(events.filter((event) => event === "retry")).toHaveLength(1);
    expect(device.sessionId).toBeNull();
    expect<string | null | undefined>(replacement.sessionId).toBe(id);
    expect(replacement.assignmentCount).toBe(1);
    expect(events.filter((event) => event === "persist")).toHaveLength(1);
    sessions.stopCleanupTimer();
  });

  test("clears only the released lock and keeps a replacement route", async () => {
    const { manager, sessions, device, timer } = harness();
    const first = await manager.autolockDevice(device.id, "android", "mcp-1");
    device.autolockSessionId = "replacement";
    patchDeviceBinding(device, { sessionId: "replacement" });
    timer.advanceTime(1);
    manager.clearReleasedAutolockState(first!, device.id);
    expect(device.autolockSessionId).toBe("replacement");
    expect(manager.captureAutolockSessionForMcpSession("mcp-1")).toBe(first);
    sessions.stopCleanupTimer();
  });

  test("clears only the captured entry's rebind lock and preserves MCP routes", async () => {
    const { manager, sessions, device } = harness();
    const id = await manager.autolockDevice(device.id, "android", "mcp-1");
    await manager.attachAutolockSessionToMcpSession(id!, "mcp-2");

    manager.clearRebindAutolockLock(id!, device.id, device);

    expect(device.autolockSessionId).toBeUndefined();
    expect<string | null | undefined>(device.sessionId).toBe(id);
    expect(device.status).toBe("busy");
    expect(manager.captureAutolockSessionForMcpSession("mcp-1")).toBe(id);
    expect(manager.captureAutolockSessionForMcpSession("mcp-2")).toBe(id);
    sessions.stopCleanupTimer();
  });

  test("does not clear a same-serial replacement entry or its MCP route", async () => {
    const { manager, sessions, device, devices } = harness();
    const id = await manager.autolockDevice(device.id, "android", "mcp-1");
    const replacement = { ...device, incarnation: device.incarnation + 1 };
    devices.set(device.id, replacement);

    manager.clearRebindAutolockLock(id!, device.id, device);

    expect(device.autolockSessionId).toBe(id);
    expect(replacement.autolockSessionId).toBe(id);
    expect(manager.captureAutolockSessionForMcpSession("mcp-1")).toBe(id);
    expect(
      manager.resolveAutolockSessionForMcpSession("mcp-1", "android", undefined, device.id),
    ).toBe(id);
    sessions.stopCleanupTimer();
  });

  test("does not clear another session's lock on the captured entry", async () => {
    const { manager, sessions, device } = harness();
    const id = await manager.autolockDevice(device.id, "android", "mcp-1");
    device.autolockSessionId = "another-owner";
    const snapshot = { ...device };

    manager.clearRebindAutolockLock(id!, device.id, device);

    expect(device).toEqual(snapshot);
    expect(manager.captureAutolockSessionForMcpSession("mcp-1")).toBe(id);
    sessions.stopCleanupTimer();
  });

  test("reuses the caller's owned autolock session", async () => {
    const { manager, sessions, device, events } = harness();
    const first = await manager.autolockDevice(device.id, "android", "mcp-1");
    const assignmentCount = device.assignmentCount;
    const second = await manager.autolockDevice(device.id, "android", "mcp-1");
    expect(second).toBe(first);
    expect(device.assignmentCount).toBe(assignmentCount);
    expect(events.filter((event) => event === "persist")).toHaveLength(1);
    sessions.stopCleanupTimer();
  });

  test("reads the current device manager and daemon identity through the port", async () => {
    const {
      manager,
      sessions,
      device,
      devices,
      events,
      setDeviceManager,
      setDaemonSessionId,
      setPersistence,
    } = harness();
    devices.delete(device.id);
    setDeviceManager({
      getBootedDevices: async () => {
        events.push("replacement-discovery");
        return [];
      },
    });
    await expect(manager.autolockDevice(device.id, "android", "mcp-1")).rejects.toThrow(
      "not available for autolock",
    );
    expect(events).toContain("replacement-discovery");
    devices.set(device.id, device);
    setDaemonSessionId("replacement-daemon");
    let persistedDaemon: string | null | undefined;
    setPersistence(async (_id, input) => {
      persistedDaemon = input.daemonSessionId;
    });
    await manager.autolockDevice(device.id, "android", "mcp-1");
    expect(persistedDaemon).toBe("replacement-daemon");
    sessions.stopCleanupTimer();
  });

  test("reports ambiguous owned selector candidates", async () => {
    const { manager, sessions, device, devices } = harness();
    const first = await manager.autolockDevice(device.id, "android", "mcp-1");
    const other: PooledDevice = {
      ...device,
      id: "emulator-5556",
      name: "Other",
      sessionId: null,
      autolockSessionId: undefined,
      assignmentCount: 0,
      status: "idle",
    };
    devices.set(other.id, other);
    const second = await manager.autolockDevice(other.id, "android", "mcp-1");
    expect(() => manager.resolveAutolockSessionForMcpSession("mcp-1", "android")).toThrow(
      /Candidate sessions:.*emulator-5554.*emulator-5556/,
    );
    expect(
      manager.resolveAutolockSessionForMcpSession("mcp-1", "android", undefined, other.id),
    ).toBe(second);
    expect(first).not.toBe(second);
    sessions.stopCleanupTimer();
  });

  test("a platform the connection holds no autolock for falls through instead of throwing (#11167)", async () => {
    const { manager, sessions, device } = harness();
    await manager.autolockDevice(device.id, "android", "mcp-1");
    expect(manager.resolveAutolockSessionForMcpSession("mcp-1", "ios")).toBeUndefined();
    sessions.stopCleanupTimer();
  });

  test("routes a quarantined ADB-reset session to its original device", async () => {
    const { manager, sessions, device, devices, quarantined } = harness();
    const id = await manager.autolockDevice(device.id, "android", "mcp-1");
    devices.delete(device.id);
    quarantined.add(id!);
    expect(
      manager.resolveAutolockSessionForMcpSession("mcp-1", "android", undefined, device.id),
    ).toBe(id);
    expect(
      manager.resolveAutolockSessionForMcpSession("mcp-1", "ios", undefined, device.id),
    ).toBeUndefined();
    sessions.stopCleanupTimer();
  });

  test("reconnect restore refuses an autolock another connection owns (#11164)", async () => {
    const { manager, sessions, device, events } = harness();
    const owned = await manager.autolockDevice(device.id, "android", "mcp-A");
    events.length = 0;

    await manager.restoreAutolockSessionsForMcpSession([owned!], "mcp-B");

    expect(manager.captureAutolockSessionForMcpSession("mcp-B")).toBeUndefined();
    expect(manager.captureAutolockSessionForMcpSession("mcp-A")).toBe(owned);
    expect(events).not.toContain("persist");
    sessions.stopCleanupTimer();
  });

  test("an explicit-UUID call from another connection does not take the session (#11164)", async () => {
    const { manager, sessions, device, devices, setPersistence } = harness();
    const owned = await manager.autolockDevice(device.id, "android", "mcp-A");
    const other: PooledDevice = { ...device, id: "emulator-5556", name: "Other", sessionId: null };
    devices.set(other.id, other);
    const own = await manager.autolockDevice(other.id, "android", "mcp-B");
    const persistedOwners: (string | null | undefined)[] = [];
    setPersistence(async (_id, input) => {
      persistedOwners.push(input.mcpSessionId);
    });

    await expect(manager.attachExplicitSessionUuidCall(owned!, "mcp-B")).resolves.toBe(
      "not-attached",
    );

    expect(manager.captureAutolockSessionForMcpSession("mcp-B")).toBe(own);
    expect(manager.captureAutolockSessionForMcpSession("mcp-A")).toBe(owned);
    expect(persistedOwners).toEqual([]);
    sessions.stopCleanupTimer();
  });

  test("an explicit-UUID call never flips its own connection's default (#11164)", async () => {
    const { manager, sessions, device, devices } = harness();
    const first = await manager.autolockDevice(device.id, "android", "mcp-1");
    const other: PooledDevice = { ...device, id: "emulator-5556", name: "Other", sessionId: null };
    devices.set(other.id, other);
    const second = await manager.autolockDevice(other.id, "android", "mcp-1");
    const before = manager.captureAutolockSessionForMcpSession("mcp-1");

    await manager.attachExplicitSessionUuidCall(before === first ? second! : first!, "mcp-1");

    expect(manager.captureAutolockSessionForMcpSession("mcp-1")).toBe(before);
    sessions.stopCleanupTimer();
  });

  test("an explicit-UUID call adopting an unowned session records pool ownership", async () => {
    const { manager, sessions, device, events } = harness();
    const owned = await manager.autolockDevice(device.id, "android", "mcp-A");
    manager.releaseMcpSessionBindings("mcp-A");
    events.length = 0;

    await expect(manager.attachExplicitSessionUuidCall(owned!, "mcp-A2")).resolves.toBe("attached");

    expect(events).toContain("ownership");
    expect(manager.captureAutolockSessionForMcpSession("mcp-A2")).toBe(owned);
    sessions.stopCleanupTimer();
  });

  // #19492: a proxy that fenced an autolock session it adopted by UUID gives back that one hold.
  test("releasing one connection's hold drops only its route to that session", async () => {
    const { manager, sessions, device } = harness();
    const owned = await manager.autolockDevice(device.id, "android", "mcp-A");
    manager.releaseMcpSessionBindings("mcp-A");
    await manager.attachExplicitSessionUuidCall(owned!, "mcp-A2");

    expect(manager.releaseMcpSessionOwnership(owned!, "mcp-other")).toBe(false);
    expect(manager.hasMcpSessionOwner(owned!)).toBe(true);
    expect(manager.releaseMcpSessionOwnership(owned!, "mcp-A2")).toBe(true);

    expect(manager.hasMcpSessionOwner(owned!)).toBe(false);
    expect(manager.captureAutolockSessionForMcpSession("mcp-A2")).toBeUndefined();
    expect(manager.releaseMcpSessionOwnership(owned!, "mcp-A2")).toBe(false);
    sessions.stopCleanupTimer();
  });

  test("reconnect restore reattaches an autolock no other connection owns", async () => {
    const { manager, sessions, device } = harness();
    const owned = await manager.autolockDevice(device.id, "android", "mcp-A");
    manager.releaseMcpSessionBindings("mcp-A");

    await manager.restoreAutolockSessionsForMcpSession([owned!], "mcp-A");

    expect(manager.captureAutolockSessionForMcpSession("mcp-A")).toBe(owned);
    sessions.stopCleanupTimer();
  });

  test("if-absent attachment preserves an existing default", async () => {
    const { manager, sessions, device, devices } = harness();
    const first = await manager.autolockDevice(device.id, "android", "mcp-1");
    const other: PooledDevice = {
      ...device,
      id: "emulator-5556",
      name: "Other",
      sessionId: null,
      autolockSessionId: undefined,
      assignmentCount: 0,
      status: "idle",
    };
    devices.set(other.id, other);
    const second = await manager.autolockDevice(other.id, "android", "mcp-2");
    await manager.attachAutolockSessionToMcpSession(second!, "mcp-1", "if-absent");
    expect(manager.captureAutolockSessionForMcpSession("mcp-1")).toBe(first);
    expect(
      manager.resolveAutolockSessionForMcpSession("mcp-1", "android", undefined, other.id),
    ).toBe(second);
    sessions.stopCleanupTimer();
  });

  test("keeps the acquisition when persistence fails without cancellation (#11164)", async () => {
    const { manager, sessions, device, setPersistence } = harness();
    setPersistence(async () => {
      throw new Error("SQLITE_BUSY: database is locked");
    });

    const id = await manager.autolockDevice(device.id, "android", "mcp-1");

    expect(id).toBeDefined();
    expect(device.sessionId).toBe(id!);
    expect(device.autolockSessionId).toBe(id);
    expect(sessions.getSession(id!)).toBeDefined();
    expect(manager.captureAutolockSessionForMcpSession("mcp-1")).toBe(id);
    sessions.stopCleanupTimer();
  });

  test("restores the assignment when persistence is cancelled", async () => {
    const { manager, sessions, device, events, setPersistence } = harness();
    const controller = new AbortController();
    setPersistence(async () => {
      controller.abort(new Error("cancelled"));
    });
    // The caller's signal is forwarded explicitly (#11817); no ambient request scope is entered.
    await expect(
      manager.autolockDevice(
        device.id,
        "android",
        "mcp-1",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { signal: controller.signal },
      ),
    ).rejects.toThrow("cancelled");
    expect(events).toContain("restore");
    expect(device.sessionId).toBeNull();
    expect(device.assignmentCount).toBe(0);
    sessions.stopCleanupTimer();
  });

  test("a call that names no platform never resolves to a watch autolock (#14908)", async () => {
    const { manager, sessions, device } = harness();
    device.platform = "watchos";
    const id = await manager.autolockDevice(device.id, "watchos", "mcp-1");

    expect(manager.resolveAutolockSessionForMcpSession("mcp-1")).toBeUndefined();
    expect(
      manager.resolveAutolockSessionForMcpSession("mcp-1", undefined, undefined, device.id),
    ).toBeUndefined();
    expect(manager.resolveAutolockSessionForMcpSession("mcp-1", "watchos")).toBe(id);
    sessions.stopCleanupTimer();
  });
});
