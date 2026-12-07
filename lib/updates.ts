/**
 * One-click updates, the app's side (docs/p14-updates.md).
 *
 * The updater on the server (scripts/updater.sh, outside the app) reads ThinkNet's signed release
 * list, checks the signature and writes the releases into AppRelease. It also writes its heartbeat
 * and last check into NmsWorkerState ("updater.*"). The app only reads those and records an
 * administrator's request in AppUpdate; the updater carries it out (backup, install, health check,
 * rollback) and writes its progress back.
 *
 * Who: administrators (ORG_ADMIN, PLATFORM_ADMIN) of the organization that owns the server
 * (Organization.isPlatform). On a hosted server with several organizations, the others' admins
 * never see updates. Updates are never forced.
 */
import { Prisma } from "@prisma/client";
import { compareVersions, currentVersion, isNewer } from "@/lib/app-version";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";

export const NOTE_TYPES = ["feature", "improvement", "fix", "security"] as const;
export type NoteType = (typeof NOTE_TYPES)[number];
export type ReleaseNote = { type: NoteType; text: string };

/** The updater counts as running when it wrote its heartbeat within this time. */
export const UPDATER_STALE_MS = 10 * 60_000;
/** Night-time slot offered as "Tonight". */
export const NIGHT_AT = "01:00";

export async function canManageUpdates(session: { role: string; organizationId: string }) {
  if (!isAdminRole(session.role)) return false;
  const org = await prisma.organization.findUnique({ where: { id: session.organizationId }, select: { isPlatform: true, suspendedAt: true } });
  return !!org?.isPlatform && !org.suspendedAt;
}

/** Notes as stored, keeping only well-formed ones (the list comes from outside). */
export function readNotes(value: Prisma.JsonValue): ReleaseNote[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((n) => {
    if (!n || typeof n !== "object" || Array.isArray(n)) return [];
    const { type, text } = n as Record<string, unknown>;
    return (NOTE_TYPES as readonly string[]).includes(type as string) && typeof text === "string" && text.trim()
      ? [{ type: type as NoteType, text: text.trim().slice(0, 500) }] : [];
  });
}

/** "3 new features, 2 fixes, 1 security fix" for the banner. */
export function summarize(notes: ReleaseNote[]) {
  const n = (t: NoteType) => notes.filter((x) => x.type === t).length;
  const part = (count: number, one: string, many: string) => (count ? `${count} ${count === 1 ? one : many}` : null);
  return [
    part(n("feature"), "new feature", "new features"),
    part(n("improvement"), "improvement", "improvements"),
    part(n("fix"), "fix", "fixes"),
    part(n("security"), "security fix", "security fixes"),
  ].filter(Boolean).join(", ");
}

/** Offset of a time zone from UTC at an instant, in minutes. */
function zoneOffsetMinutes(at: Date, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(at).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((asUtc - at.getTime()) / 60_000);
}

/** The next NIGHT_AT in the time zone, at least 10 minutes from now. */
export function nextNightSlot(now: Date, timeZone: string, at = NIGHT_AT) {
  const [hh, mm] = at.split(":").map(Number);
  const local = new Date(now.getTime() + zoneOffsetMinutes(now, timeZone) * 60_000);
  for (let dayAhead = 0; dayAhead <= 2; dayAhead++) {
    const wallUtc = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + dayAhead, hh, mm);
    const slot = new Date(wallUtc - zoneOffsetMinutes(new Date(wallUtc), timeZone) * 60_000);
    if (slot.getTime() - now.getTime() >= 10 * 60_000) return slot;
  }
  throw new Error("No night slot found");
}

const timeZone = () => process.env.P5_TIME_ZONE?.trim() || "Africa/Lagos";

async function updaterState() {
  const rows = await prisma.nmsWorkerState.findMany({ where: { key: { startsWith: "updater." } } });
  const get = (k: string) => rows.find((r) => r.key === `updater.${k}`)?.value ?? null;
  const seenAt = get("seenAt");
  return {
    running: !!seenAt && Date.now() - new Date(seenAt).getTime() < UPDATER_STALE_MS,
    seenAt,
    checkedAt: get("checkedAt"),
    checkError: get("checkError"),
    checkRequested: !!get("checkRequested"),
  };
}

type UpdateRow = Prisma.AppUpdateGetPayload<{ include: { requestedBy: { select: { displayName: true } } } }>;
const shapeUpdate = (u: UpdateRow) => ({
  id: String(u.id), version: u.version, fromVersion: u.fromVersion, status: u.status, step: u.step, error: u.error,
  log: Array.isArray(u.log) ? (u.log as Array<{ at?: string; text?: string }>).filter((l) => typeof l?.text === "string").slice(-50) : [],
  runAt: u.runAt.toISOString(), requestedAt: u.requestedAt.toISOString(), startedAt: u.startedAt?.toISOString() ?? null, finishedAt: u.finishedAt?.toISOString() ?? null,
  requestedBy: u.requestedBy?.displayName ?? null,
});

