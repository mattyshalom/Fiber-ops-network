import { isStale, makeAction, outcomeOf, requestFor, waiting, type NewAction, type QueuedAction } from "@/lib/jobs/field-queue";

/**
 * Offline job lists, the phone's side (2026-12-01): job lists, job pages and the queue of unsent
 * actions are kept in the browser's IndexedDB on the technician's phone.
 *
 *  - Only for the person signed in: another person signing in on the phone wipes it first, and
 *    signing out wipes it (after a warning when something is still unsent).
 *  - Saved jobs older than 14 days are dropped.
 *  - Where IndexedDB is not available (some private windows), everything still works online.
 */

const DB = "fiberops-field";
const CACHE = "cache";
const OUTBOX = "outbox";
/** The service worker's caches (public/field-sw.js) start with this. */
const SW_CACHE_PREFIX = "fiberops-field-";

let opening: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  opening ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore(CACHE); req.result.createObjectStore(OUTBOX, { keyPath: "id" }); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  return opening;
}

async function tx<T>(store: string, mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const d = await db(); if (!d) return undefined;
  return new Promise((resolve) => {
    try {
      const t = d.transaction(store, mode);
      const req = work(t.objectStore(store));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = () => resolve(undefined);
      t.onabort = () => resolve(undefined);
    } catch { resolve(undefined); }
  });
}

export type Saved<T> = { value: T; savedAt: string };

export async function readSaved<T>(key: string): Promise<Saved<T> | null> {
  const hit = await tx<Saved<T>>(CACHE, "readonly", (s) => s.get(key));
  if (!hit) return null;
  if (isStale(hit.savedAt)) { await tx(CACHE, "readwrite", (s) => { s.delete(key); }); return null; }
  return hit;
}
export const save = (key: string, value: unknown) => tx(CACHE, "readwrite", (s) => { s.put({ value, savedAt: new Date().toISOString() }, key); });

export async function outbox(): Promise<QueuedAction[]> {
  return ((await tx<QueuedAction[]>(OUTBOX, "readonly", (s) => s.getAll())) ?? []).sort((a, b) => a.seq - b.seq);
}
const put = (a: QueuedAction) => tx(OUTBOX, "readwrite", (s) => { s.put(a); });
export const discard = (id: string) => tx(OUTBOX, "readwrite", (s) => { s.delete(id); });
export async function retry(id: string) {
  const a = (await outbox()).find((x) => x.id === id);
  if (a) await put({ ...a, state: "waiting", error: undefined });
}

/** The phone now belongs to this person: anything saved for someone else is wiped first. */
export async function claimFor(userId: string) {
  const owner = await tx<Saved<string>>(CACHE, "readonly", (s) => s.get("owner"));
  if (owner && owner.value !== userId) await wipeFieldData();
  if (!owner || owner.value !== userId) await save("owner", userId);
}

/** Everything saved on this phone for job lists: saved jobs, unsent actions, the offline page. */
export async function wipeFieldData() {
  await tx(CACHE, "readwrite", (s) => { s.clear(); });
  await tx(OUTBOX, "readwrite", (s) => { s.clear(); });
  try { if (typeof caches !== "undefined") for (const k of await caches.keys()) if (k.startsWith(SW_CACHE_PREFIX)) await caches.delete(k); } catch { /* not available */ }
}

/** How many actions are not sent yet (for the sign-out warning). */
export const unsentCount = async () => waiting(await outbox()).length;

// ---- Sending ----

type Listener = () => void;
const listeners = new Set<Listener>();
export function onQueueChange(fn: Listener) { listeners.add(fn); return () => { listeners.delete(fn); }; }
const changed = () => listeners.forEach((fn) => fn());

export type SyncState = { signedOut: boolean; lastTry: number; lastSent: number };
export const syncState: SyncState = { signedOut: false, lastTry: 0, lastSent: 0 };
/** The answers to actions sent, by action id (the finishing summary shows it). */
export const answers = new Map<string, Record<string, unknown>>();

let running: Promise<void> | null = null;

/** Send what is waiting, in order; stops at the first sign of no signal (and keeps the rest). */
export function sendWaiting(userId: string): Promise<void> {
  running ??= (async () => {
    try {
      syncState.lastTry = Date.now();
      for (const a of waiting(await outbox())) {
        if (a.userId !== userId) continue;
        const { url, init } = requestFor(a);
        let status: number | "network" = "network"; let body: Record<string, unknown> = {};
        try {
          const r = await fetch(url, init);
          status = r.status;
          body = await r.json().catch(() => ({}));
        } catch { status = "network"; }
        // A proxy's "bad gateway" (the server out of reach) counts as no signal: 5xx → retry.
        const outcome = outcomeOf(status);
        if (outcome === "sent") { answers.set(a.id, body); await discard(a.id); syncState.signedOut = false; syncState.lastSent = Date.now(); changed(); continue; }
        if (outcome === "signed-out") { syncState.signedOut = true; changed(); return; }
        if (outcome === "retry") { await put({ ...a, tries: a.tries + 1 }); changed(); return; }
        await put({ ...a, state: "failed", error: typeof body.error === "string" ? body.error : `Refused (${status}).`, tries: a.tries + 1 });
        changed();
      }
    } finally { running = null; }
  })();
  return running;
}

/**
 * Queue an action and try to send it now. Returns what happened to it:
 *   "sent" (with the server's answer), "waiting" (no signal: kept), or throws the server's refusal
 *   (the action is taken back, so the technician can correct it, as before offline lists).
 */
export async function submit(n: NewAction, userId: string): Promise<{ state: "sent"; answer: Record<string, unknown> } | { state: "waiting" }> {
  const all = await outbox();
  const a = makeAction(n, userId, (all.at(-1)?.seq ?? 0) + 1);
  if (!(await db())) {
    // No storage on this phone: send straight away, as before.
    const { url, init } = requestFor(a);
    const r = await fetch(url, init);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((body as { error?: string }).error ?? "That did not work.");
    return { state: "sent", answer: body };
  }
  await put(a);
  changed();
  // A send already under way may have read the queue before this action was added: go again after it.
  const busy = running !== null;
  await sendWaiting(userId);
  if (busy) await sendWaiting(userId);
  const after = (await outbox()).find((x) => x.id === a.id);
  if (!after) return { state: "sent", answer: answers.get(a.id) ?? {} };
  if (after.state === "failed") { await discard(a.id); changed(); throw new Error(after.error ?? "That did not work."); }
  return { state: "waiting" };
}
