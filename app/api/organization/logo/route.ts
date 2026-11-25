import { NextResponse } from "next/server";
import { forbiddenAdmin, isAdminRole, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

/** The signed-in organization's logo: GET serves it, POST (admin) uploads one, DELETE (admin) removes it. */
const MAX_BYTES = 512 * 1024;

/** Recognise the image from its first bytes; the browser-supplied type is not trusted. SVG is refused (it can carry script). */
function sniff(b: Uint8Array): string | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const org = await prisma.organization.findUnique({ where: { id: session.organizationId }, select: { logo: true, logoType: true } });
  if (!org?.logo || !org.logoType) return NextResponse.json({ error: "No logo." }, { status: 404 });
  return new NextResponse(new Uint8Array(org.logo), { headers: {
    "Content-Type": org.logoType, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'",
  } });
}

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  const form = await request.formData().catch(() => null);
  const file = form?.get("logo");
  if (!(file instanceof File) || file.size === 0) return NextResponse.json({ error: "Choose an image file." }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: "The logo must be 512 KB or smaller." }, { status: 413 });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniff(bytes);
  if (!type) return NextResponse.json({ error: "Use a PNG, JPEG or WebP image." }, { status: 400 });
  const now = new Date();
  await prisma.$transaction([
    prisma.organization.update({ where: { id: session.organizationId }, data: { logo: bytes, logoType: type, logoUpdatedAt: now } }),
    prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "ORGANIZATION_LOGO_UPDATED", entityType: "Organization", entityId: session.organizationId,
      details: { label: `Organization logo updated (${type}, ${Math.ceil(bytes.length / 1024)} KB)`, searchText: "organization logo updated" } } }),
  ]);
  return NextResponse.json({ logoUrl: `/api/organization/logo?v=${now.getTime()}` });
}

export async function DELETE() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  await prisma.$transaction([
    prisma.organization.update({ where: { id: session.organizationId }, data: { logo: null, logoType: null, logoUpdatedAt: null } }),
    prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "ORGANIZATION_LOGO_REMOVED", entityType: "Organization", entityId: session.organizationId,
      details: { label: "Organization logo removed", searchText: "organization logo removed" } } }),
  ]);
  return NextResponse.json({ ok: true });
}