/** Everything the Updates screen and the dashboard banner show. */
export async function updateOverview(now = new Date()) {
  const current = currentVersion();
  const [releases, active, history, updater] = await Promise.all([
    prisma.appRelease.findMany(),
    prisma.appUpdate.findFirst({ where: { status: { in: ["SCHEDULED", "RUNNING"] } }, include: { requestedBy: { select: { displayName: true } } } }),
    prisma.appUpdate.findMany({ where: { status: { notIn: ["SCHEDULED", "RUNNING"] } }, orderBy: { requestedAt: "desc" }, take: 8, include: { requestedBy: { select: { displayName: true } } } }),
    updaterState(),
  ]);
  const available = releases
    .filter((r) => isNewer(r.version, current))
    .sort((a, b) => compareVersions(b.version, a.version))
    .map((r) => {
      const notes = readNotes(r.notes);
      return { version: r.version, publishedAt: r.publishedAt.toISOString(), recommended: r.severity === "RECOMMENDED" || notes.some((n) => n.type === "security"),
        notes, summary: summarize(notes), directFrom: !r.minFrom || compareVersions(current, r.minFrom) >= 0, minFrom: r.minFrom };
    });
  // What the button installs: the newest release this version can update to directly.
  const target = available.find((r) => r.directFrom) ?? null;
  return {
    current, available, target, updater,
    tonight: nextNightSlot(now, timeZone()).toISOString(), timeZone: timeZone(),
    active: active ? shapeUpdate(active) : null,
    history: history.map(shapeUpdate),
  };
}

export class UpdateError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

/** An administrator asks for an update now or tonight. */
export async function requestUpdate(actor: { id: string; organizationId: string }, input: { version: string; when: "now" | "tonight" }, now = new Date()) {
  const current = currentVersion();
  const release = await prisma.appRelease.findUnique({ where: { version: input.version } });
  if (!release || !isNewer(release.version, current)) throw new UpdateError("That version is not an available update.", 404);
  if (release.minFrom && compareVersions(current, release.minFrom) < 0) throw new UpdateError(`Update to ${release.minFrom} first; ${release.version} needs it.`, 409);
  if (!(await updaterState()).running) throw new UpdateError("The updater is not running on this server, so the update could not be carried out. See the setup guide, section 1b.", 409);
  const runAt = input.when === "now" ? now : nextNightSlot(now, timeZone());
  try {
    return await prisma.$transaction(async (tx) => {
      const update = await tx.appUpdate.create({ data: { version: release.version, fromVersion: current, runAt, requestedById: actor.id } });
      await tx.auditEvent.create({ data: { organizationId: actor.organizationId, actorId: actor.id, action: "APP_UPDATE_REQUESTED", entityType: "AppUpdate", entityId: String(update.id),
        details: { label: `FiberOps ${current} → ${release.version}`, searchText: `update ${release.version} ${input.when}`, version: release.version, fromVersion: current, runAt: runAt.toISOString() } } });
      return update;
    });
  } catch (error) {
    // The unique "one active update" index.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new UpdateError("An update is already scheduled or running.", 409);
    throw error;
  }
}

/** Cancel an update that has not started. */
export async function cancelUpdate(actor: { id: string; organizationId: string }, id: bigint) {
  return prisma.$transaction(async (tx) => {
    const done = await tx.appUpdate.updateMany({ where: { id, status: "SCHEDULED" }, data: { status: "CANCELLED", finishedAt: new Date() } });
    if (!done.count) throw new UpdateError("Only an update that has not started can be cancelled.", 409);
    const u = await tx.appUpdate.findUniqueOrThrow({ where: { id } });
    await tx.auditEvent.create({ data: { organizationId: actor.organizationId, actorId: actor.id, action: "APP_UPDATE_CANCELLED", entityType: "AppUpdate", entityId: String(id),
      details: { label: `FiberOps update to ${u.version} cancelled`, searchText: `update ${u.version} cancelled` } } });
  });
}

/** Ask the updater to read the release list now (it checks once a day by itself). */
export async function requestCheck() {
  await prisma.nmsWorkerState.upsert({ where: { key: "updater.checkRequested" }, create: { key: "updater.checkRequested", value: new Date().toISOString() }, update: { value: new Date().toISOString() } });
}
