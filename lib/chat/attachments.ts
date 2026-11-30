import { prisma } from "@/lib/prisma";

/**
 * Files and photos in team chat (evidence). Pure checks here are unit-tested; the routes are
 * POST /api/chat/channels/:id/attachments (upload) and GET /api/chat/attachments/:id (download).
 *
 * The type comes from the file's first bytes, never from the browser. Allowed: photos (PNG, JPEG,
 * WebP, GIF), PDF, Office documents (Word, Excel, PowerPoint), ZIP / KMZ, and plain text (TXT,
 * CSV, LOG, JSON, KML, GPX). Never accepted: SVG, HTML, scripts or programs. Only photos are shown
 * in the page; everything else is downloaded.
 */

export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024; // under the 10 MB request limit, with room for the form
export const MAX_ATTACHMENTS_PER_MESSAGE = 6;
/** Uploads never attached to a message are removed after this long. */
export const UNSENT_HOURS = 24;

export const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const OFFICE: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip",
  kmz: "application/vnd.google-earth.kmz",
};
const TEXT: Record<string, string> = { txt: "text/plain", log: "text/plain", csv: "text/csv", json: "application/json", kml: "application/vnd.google-earth.kml+xml", gpx: "application/gpx+xml" };

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.slice(from, to));
const extension = (name: string) => (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? "").toLowerCase();

/** The type to store and serve, or null when the file is not allowed. */
export function attachmentType(bytes: Uint8Array, name: string): string | null {
  const b = bytes;
  if (b.length > 8 && b[0] === 0x89 && ascii(b, 1, 4) === "PNG") return "image/png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") return "image/webp";
  if (b.length > 6 && (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a")) return "image/gif";
  if (b.length > 5 && ascii(b, 0, 5) === "%PDF-") return "application/pdf";
  const ext = extension(name);
  if (b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return OFFICE[ext] ?? null;
  if (TEXT[ext] && isText(b)) return TEXT[ext];
  return null;
}

/** UTF-8 text without control bytes (other than tab, newlines), and nothing that looks like a web page. */
export function isText(b: Uint8Array) {
  for (const c of b.subarray(0, 64 * 1024)) if (c === 0 || (c < 0x09) || (c > 0x0d && c < 0x20 && c !== 0x1b)) return false;
  let decoded: string;
  try { decoded = new TextDecoder("utf-8", { fatal: true }).decode(b.subarray(0, 64 * 1024)); } catch { return false; }
  return !/<\s*(script|html|iframe|svg)\b/i.test(decoded);
}

/** A safe file name for display and download (no paths, no control characters). */
export function cleanFileName(name: string) {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[\u0000-\u001f\u007f"<>|*?:]/g, "").replace(/\s+/g, " ").trim().slice(-120);
  return clean || "file";
}

/** Width and height from a PNG / JPEG / GIF / WebP header (for the layout before the photo loads). */
export function imageSize(b: Uint8Array, type: string): { width: number; height: number } | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  try {
    if (type === "image/png" && b.length > 24) return { width: dv.getUint32(16), height: dv.getUint32(20) };
    if (type === "image/gif" && b.length > 10) return { width: dv.getUint16(6, true), height: dv.getUint16(8, true) };
    if (type === "image/webp" && b.length > 30) {
      const chunk = ascii(b, 12, 16);
      if (chunk === "VP8X") return { width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
      if (chunk === "VP8 ") return { width: dv.getUint16(26, true) & 0x3fff, height: dv.getUint16(28, true) & 0x3fff };
      if (chunk === "VP8L") { const v = dv.getUint32(21, true); return { width: (v & 0x3fff) + 1, height: ((v >> 14) & 0x3fff) + 1 }; }
    }
    if (type === "image/jpeg") {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i += 1; continue; }
        const marker = b[i + 1];
        const length = dv.getUint16(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: dv.getUint16(i + 7), height: dv.getUint16(i + 5) };
        i += 2 + length;
      }
    }
  } catch { /* a damaged header: no size */ }
  return null;
}

export type AttachmentMeta = { id: string; name: string; type: string; size: number; width: number | null; height: number | null; image: boolean; url: string };
export const presentAttachment = (a: { id: string; name: string; type: string; size: number; width: number | null; height: number | null }): AttachmentMeta =>
  ({ id: a.id, name: a.name, type: a.type, size: a.size, width: a.width, height: a.height, image: IMAGE_TYPES.has(a.type), url: `/api/chat/attachments/${a.id}` });

/** Remove uploads that were never sent (any user), now and then. */
export async function removeUnsent(now = new Date()) {
  await prisma.chatAttachment.deleteMany({ where: { messageId: null, createdAt: { lt: new Date(now.getTime() - UNSENT_HOURS * 3_600_000) } } });
}

