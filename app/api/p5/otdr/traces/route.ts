import { NextResponse } from "next/server";
import { canAnalyzeOtdr, requireSession } from "@/lib/api";
import { flags } from "@/lib/feature-flags";
import { withOrgScope } from "@/lib/org-partitioning";
import { analyzeOtdrTrace, LaunchPointError, saveOtdrTrace } from "@/lib/otdr/analyze-trace";
import { parseOtdrText } from "@/lib/otdr/parse-text";
import { MAX_OTDR_FILE_BYTES, OtdrParseError } from "@/lib/otdr/types";
import { prisma } from "@/lib/prisma";
import { RATE_LIMITS, rateLimited } from "@/lib/rate-limit";

/**
 * GET  /api/p5/otdr/traces — the organization's 50 most recent traces.
 * POST /api/p5/otdr/traces — multipart upload: `file` (.txt/.csv event table)
 *      and `launchEndpointId` (strand end the OTDR was connected to). Parses,
 *      locates events on the documented fiber, finds faults and affected
 *      customers, stores everything and returns the analysis.
 *
 * Feature gate: P5_OTDR_PARSER_ENABLED (404 when off).
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const disabled = () => NextResponse.json({ error: "OTDR trace analysis is not enabled." }, { status: 404 });

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!flags.p5OtdrParser) return disabled();
  const traces = await prisma.otdrTrace.findMany({
    where: withOrgScope(session),
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true, fileName: true, format: true, wavelengthNm: true, faultCount: true, createdAt: true, analysis: true,
      uploadedBy: { select: { displayName: true } },
      faults: { select: { status: true } },
    },
  });
  return NextResponse.json(traces.map(({ analysis, faults, ...trace }) => {
    const a = analysis as { launch?: { label?: string; box?: { name?: string } | null }; faults?: Array<{ affected?: Array<{ id: string }> }> } | null;
    // Unique customers: one customer hit by several faults counts once.
    const affected = new Set((a?.faults ?? []).flatMap((f) => (f.affected ?? []).map((c) => c.id)));
    return {
      ...trace,
      launch: a?.launch?.label ?? null,
      launchBox: a?.launch?.box?.name ?? null,
      openFaults: faults.filter((f) => f.status !== "RESOLVED").length,
      affectedCustomers: affected.size,
    };
  }));
}

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!flags.p5OtdrParser) return disabled();
  if (!canAnalyzeOtdr(session.role)) return NextResponse.json({ error: "Your role cannot upload OTDR traces." }, { status: 403 });
  const limited = rateLimited(RATE_LIMITS.otdrUpload, session.id, "Too many OTDR analyses.");
  if (limited) return limited;

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  // Alternative to a file: the event table typed or pasted from the OTDR screen.
  const typed = form?.get("content");
  const launchEndpointId = String(form?.get("launchEndpointId") ?? "");
  const hasFile = file instanceof File && file.size > 0;
  const hasTyped = typeof typed === "string" && typed.trim().length > 0;
  if (!hasFile && !hasTyped) return NextResponse.json({ error: "Choose an OTDR trace file or type the event table." }, { status: 400 });
  const size = hasFile ? (file as File).size : Buffer.byteLength(typed as string, "utf8");
  if (size > MAX_OTDR_FILE_BYTES) return NextResponse.json({ error: "The trace is larger than 2 MB." }, { status: 413 });
  if (!UUID.test(launchEndpointId)) return NextResponse.json({ error: "Choose the strand end the OTDR was connected to." }, { status: 400 });

  const fileName = hasFile ? (file as File).name.slice(0, 200) || "trace.txt" : `typed-events-${new Date().toISOString().slice(0, 10)}.txt`;
  if (/\.sor$/i.test(fileName)) {
    return NextResponse.json({ error: "Telcordia .sor files are not supported yet. Export the event table as text or CSV, or type it in." }, { status: 415 });
  }
  const raw = hasFile ? Buffer.from(await (file as File).arrayBuffer()) : Buffer.from(typed as string, "utf8");
  if (raw.includes(0)) return NextResponse.json({ error: "This looks like a binary file. Upload the event table as text or CSV." }, { status: 415 });

  try {
    const trace = parseOtdrText(raw.toString("utf8"));
    const analysis = await analyzeOtdrTrace(session.organizationId, launchEndpointId, trace);
    const saved = await saveOtdrTrace({ organizationId: session.organizationId, actorId: session.id, fileName, rawContent: raw, trace, launchEndpointId, analysis });
    return NextResponse.json({ id: saved.id, fileName, format: trace.format, wavelengthNm: trace.wavelengthNm, createdAt: saved.createdAt, analysis }, { status: 201 });
  } catch (error) {
    if (error instanceof OtdrParseError) return NextResponse.json({ error: error.message, line: error.line ?? null }, { status: 422 });
    if (error instanceof LaunchPointError) return NextResponse.json({ error: error.message }, { status: 404 });
    throw error;
  }
}
