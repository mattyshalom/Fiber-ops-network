import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { canManageUpdates, requestCheck } from "@/lib/updates";

/** "Check now": the updater reads the release list at its next round (within a minute). */
export async function POST() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!(await canManageUpdates(session))) return NextResponse.json({ error: "Only the administrators of the organization that runs this server can update it." }, { status: 403 });
  await requestCheck();
  return NextResponse.json({ requested: true }, { status: 202 });
}
