import { Client } from "pg";
import { prisma } from "@/lib/prisma";

/**
 * Live updates without Redis: the poller (and API actions) send PostgreSQL
 * NOTIFY on channel "nms_events"; each app process keeps one LISTEN
 * connection and fans messages out to the browser streams of that
 * organization (app/api/nms/stream). Messages are only a wake-up signal
 * ({ o: organizationId, k: kind }); browsers then fetch what changed, so a
 * dropped message costs at most one fallback poll.
 */

export const CHANNEL = "nms_events";
export type LiveKind = "alarm" | "state" | "maintenance" | "chat";
type Listener = (kind: LiveKind) => void;

/** Tell every listening app process that an organization's monitoring data changed. */
export async function publish(organizationIds: Iterable<string>, kind: LiveKind) {
  for (const o of new Set(organizationIds)) {
    await prisma.$executeRaw`SELECT pg_notify(${CHANNEL}, ${JSON.stringify({ o, k: kind })})`;
  }
}

/** pg does not understand Prisma's URL parameters (schema, connection_limit…); keep only what it uses. */
export function pgConnectionString(databaseUrl: string) {
  const url = new URL(databaseUrl);
  for (const key of [...url.searchParams.keys()]) if (!["sslmode", "sslrootcert", "sslcert", "sslkey", "application_name"].includes(key)) url.searchParams.delete(key);
  return url.toString();
}

type Hub = { listeners: Map<string, Set<Listener>>; client: Client | null; connecting: Promise<void> | null; retryMs: number };
const globalHub = globalThis as unknown as { __nmsLiveHub?: Hub };
const hub: Hub = globalHub.__nmsLiveHub ?? (globalHub.__nmsLiveHub = { listeners: new Map(), client: null, connecting: null, retryMs: 1000 });

function dispatch(payload: string | undefined) {
  try {
    const { o, k } = JSON.parse(payload ?? "{}") as { o?: string; k?: LiveKind };
    if (!o || !k) return;
    for (const listener of hub.listeners.get(o) ?? []) listener(k);
  } catch { /* ignore malformed payloads */ }
}

function connect() {
  if (hub.client || hub.connecting) return;
  hub.connecting = (async () => {
    const client = new Client({ connectionString: pgConnectionString(process.env.DATABASE_URL ?? "") });
    client.on("notification", (message) => { if (message.channel === CHANNEL) dispatch(message.payload); });
    client.on("error", () => { /* handled by "end" */ });
    client.on("end", () => {
      hub.client = null;
      // Reconnect while anyone is listening, backing off up to 30 s.
      if ([...hub.listeners.values()].some((set) => set.size)) setTimeout(connect, hub.retryMs = Math.min(hub.retryMs * 2, 30_000));
    });
    try {
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
      hub.client = client;
      hub.retryMs = 1000;
    } catch {
      await client.end().catch(() => {});
      setTimeout(connect, hub.retryMs = Math.min(hub.retryMs * 2, 30_000));
    }
  })().finally(() => { hub.connecting = null; });
}

/** Receive live signals for one organization. Returns an unsubscribe function. */
export function subscribe(organizationId: string, listener: Listener) {
  const set = hub.listeners.get(organizationId) ?? new Set<Listener>();
  set.add(listener);
  hub.listeners.set(organizationId, set);
  connect();
  return () => {
    set.delete(listener);
    if (!set.size) hub.listeners.delete(organizationId);
  };
}

/** For tests: close the shared connection. */
export async function closeLiveHub() {
  hub.listeners.clear();
  const client = hub.client;
  hub.client = null;
  await client?.end().catch(() => {});
}
