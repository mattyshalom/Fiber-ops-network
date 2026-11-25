import { localDay } from "@/lib/billing/cycle";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";

/**
 * NOC shift handover notes (docs/p12-noc.md §11). Notes stay on record: "done" takes a note off the
 * active list (who and when are kept; it can be undone), and every day's notes can be read back and
 * exported. Only a note written by mistake can be deleted: by its author within an hour, or by an
 * administrator.
 */
export const DELETE_WINDOW_MS = 60 * 60_000;
export const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const select = {
  id: true, body: true, important: true, createdAt: true, resolvedAt: true, authorId: true,
  author: { select: { displayName: true } }, resolvedBy: { select: { displayName: true } },
} as const;
type Row = { id: string; body: string; important: boolean; createdAt: Date; resolvedAt: Date | null; authorId: string | null; author: { displayName: string } | null; resolvedBy: { displayName: string } | null };
export const view = (n: Row) => ({ id: n.id, body: n.body, important: n.important, at: n.createdAt, by: n.author?.displayName ?? null, authorId: n.authorId, resolvedAt: n.resolvedAt, resolvedBy: n.resolvedBy?.displayName ?? null });

/** Open notes (important first, newest first) and how many were resolved today. */
export async function activeNotes(organizationId: string, now = new Date(), limit = 20) {
  const today = localDay(now, rollupTimeZone(), 0).start;
  const [open, resolvedToday] = await Promise.all([
    prisma.nmsHandoverNote.findMany({ where: { organizationId, resolvedAt: null }, orderBy: [{ important: "desc" }, { createdAt: "desc" }], take: limit, select }),
    prisma.nmsHandoverNote.count({ where: { organizationId, resolvedAt: { gte: today } } }),
  ]);
  return { notes: open.map(view), resolvedToday };
}

/** A local day's notes (written that day), with what became of them. */
export async function dayNotes(organizationId: string, day: string | null, now = new Date()) {
  const tz = rollupTimeZone();
  const at = day && DAY_RE.test(day) ? new Date(`${day}T12:00:00Z`) : now;
  const d = localDay(at, tz, 0);
  const rows = await prisma.nmsHandoverNote.findMany({ where: { organizationId, createdAt: { gte: d.start, lt: localDay(at, tz, 1).start } }, orderBy: { createdAt: "asc" }, select });
  return { day: d.date, today: localDay(now, tz, 0).date, notes: rows.map(view) };
}

export class HandoverError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export async function createNote(organizationId: string, actorId: string, body: string, important: boolean) {
  const note = await prisma.nmsHandoverNote.create({ data: { organizationId, authorId: actorId, body, important }, select: { id: true } });
  await prisma.auditEvent.create({ data: { organizationId, actorId, action: "NMS_HANDOVER_NOTE", entityType: "NmsHandoverNote", entityId: note.id, details: { label: `Shift handover note${important ? " (important)" : ""}: ${body.slice(0, 80)}` } } });
  return note;
}

/** Mark done / not done, or (un)flag as important. */
export async function updateNote(organizationId: string, actorId: string, id: string, change: { resolved?: boolean; important?: boolean }) {
  const note = await prisma.nmsHandoverNote.findFirst({ where: { id, organizationId }, select: { id: true, body: true, resolvedAt: true, important: true } });
  if (!note) throw new HandoverError("Note not found.", 404);
  const data: { resolvedAt?: Date | null; resolvedById?: string | null; important?: boolean } = {};
  if (change.resolved !== undefined && change.resolved !== !!note.resolvedAt) {
    data.resolvedAt = change.resolved ? new Date() : null;
    data.resolvedById = change.resolved ? actorId : null;
  }
  if (change.important !== undefined && change.important !== note.important) data.important = change.important;
  if (!Object.keys(data).length) return { changed: false };
  await prisma.$transaction([
    prisma.nmsHandoverNote.update({ where: { id }, data }),
    prisma.auditEvent.create({ data: { organizationId, actorId, action: "NMS_HANDOVER_NOTE_UPDATED", entityType: "NmsHandoverNote", entityId: id,
      details: { label: `Shift handover note ${data.resolvedAt ? "done" : data.resolvedAt === null ? "reopened" : data.important ? "marked important" : "no longer important"}: ${note.body.slice(0, 80)}` } } }),
  ]);
  return { changed: true };
}

/** Delete a note written by mistake: its author within an hour, or an administrator. */
export async function deleteNote(organizationId: string, actor: { id: string; isAdmin: boolean }, id: string, now = new Date()) {
  const note = await prisma.nmsHandoverNote.findFirst({ where: { id, organizationId }, select: { id: true, body: true, authorId: true, createdAt: true } });
  if (!note) throw new HandoverError("Note not found.", 404);
  const ownRecent = note.authorId === actor.id && now.getTime() - note.createdAt.getTime() <= DELETE_WINDOW_MS;
  if (!actor.isAdmin && !ownRecent) throw new HandoverError("Notes are kept on record: mark it done instead. Only its author (within an hour) or an administrator can delete one.", 403);
  await prisma.$transaction([
    prisma.nmsHandoverNote.delete({ where: { id } }),
    prisma.auditEvent.create({ data: { organizationId, actorId: actor.id, action: "NMS_HANDOVER_NOTE_DELETED", entityType: "NmsHandoverNote", entityId: id, details: { label: `Shift handover note deleted: ${note.body.slice(0, 80)}` } } }),
  ]);
}

const csvCell = (v: string | null) => {
  const s = v ?? "";
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) || safe !== s ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** A day's notes as CSV. */
export async function dayCsv(organizationId: string, day: string) {
  const d = await dayNotes(organizationId, day);
  const tz = rollupTimeZone();
  const t = (x: Date | null) => (x ? x.toLocaleString("sv-SE", { timeZone: tz }) : "");
  const lines = d.notes.map((n) => [t(n.at), n.by, n.important ? "yes" : "", n.body, n.resolvedAt ? "done" : "open", t(n.resolvedAt), n.resolvedBy].map(csvCell).join(","));
  return { day: d.day, csv: `﻿${["Written,By,Important,Note,Status,Done at,Done by", ...lines].join("\r\n")}\r\n` };
}
