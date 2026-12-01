import { NextResponse } from "next/server";
import { attachmentType, cleanFileName, IMAGE_TYPES, imageSize, MAX_ATTACHMENT_BYTES } from "@/lib/chat/attachments";
import { jobError, jobsSession, visibleJob } from "@/lib/jobs/access";
import { actionTime, offlineIdOf, once } from "@/lib/jobs/offline";
import { prisma } from "@/lib/prisma";
import { RATE_LIMITS, rateLimited } from "@/lib/rate-limit";

type Context = { params: Promise<{ id: string }> };
const MAX_PHOTOS = 30;

/**
 * POST /api/jobs/:id/photos (multipart "file", optional "caption", optional "at") — a photo on the job: images only, 8 MB (T10).
 * From a phone that was offline: X-Offline-Id makes a repeat harmless; "at" is when it was taken.
 */
export async function POST(request: Request, { params }: Context) {
  const { session, response } = await jobsSession();
  if (!session) return response;
  const { id } = await params;
  const job = await visibleJob(session, id);
  if (!job) return NextResponse.json({ error: "Job not found." }, { status: 404 });
  if (job.status === "CANCELLED") return NextResponse.json({ error: "This job was cancelled." }, { status: 409 });
  const limited = rateLimited(RATE_LIMITS.chatUpload, session.id, "You are uploading too many photos. Wait a few minutes.");
  if (limited) return limited;
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_ATTACHMENT_BYTES + 64 * 1024) return NextResponse.json({ error: "Photos can be at most 8 MB." }, { status: 413 });
  if (await prisma.fieldJobPhoto.count({ where: { jobId: job.id } }) >= MAX_PHOTOS) return NextResponse.json({ error: `A job keeps at most ${MAX_PHOTOS} photos.` }, { status: 409 });
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File) || !file.size) return NextResponse.json({ error: "Choose a photo." }, { status: 400 });
  if (file.size > MAX_ATTACHMENT_BYTES) return NextResponse.json({ error: "Photos can be at most 8 MB." }, { status: 413 });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const name = cleanFileName(file.name || "photo.jpg");
  const type = attachmentType(bytes, name);
  if (!type || !IMAGE_TYPES.has(type)) return NextResponse.json({ error: "Only photos (JPEG, PNG, WebP, GIF) can be added to a job." }, { status: 415 });
  const size = imageSize(bytes, type);
  const caption = String(form?.get("caption") ?? "").trim().slice(0, 200) || null;
  const at = form?.get("at");
  const createdAt = typeof at === "string" && at ? actionTime(at, job.createdAt) : undefined;
  try {
    const r = await once(session, job.id, "PHOTO", offlineIdOf(request), async () => {
      const photo = await prisma.fieldJobPhoto.create({ data: { organizationId: session.organizationId, jobId: job.id, uploaderId: session.id, name, type, size: bytes.length, width: size?.width ?? null, height: size?.height ?? null, caption, data: bytes, ...(createdAt ? { createdAt } : {}) } });
      return { id: photo.id, url: `/api/jobs/photos/${photo.id}`, caption };
    });
    return NextResponse.json(r, { status: r.repeated ? 200 : 201 });
  } catch (error) { return jobError(error); }
}
