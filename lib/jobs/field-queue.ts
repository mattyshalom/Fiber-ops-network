/**
 * Offline job lists (2026-12-01): what a technician does with no signal is kept on the phone in
 * order and sent when the signal is back. Pure rules here (unit-tested); storage in field-store.ts,
 * the screens in app/jobs-workspace.tsx.
 *
 * Every action (on my way, on site, a photo, finishing) goes through this queue, online or not, so
 * there is one path. Each carries an id made on the phone (the server does a repeat only once) and
 * the time the button was pressed.
 */

export type MoveStatus = "EN_ROUTE" | "ON_SITE";
type Base = { id: string; seq: number; userId: string; jobId: string; at: string; state: "waiting" | "failed"; error?: string; tries: number };
export type QueuedAction =
  | (Base & { kind: "MOVE"; status: MoveStatus })
  | (Base & { kind: "PHOTO"; photo: Blob; name: string })
  | (Base & { kind: "COMPLETE"; body: Record<string, unknown> });
export type NewAction =
  | { kind: "MOVE"; jobId: string; status: MoveStatus }
  | { kind: "PHOTO"; jobId: string; photo: Blob; name: string }
  | { kind: "COMPLETE"; jobId: string; body: Record<string, unknown> };

/**
 * What an answer means for a queued action:
 *   sent        done (2xx)
 *   retry       no signal or the server is unreachable / busy (network error, 408, 429, 5xx): keep it, try later
 *   signed-out  401: keep everything until the technician signs in again
 *   failed      the server refused it (400, 403, 404, 409, 413, 415…): keep it for the technician to see
 */
export function outcomeOf(status: number | "network"): "sent" | "retry" | "signed-out" | "failed" {
  if (status === "network" || status === 0) return "retry";
  if (status >= 200 && status < 300) return "sent";
  if (status === 401) return "signed-out";
  if (status === 408 || status === 429 || status >= 500) return "retry";
  return "failed";
}

/** The request for an action. */
export function requestFor(a: QueuedAction): { url: string; init: RequestInit } {
  const headers: Record<string, string> = { "X-Offline-Id": a.id };
  const base = `/api/jobs/${encodeURIComponent(a.jobId)}`;
  if (a.kind === "MOVE") return { url: base, init: { method: "PATCH", credentials: "include", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ status: a.status, at: a.at }) } };
  if (a.kind === "COMPLETE") return { url: `${base}/complete`, init: { method: "POST", credentials: "include", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ ...a.body, at: a.at }) } };
  const form = new FormData();
  form.append("file", a.photo, a.name);
  form.append("at", a.at);
  return { url: `${base}/photos`, init: { method: "POST", credentials: "include", headers, body: form } };
}

/** The actions still to send, in the order they were made. */
export const waiting = (all: QueuedAction[]) => all.filter((a) => a.state === "waiting").sort((x, y) => x.seq - y.seq);

type JobLike = { id: string; status: string; outcome?: string | null; _count?: { photos: number; materials: number } };

/**
 * The job as the technician left it: their unsent moves and finishing applied (photos counted),
 * so the list and the job page show "On site" even before it is sent.
 */
export function pendingView<J extends JobLike>(job: J, all: QueuedAction[]): J & { unsent: number; failed: number } {
  const mine = all.filter((a) => a.jobId === job.id);
  const unsent = mine.filter((a) => a.state === "waiting");
  let status = job.status; let outcome = job.outcome;
  for (const a of unsent.sort((x, y) => x.seq - y.seq)) {
    if (a.kind === "MOVE") status = a.status;
    if (a.kind === "COMPLETE") { status = "DONE"; outcome = typeof a.body.outcome === "string" ? a.body.outcome : outcome; }
  }
  const photos = unsent.filter((a) => a.kind === "PHOTO").length;
  return { ...job, status, ...("outcome" in job || outcome !== undefined ? { outcome } : {}),
    ...(job._count ? { _count: { ...job._count, photos: job._count.photos + photos } } : {}),
    unsent: unsent.length, failed: mine.filter((a) => a.state === "failed").length };
}

/** A new action, ready to store: its id, place in the queue and the time the button was pressed. */
export function makeAction(n: NewAction, userId: string, seq: number, now = new Date(), id = crypto.randomUUID()): QueuedAction {
  return { ...n, id, seq, userId, at: now.toISOString(), state: "waiting", tries: 0 } as QueuedAction;
}

/** Saved job data older than this is thrown away (a phone left in a drawer should not keep customers' details). */
export const KEEP_MS = 14 * 86_400_000;
export const isStale = (savedAt: string, now = Date.now()) => now - new Date(savedAt).getTime() > KEEP_MS;
