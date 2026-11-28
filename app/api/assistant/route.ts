import { NextResponse } from "next/server";
import { z } from "zod";
import { canEditTopology, isAdminRole, requireSession } from "@/lib/api";
import { allSuggestions, applySuggestion, assistantContext, AssistantError, learnAndMeasure } from "@/lib/network-assistant";
import { prisma } from "@/lib/prisma";

/**
 * Network assistant (rules on this server, no outside AI service).
 *   GET  /api/assistant                       suggestions, what it learned, network health
 *   POST { action: "apply", keys: [...] }     apply one or several (recomputed now; administrators for most)
 *   POST { action: "dismiss", key, reason? }  hide one; the assistant remembers
 *   POST { action: "restore" }                show dismissed suggestions again
 */
const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("apply"), keys: z.array(z.string().min(3).max(300)).min(1).max(100) }),
  z.object({ action: z.literal("dismiss"), key: z.string().min(3).max(300), reason: z.string().trim().max(300).optional() }),
  z.object({ action: z.literal("restore") }),
]);

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canEditTopology(session.role) && !isAdminRole(session.role)) return NextResponse.json({ error: "Your role cannot use the network assistant." }, { status: 403 });
  const org = session.organizationId;
  const ctx = await assistantContext(org); // one picture of the network for the whole request
  const [list, learned, feedback] = await Promise.all([
    allSuggestions(org, ctx), learnAndMeasure(org, ctx),
    prisma.assistantFeedback.findMany({ where: { organizationId: org }, select: { key: true, kind: true, action: true } }),
  ]);
  const dismissed = new Set(feedback.filter((f) => f.action === "DISMISSED").map((f) => f.key));
  // Learn from what people did: kinds mostly dismissed sink to the bottom.
  const rate = new Map<string, { applied: number; dismissed: number }>();
  for (const f of feedback) { const r = rate.get(f.kind) ?? { applied: 0, dismissed: 0 }; if (f.action === "APPLIED") r.applied += 1; else r.dismissed += 1; rate.set(f.kind, r); }
  const unwanted = (kind: string) => { const r = rate.get(kind); return !!r && r.dismissed >= 3 && r.dismissed > r.applied * 2; };
  const visible = list.filter((s) => !dismissed.has(s.key));
  visible.sort((a, b) => Number(unwanted(a.kind)) - Number(unwanted(b.kind)));
  return NextResponse.json({
    suggestions: visible.map((s) => ({ ...s, lessLikely: unwanted(s.kind) })),
    hiddenCount: list.length - visible.length,
    canApplyAdmin: isAdminRole(session.role),
    ...learned,
    learning: { applied: feedback.filter((f) => f.action === "APPLIED").length, dismissed: feedback.filter((f) => f.action === "DISMISSED").length },
  });
}

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canEditTopology(session.role) && !isAdminRole(session.role)) return NextResponse.json({ error: "Your role cannot use the network assistant." }, { status: 403 });
  const parsed = postSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Unknown assistant action." }, { status: 400 });
  const org = session.organizationId;
  const input = parsed.data;
  if (input.action === "restore") {
    const r = await prisma.assistantFeedback.deleteMany({ where: { organizationId: org, action: "DISMISSED" } });
    return NextResponse.json({ restored: r.count });
  }
  if (input.action === "dismiss") {
    await prisma.assistantFeedback.create({ data: { organizationId: org, key: input.key, kind: input.key.split(":")[0], action: "DISMISSED", reason: input.reason || null, userId: session.id } });
    return NextResponse.json({ ok: true });
  }
  // Apply one by one, each recomputed against the records as they are now.
  const results: Array<{ key: string; ok: boolean; message: string }> = [];
  for (const key of input.keys) {
    try {
      const message = await applySuggestion(org, { id: session.id, admin: isAdminRole(session.role) }, key);
      await prisma.assistantFeedback.create({ data: { organizationId: org, key, kind: key.split(":")[0], action: "APPLIED", userId: session.id } });
      results.push({ key, ok: true, message });
    } catch (error) {
      if (error instanceof AssistantError) { results.push({ key, ok: false, message: error.message }); continue; }
      throw error;
    }
  }
  return NextResponse.json({ results }, { status: results.some((r) => r.ok) ? 200 : 409 });
}
