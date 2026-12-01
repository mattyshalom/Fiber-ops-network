import { NextResponse } from "next/server";
import { backupStatus } from "@/lib/backups";
import { requirePlatform } from "@/lib/platform";

/** GET /api/platform/backups — database backup health and the last 30 backups / restore tests (platform operator). */
export async function GET() {
  const { session, response } = await requirePlatform();
  if (!session) return response;
  return NextResponse.json(await backupStatus(), { headers: { "Cache-Control": "no-store" } });
}
