/**
 * IndexedDB-based offline storage for ThinkNet FiberOps PWA.
 * Uses the `idb` library for a thin IndexedDB wrapper.
 */

import { openDB, type IDBPDatabase } from "idb";

const DB_NAME = "fiberops-offline";
const DB_VERSION = 1;

type FiberOpsDB = IDBPDatabase<unknown>;

let dbPromise: Promise<FiberOpsDB> | null = null;

export function _resetDbForTests() {
  dbPromise = null;
}

function getDB(): Promise<FiberOpsDB> {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains("packages")) db.createObjectStore("packages", { keyPath: "id" });
        if (!db.objectStoreNames.contains("sync-queue")) db.createObjectStore("sync-queue", { keyPath: "id" });
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
      },
    }) as Promise<FiberOpsDB>;
  }
  return dbPromise;
}

// Package management

export async function saveProjectPackage(
  packageId: string,
  data: unknown,
  version: number,
  lastModified: string,
): Promise<void> {
  const db = await getDB();
  await db.put("packages", { id: packageId, data, version, lastModified });
}

export async function getProjectPackage(packageId: string): Promise<
  { id: string; data: unknown; version: number; lastModified: string } | undefined
> {
  const db = await getDB();
  return (await db.get("packages", packageId)) as { id: string; data: unknown; version: number; lastModified: string } | undefined;
}

export async function listProjectPackages(): Promise<Array<{ id: string; version: number; lastModified: string }>> {
  const db = await getDB();
  const recs = (await db.getAll("packages")) as Array<{ id: string; version: number; lastModified: string }>;
  return recs.map((rec) => ({ id: rec.id, version: rec.version, lastModified: rec.lastModified }));
}

export async function removeProjectPackage(packageId: string): Promise<void> {
  const db = await getDB();
  await db.delete("packages", packageId);
}

// ID generation

export function generateId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === "function") {
    return c.randomUUID();
  }
  return `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

// Sync queue management

export type SyncQueueType = "asset" | "survey" | "incident" | "inventory";
export type SyncQueueStatus = "pending" | "failed" | "synced";

export type SyncQueueEntry = {
  id: string;
  type: SyncQueueType;
  table: string;
  recordId: string;
  changes: { [key: string]: unknown };
  oldVersion: number;
  newVersion: number;
  status: SyncQueueStatus;
  createdAt: string;
  attemptedAt: string | null;
  completedAt: string | null;
  error: string | null;
};

export type PackageData = {
  id: string;
  data: unknown;
  version: number;
  lastModified: string;
};

export async function queueChange(
  type: SyncQueueType,
  table: string,
  recordId: string,
  changes: { [key: string]: unknown },
  oldVersion: number,
  newVersion: number,
): Promise<string> {
  const id = generateId();
  const now = new Date().toISOString();
  const entry: SyncQueueEntry = {
    id,
    type,
    table,
    recordId,
    changes,
    oldVersion,
    newVersion,
    status: "pending",
    createdAt: now,
    attemptedAt: null,
    completedAt: null,
    error: null,
  };
  const db = await getDB();
  await db.put("sync-queue", entry);
  return id;
}

export async function getPendingChanges(): Promise<SyncQueueEntry[]> {
  const db = await getDB();
  const all = (await db.getAll("sync-queue")) as SyncQueueEntry[];
  return all.filter((c) => c.status === "pending" || c.status === "failed");
}

export async function markSynced(changeId: string): Promise<void> {
  const db = await getDB();
  const existing = (await db.get("sync-queue", changeId)) as SyncQueueEntry | undefined;
  if (!existing) return;
  await db.put("sync-queue", { ...existing, status: "synced" as const, error: null, completedAt: new Date().toISOString() });
}

export async function markFailed(changeId: string, error: string): Promise<void> {
  const db = await getDB();
  const existing = (await db.get("sync-queue", changeId)) as SyncQueueEntry | undefined;
  if (!existing) return;
  const now = new Date().toISOString();
  await db.put("sync-queue", { ...existing, status: "failed" as const, error, attemptedAt: now, completedAt: now });
}

export async function getChange(changeId: string): Promise<SyncQueueEntry | undefined> {
  const db = await getDB();
  return (await db.get("sync-queue", changeId)) as SyncQueueEntry | undefined;
}

export async function removeChange(changeId: string): Promise<void> {
  const db = await getDB();
  await db.delete("sync-queue", changeId);
}

// Meta / state management

export async function setMeta(key: string, value: string): Promise<void> {
  const db = await getDB();
  await db.put("meta", value, key);
}

export async function getMeta(key: string): Promise<string | null> {
  const db = await getDB();
  const val = await db.get("meta", key);
  return val == null ? null : String(val);
}

export async function clearMeta(): Promise<void> {
  const db = await getDB();
  await db.clear("meta");
}

// Utilities

export async function isOffline(): Promise<boolean> {
  try {
    const db = await getDB();
    await db.get("meta", "test");
    return false;
  } catch {
    return true;
  }
}

export async function getOfflineMode(): Promise<string | null> {
  return getMeta("offlineMode");
}

export async function setOfflineMode(value: boolean): Promise<void> {
  await setMeta("offlineMode", value ? "true" : "false");
}
