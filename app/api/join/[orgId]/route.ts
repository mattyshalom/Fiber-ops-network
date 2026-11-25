import { hasModule } from "@/lib/modules";
import { NextResponse } from "next/server";
import { z } from "zod";
import { announceRequest, coverageFrom, createRequest, nearestFats, readRequestSettings, requestInputSchema, RequestError } from "@/lib/billing/requests";
import { portalGuard } from "@/lib/billing/portal-api";
import { RATE_LIMITS } from "@/lib/rate-limit";
import { prisma } from "@/lib/prisma";

/**
 * The public sign-up page's API (docs/p10-requests.md): plans, a coverage check
 * that reveals no network details, and the request itself. Only when the
 * organization turned the page on; rate-limited per address.
 */
async function openOrg(orgId: string) {
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { name: true, settings: true } });
  if (!org) return null;
  const s = readRequestSettings(org.settings);
  return s.enabled ? { org, s } : null;
}

/** GET /api/join/:orgId[?lat=&lng=] — the page's plans; with a location, whether it is covered. */
export async function GET(request: Request, context: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await context.params;
  const url = new URL(request.url);
  const lat = Number(url.searchParams.get("lat")); const lng = Number(url.searchParams.get("lng"));
  const checking = url.searchParams.has("lat");
  const blocked = await portalGuard(request, orgId, checking ? RATE_LIMITS.joinCoverage : RATE_LIMITS.portalRead);
  if (blocked) return blocked;
  const o = await openOrg(orgId);
  if (!o) return NextResponse.json({ error: "Not found." }, { status: 404 });
  if (checking) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return NextResponse.json({ error: "Invalid location." }, { status: 400 });
    // Without network records there is nothing to measure: staff check the address.
    if (!(await hasModule(orgId, "network"))) return NextResponse.json({ covered: null, meters: null });
    const c = coverageFrom(await nearestFats(orgId, lat, lng, 3), o.s.coverageMeters);
    // Only yes / no and a rounded distance: never FAT names or positions.
    return NextResponse.json({ covered: c.covered, meters: c.fat ? Math.ceil(c.fat.meters / 50) * 50 : null });
  }
  const plans = await prisma.billingPlan.findMany({ where: { organizationId: orgId, active: true }, select: { id: true, name: true, downloadKbps: true, uploadKbps: true, priceKobo: true, vatPercent: true, vatInclusive: true }, orderBy: { priceKobo: "asc" } });
  return NextResponse.json({ name: o.org.name, plans });
}

const submitSchema = requestInputSchema.extend({
  /** A hidden field: left empty by people, filled in by bots. */
  website: z.string().max(200).optional(),
});

/** POST /api/join/:orgId — someone asks for a connection. */
export async function POST(request: Request, context: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await context.params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.joinSubmit);
  if (blocked) return blocked;
  const o = await openOrg(orgId);
  if (!o) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const parsed = submitSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Please check the form." }, { status: 400 });
  const { website, ...input } = parsed.data;
  if (website) return NextResponse.json({ id: "0", duplicate: false }, { status: 201 }); // quietly ignore bots
  try {
    const r = await createRequest(orgId, input, { source: "WEB" });
    if (!r.duplicate) void announceRequest(orgId, r.request.id).catch(() => undefined);
    return NextResponse.json({ id: String(r.request.id), duplicate: r.duplicate, covered: r.covered }, { status: r.duplicate ? 200 : 201 });
  } catch (e) {
    if (e instanceof RequestError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
