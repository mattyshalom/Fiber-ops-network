import { vi } from "vitest";

// In-memory mock for `idb` so offline-storage tests run in Node without a real IndexedDB.
type StoreName = "packages" | "sync-queue" | "meta";
const stores: Record<StoreName, Map<string, unknown>> = {
  "packages": new Map(),
  "sync-queue": new Map(),
  "meta": new Map(),
};

function resetStores() {
  stores.packages.clear();
  stores["sync-queue"].clear();
  stores.meta.clear();
}

(globalThis as unknown as { __resetMockIndexedDB?: () => void }).__resetMockIndexedDB = resetStores;

vi.mock("idb", () => {
  function createDb() {
    return {
      async put(store: StoreName, value: unknown, key?: string) {
        const k = key ?? (value as { id?: string })?.id;
        if (k == null) throw new Error("Key required");
        stores[store].set(String(k), value);
        return k;
      },
      async get(store: StoreName, key: string) {
        return stores[store].get(String(key));
      },
      async getAll(store: StoreName) {
        return Array.from(stores[store].values());
      },
      async getAllKeys(store: StoreName) {
        return Array.from(stores[store].keys());
      },
      async delete(store: StoreName, key: string) {
        stores[store].delete(String(key));
      },
      async clear(store: StoreName) {
        stores[store].clear();
      },
      objectStoreNames: { contains: (n: string) => n in stores },
      transaction: () => ({ done: Promise.resolve() }),
      close: () => {},
    };
  }
  return {
    openDB: async (_name: string, _version: number, opts?: { upgrade?: (db: ReturnType<typeof createDb>) => void }) => {
      const db = createDb();
      if (opts?.upgrade) opts.upgrade(db);
      return db;
    },
  };
});
