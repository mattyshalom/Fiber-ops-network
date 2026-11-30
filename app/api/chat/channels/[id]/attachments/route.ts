import { NextResponse } from "next/server";
import { loadChannel, requireChat } from "@/lib/chat/access";
import { attachmentType, cleanFileName, imageSize, MAX_ATTACHMENT_BYTES, presentAttachment, removeUnsent } from "@/lib/chat/attachments";
import { prisma } from "@/lib/prisma";
import { RATE_LIMITS, rateLimited } from "@/lib/rate-limit";

type Context = { params: Promise<{ id: string }> };

/**
 * POST /api/chat/channels/:id/attachments (multipart, field "file") — upload one file or photo to
 * attach to the next message in this conversation. 8 MB at most; photos, PDF, Office documents,
 * ZIP/KMZ and plain text only (decided from the file's contents). Returns the attachment to send
 * with the message ({ attachmentIds }). Not sent within a day: removed.
 */
export async function POST(request: Request, { params }: Context) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const found = await loadChannel((await params).id, user);
  if (!found) return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  if (found.channel.kind === "GROUP" && !found.member) return NextResponse.json({ error: "Join the group to post in it." }, { status: 403 });
  const limited = rateLimited(RATE_LIMITS.chatUpload, user.id, "You are uploading too many files. Wait a few minutes.");
  if (limited) return limited;
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_ATTACHMENT_BYTES + 64 * 1024) return NextResponse.json({ error: "Files can be at most 8 MB." }, { status: 413 });
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File) || file.size === 0) return NextResponse.json({ error: "Choose a file." }, { status: 400 });
  if (file.size > MAX_ATTACHMENT_BYTES) return NextResponse.json({ error: "Files can be at most 8 MB." }, { status: 413 });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const name = cleanFileName(file.name);
  const type = attachmentType(bytes, name);
  if (!type) return NextResponse.json({ error: "This kind of file cannot be shared. Use a photo (JPEG, PNG, WebP, GIF), PDF, Word, Excel, PowerPoint, ZIP/KMZ or a text file (TXT, CSV, KML)." }, { status: 415 });
  const size = imageSize(bytes, type);
  const saved = await prisma.chatAttachment.create({
    data: { organizationId: user.organizationId, channelId: found.channel.id, uploaderId: user.id, name, type, size: bytes.length, width: size?.width ?? null, height: size?.height ?? null, data: bytes },
    select: { id: true, name: true, type: true, size: true, width: true, height: true },
  });
  if (Math.random() < 0.05) await removeUnsent().catch(() => undefined);
  return NextResponse.json(presentAttachment(saved), { status: 201 });
}
