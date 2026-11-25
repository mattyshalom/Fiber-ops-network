import { NextResponse } from "next/server";
import { requireBilling, UUID } from "@/lib/billing/api";
import { deskCustomer } from "@/lib/billing/desk";

/** GET /api/billing/desk/customers/:id — the support desk's one-screen view of a customer. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const view = await deskCustomer(session.organizationId, id);
  if (!view) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  return NextResponse.json(view, { headers: { "Cache-Control": "no-store" } });
}
