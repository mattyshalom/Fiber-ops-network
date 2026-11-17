import { describe, expect, it, beforeEach, vi } from "vitest";
import {
  saveProjectPackage,
  getProjectPackage,
  listProjectPackages,
  queueChange,
  getPendingChanges,
  markSynced,
  markFailed,
  getChange,
  setMeta,
  getMeta,
  clearMeta,
  setOfflineMode,
  getOfflineMode,
  generateId,
  _resetDbForTests,
} from "./offline-storage";

function resetIndexedDbMock() {
  const g = globalThis as unknown as { __resetMockIndexedDB?: () => void };
  g.__resetMockIndexedDB?.();
  _resetDbForTests();
}

describe("offline-storage", () => {
  beforeEach(() => {
    resetIndexedDbMock();
  });

  describe("generateId", () => {
    it("generates a UUID when crypto.randomUUID available", () => {
      const id = generateId();
      expect(typeof id).toBe("string");
      const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      expect(uuidPattern.test(id)).toBe(true);
    });

    it("generates fallback id when crypto not available", () => {
      const original = globalThis.crypto;
      try {
        vi.stubGlobal("crypto", undefined);
        const id = generateId();
        expect(typeof id).toBe("string");
        expect(id).toMatch(/^tmp-/);
      } finally {
        vi.stubGlobal("crypto", original);
      }
    });
  });

  describe("saveProjectPackage & getProjectPackage", () => {
    it("saves and retrieves a project package", async () => {
      const packageId = "test-package-001";
      const data = { assets: [], surveys: [], incidents: [], inventory: [] };
      const version = 5;
      const lastModified = new Date().toISOString();

      await saveProjectPackage(packageId, data, version, lastModified);
      const retrieved = await getProjectPackage(packageId);

      expect(retrieved).not.toBeUndefined();
      expect(retrieved?.id).toBe(packageId);
      expect(retrieved?.data).toEqual(data);
      expect(retrieved?.version).toBe(version);
      expect(retrieved?.lastModified).toBe(lastModified);
    });

    it("returns undefined for non-existent package", async () => {
      const retrieved = await getProjectPackage("non-existent-id");
      expect(retrieved).toBeUndefined();
    });

    it("lists all packages", async () => {
      await saveProjectPackage("pkg-1", { data: "a" }, 1, "2024-01-01T00:00:00.000Z");
      await saveProjectPackage("pkg-2", { data: "b" }, 2, "2024-01-02T00:00:00.000Z");

      const packages = await listProjectPackages();
      expect(packages).toHaveLength(2);
      const packageIds = packages.map((p) => p.id);
      expect(packageIds).toContain("pkg-1");
      expect(packageIds).toContain("pkg-2");
    });
  });

  describe("queueChange & getPendingChanges", () => {
    it("queues a change and can retrieve it", async () => {
      const changeId = await queueChange(
        "survey",
        "Survey",
        "sur-001",
        { condition: "GOOD", observations: "All good" },
        3,
        4,
      );

      expect(typeof changeId).toBe("string");
      expect(changeId.length).toBeGreaterThan(0);

      const pending = await getPendingChanges();
      expect(pending).toHaveLength(1);
      expect(pending[0].id).toBe(changeId);
      expect(pending[0].type).toBe("survey");
      expect(pending[0].table).toBe("Survey");
      expect(pending[0].recordId).toBe("sur-001");
      expect(pending[0].changes).toEqual({ condition: "GOOD", observations: "All good" });
      expect(pending[0].oldVersion).toBe(3);
      expect(pending[0].newVersion).toBe(4);
      expect(pending[0].status).toBe("pending");
    });

    it("retrieves only pending/failed changes", async () => {
      await queueChange("asset", "Asset", "ast-001", { color: "#FF0000" }, 1, 2);
      await queueChange("inventory", "Inventory", "inv-001", { quantity: 10 }, 5, 6);

      const pending = await getPendingChanges();
      expect(pending).toHaveLength(2);
    });

    it("marks a change as synced", async () => {
      const changeId = await queueChange("incident", "Incident", "inc-001", { severity: "HIGH" }, 1, 2);

      await markSynced(changeId);

      const pending = await getPendingChanges();
      expect(pending).toHaveLength(0);
    });

    it("marks a change as failed with error message", async () => {
      const changeId = await queueChange("asset", "Asset", "ast-002", { status: "retired" }, 1, 2);

      await markFailed(changeId, "Concurrent modification detected");

      const pending = await getPendingChanges();
      expect(pending).toHaveLength(1);
      expect(pending[0].status).toBe("failed");
      expect(pending[0].error).toBe("Concurrent modification detected");
    });

    it("gets a specific change by ID", async () => {
      const changeId = await queueChange("inventory", "Inventory", "inv-002", { location: "warehouse-A" }, 3, 4);

      const change = await getChange(changeId);
      expect(change).not.toBeUndefined();
      expect(change?.table).toBe("Inventory");
      expect(change?.recordId).toBe("inv-002");
    });
  });

  describe("meta management", () => {
    it("sets and gets meta key-value", async () => {
      await setMeta("lastSync", "2024-01-01T00:00:00.000Z");
      const value = await getMeta("lastSync");
      expect(value).toBe("2024-01-01T00:00:00.000Z");
    });

    it("returns null for non-existent key", async () => {
      const value = await getMeta("non-existent");
      expect(value).toBeNull();
    });

    it("clears all meta", async () => {
      await setMeta("key1", "value1");
      await setMeta("key2", "value2");
      await clearMeta();

      const v1 = await getMeta("key1");
      const v2 = await getMeta("key2");
      expect(v1).toBeNull();
      expect(v2).toBeNull();
    });
  });

  describe("isOffline / setOfflineMode / getOfflineMode", () => {
    it("getOfflineMode returns null when not set", async () => {
      const mode = await getOfflineMode();
      expect(mode).toBeNull();
    });

    it("setOfflineMode and getOfflineMode work together", async () => {
      await setOfflineMode(true);
      const mode = await getOfflineMode();
      expect(mode).toBe("true");

      await setOfflineMode(false);
      const mode2 = await getOfflineMode();
      expect(mode2).toBe("false");
    });
  });
});
