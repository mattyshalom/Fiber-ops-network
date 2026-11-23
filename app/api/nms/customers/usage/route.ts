import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms } from "@/lib/nms/api";
import { customersUsage, resolveUsageRange } from "@/lib/nms/customer-usage";

const schema = z.object({ hours: z.enum(["24", "168", "720"]).default("24").transform(Number) });

/** GET /api/nms/customers/usage?hours=24|168|720 — every customer with linked ports, busiest first. */
export async function GET(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const parsed = schema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Use hours=24, 168 or 720." }, { status: 400 });
  const range = resolveUsageRange({ hours: parsed.data.hours });
  return NextResponse.json({ hours: parsed.data.hours, customers: await customersUsage(session.organizationId, range) });
}
