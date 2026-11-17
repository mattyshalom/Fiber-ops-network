import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";

// ============================================================
// /api/offline-sync — DISABLED until offline sync is designed.
//
// The previous handler accepted unauthenticated requests and applied
// arbitrary field changes to Asset / AssetSurvey / Incident / InventoryItem
// rows by id, with no organization scoping, role check, field allow-list or
// optimistic-version check. It also called the browser-only IndexedDB queue
// (lib/offline-storage.ts) from the server. No client calls this route yet.
//
// A real implementation must, per change:
//   - require a session and a role allowed to edit that record type,
//   - update with `where: { id, organizationId, version: oldVersion }` and
//     report a conflict when no row matches,
//   - copy only an explicit allow-list of fields from `changes`,
//   - write an AuditEvent,
// and leave the IndexedDB queue bookkeeping to the client.
// ============================================================

const notAvailable = () =>
  NextResponse.json({ error: "Offline sync is not available yet." }, { status: 501 });

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  return notAvailable();
}

export async function POST() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  return notAvailable();
}

export async function DELETE() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  return notAvailable();
}
