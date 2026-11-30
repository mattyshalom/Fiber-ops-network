import { NextResponse } from "next/server";
import { loadChannel, requireChat } from "@/lib/chat/access";
import { IMAGE_TYPES } from "@/lib/chat/attachments";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => NextResponse.json({ error: "File not found." }, { status: 404 });

/**
 * GET /api/chat/attachments/:id[?download=1] — the file, for people who can see its conversation.
 * Photos are shown in the page; everything else is downloaded. An upload not yet sent is only
 * visible to the person who uploaded it; files of deleted messages are gone.
 */
export async function GET(request: Request, { params }: Context) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const { id } = await params;
  if (!UUID.test(id)) return notFound();
  const file = await prisma.chatAttachment.findFirst({ where: { id, organizationId: user.organizationId }, select: { channelId: true, messageId: true, uploaderId: true, name: true, type: true, data: true, message: { select: { deletedAt: true } } } });
  if (!file || (!file.messageId && file.uploaderId !== user.id) || file.message?.deletedAt) return notFound();
  if (!(await loadChannel(file.channelId, user))) return notFound();
  const inline = IMAGE_TYPES.has(file.type) && new URL(request.url).searchParams.get("download") !== "1";
  const ascii = file.name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'");
  return new NextResponse(new Uint8Array(file.data), { headers: {
    "Content-Type": file.type,
    "Content-Length": String(file.data.length),
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    "Cache-Control": "private, max-age=86400",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  } });
}

/** DELETE /api/chat/attachments/:id — take back my upload before sending it. */
export async function DELETE(_request: Request, { params }: Context) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const { id } = await params;
  if (!UUID.test(id)) return notFound();
  const r = await prisma.chatAttachment.deleteMany({ where: { id, organizationId: user.organizationId, uploaderId: user.id, messageId: null } });
  return r.count ? NextResponse.json({ ok: true }) : notFound();
}
