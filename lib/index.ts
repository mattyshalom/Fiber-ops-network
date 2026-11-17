/**
 * ThinkNet FiberOps — P3A: Offline PWA & IndexedDB Sync
 *
 * Core implementation: IndexedDB wrapper using `idb` library.
 * This provides the offline storage foundation for field workers.
 *
 * See lib/offline-storage.ts for the full module with all functions.
 *
 * Usage (in React components or API routes):
 *   - Download package: await saveProjectPackage(id, data, version, lastModified)
 *   - Queue change: const changeId = await queueChange(type, table, recordId, changes, oldVersion, newVersion)
 *   - Get pending: const pending = await getPendingChanges()
 *   - Sync: await markSynced(changeId) or await markFailed(changeId, error)
 *   - Meta/state: await setMeta(key, val), await getMeta(key), await setOfflineMode(true/false)
 *
 * The app should integrate this via:
 *   - "Download project package" button → saves current state to IndexedDB
 *   - "Work offline" toggle → sets offline mode flag
 *   - Automatic change queuing on any asset/survey/incident/inventory edit while offline
 *   - "Sync changes" button → POST to /api/offline-sync which processes the queue
 */

// Re-export main types for consumers
export type { SyncQueueEntry, PackageData } from "./offline-storage";

export * from "./offline-storage";