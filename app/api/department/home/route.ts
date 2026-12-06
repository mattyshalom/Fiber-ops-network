import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { departmentHome } from "@/lib/department-home";

/** GET /api/department/home — the signed-in person's department dashboard (lib/department-home.ts). */
export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const home = await departmentHome({ id: session.id, role: session.role, organizationId: session.organizationId });
  if (!home) return NextResponse.json({ error: "This role has no department dashboard." }, { status: 404 });
  return NextResponse.json(home, { headers: { "Cache-Control": "no-store" } });
}
