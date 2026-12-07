import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/api";
import { canManageUpdates, requestUpdate, updateOverview, UpdateError } from "@/lib/updates";

/** One-click updates (docs/p14-updates.md): what is installed, what is available, and progress. */
export const dynamic = "force-dynamic";

const denied = () => NextResponse.json({ error: "Only the administrators of the organization that runs this server can update it." }, { status: 403 });

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!(await canManageUpdates(session))) return denied();
  return NextResponse.json(await updateOverview(), { headers: { "Cache-Control": "no-store" } });
}

const requestSchema = z.object({ version: z.string().trim().min(5).max(20), when: z.enum(["now", "tonight"]) });

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!(await canManageUpdates(session))) return denied();
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose a version, and now or tonight." }, { status: 400 });
  try {
    const update = await requestUpdate(session, parsed.data);
    return NextResponse.json({ id: String(update.id), runAt: update.runAt.toISOString() }, { status: 201 });
  } catch (error) {
    if (error instanceof UpdateError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
