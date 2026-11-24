import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBilling } from "@/lib/billing/api";
import { applyImport, ImportError, planImport } from "@/lib/billing/import";

const schema = z.object({
  action: z.enum(["preview", "apply"]),
  format: z.enum(["routeros", "csv"]),
  text: z.string().min(1).max(5_000_000),
  mapping: z.record(z.string(), z.string().uuid()).default({}),
  defaultPaidUntil: z.string().datetime({ offset: true }).nullable().default(null),
  disabled: z.enum(["SUSPENDED", "SKIP"]).default("SUSPENDED"),
  nasId: z.string().uuid().nullable().default(null),
});

/**
 * POST /api/billing/import — import existing PPPoE subscribers (administrators),
 * keeping their user names and passwords (docs/p9-billing.md §19). "preview"
 * changes nothing; "apply" writes customers and subscriptions only (no router
 * is contacted). Passwords come back from neither; the text is not stored.
 */
export async function POST(request: Request) {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid import." }, { status: 400 });
  const { action, format, text, ...options } = parsed.data;
  try {
    if (action === "preview") {
      const plan = await planImport(session.organizationId, { format, text }, options);
      // Rows go back without passwords.
      return NextResponse.json({ ...plan, rows: plan.rows.map((r) => ({ line: r.line, username: r.username, customer: r.customer, plan: r.plan, action: r.action, reason: r.reason, newCustomer: r.newCustomer, status: r.status })) });
    }
    return NextResponse.json(await applyImport(session.organizationId, { format, text }, options, session.id), { status: 201 });
  } catch (error) {
    if (error instanceof ImportError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
