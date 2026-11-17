import { IncidentStatus, IncidentTeam, IncidentSeverity, IncidentCategory, Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canViewIncidentQueue, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const reportStatuses = ["ALL", "OPEN", "ACKNOWLEDGED", "IN_PROGRESS", "AWAITING_CUSTOMER", "RESOLVED", "CLOSED"] as const;
const reportSeverities = ["ALL", "LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(value: string | undefined) {
  if (!value || !datePattern.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const querySchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  status: z.union([z.literal("ALL"), z.nativeEnum(IncidentStatus)]).optional(),
  severity: z.union([z.literal("ALL"), z.nativeEnum(IncidentSeverity)]).optional(),
  format: z.enum(["json", "csv"]).optional(),
});

export async function GET(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canViewIncidentQueue(session.role)) {
    return NextResponse.json({ error: "Your role cannot access incident reports." }, { status: 403 });
  }

  const params = Object.fromEntries(new URL(request.url).searchParams);
  const parsed = querySchema.safeParse(params);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Incident report filters are invalid." }, { status: 400 });
  }

  const { from, to, status, severity, format } = parsed.data;
  const where: Prisma.IncidentWhereInput = { organizationId: session.organizationId };

  const createdAt: Prisma.DateTimeFilter = {};
  if (from && isValidDate(from)) createdAt.gte = new Date(`${from}T00:00:00.000Z`);
  if (to && isValidDate(to)) createdAt.lte = new Date(`${to}T23:59:59.999Z`);
  if (createdAt.gte || createdAt.lte) where.createdAt = createdAt;
  if (status && status !== "ALL") where.status = status;
  if (severity && severity !== "ALL") where.severity = severity;

  const incidents = await prisma.incident.findMany({
    where,
    include: { asset: true, region: true },
  });

  const total = incidents.length;
  const active = incidents.filter((i) => i.status !== "CLOSED" && i.status !== "RESOLVED").length;
  const awaitingCustomer = incidents.filter((i) => i.status === "AWAITING_CUSTOMER").length;
  const closed = incidents.filter((i) => i.status === "CLOSED").length;

  const avgDuration = incidents.filter((i) => i.resolvedAt).reduce((sum, i) => {
    const open = new Date(i.createdAt).getTime();
    const close = new Date(i.resolvedAt!).getTime();
    return sum + (close - open) / (1000 * 60 * 60);
  }, 0);
  const avgResolutionHours = total > 0 ? avgDuration / total / 60 : null;

  const statusBreakdown = incidents.reduce<Record<string, number>>((acc, i) => {
    acc[i.status] = (acc[i.status] ?? 0) + 1;
    return acc;
  }, {});

  const severityBreakdown = incidents.reduce<Record<string, number>>((acc, i) => {
    acc[i.severity] = (acc[i.severity] ?? 0) + 1;
    return acc;
  }, {});

  const categoryBreakdown = incidents.reduce<Record<string, number>>((acc, i) => {
    acc[i.category] = (acc[i.category] ?? 0) + 1;
    return acc;
  }, {});

  const topAssets = incidents
    .filter((i) => i.asset)
    .reduce<Record<string, number>>((acc, i) => {
      acc[i.asset!.code] = (acc[i.asset!.code] ?? 0) + 1;
      return acc;
    }, {});
  const topAssetCodes = Object.entries(topAssets)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);

  const regionCounts = incidents.reduce<Record<string, number>>((acc, i) => {
    acc[i.region?.name ?? "Unassigned"] = (acc[i.region?.name ?? "Unassigned"] ?? 0) + 1;
    return acc;
  }, {});

  const labels = {
    LOW: "Low",
    MEDIUM: "Medium",
    HIGH: "High",
    CRITICAL: "Critical",
  };

  const statusLabels = {
    OPEN: "Open",
    ACKNOWLEDGED: "Acknowledged",
    IN_PROGRESS: "In Progress",
    AWAITING_CUSTOMER: "Awaiting Customer",
    RESOLVED: "Resolved",
    CLOSED: "Closed",
  };

  const formattedTopAssets = topAssetCodes.map(([code, count]) => ({ code, count }));

  if (format === "csv") {
    const header = ["ID", "Title", "Status", "Severity", "Asset Code", "Asset Name", "Region", "Round", "Opened", "Resolved"];
    const rows = incidents.map((i) => [
      i.id,
      i.title,
      i.status,
      i.severity,
      i.asset?.code ?? "",
      i.asset?.name ?? "",
      i.region?.name ?? "",
      i.confirmationRound > 1 ? `${i.confirmationRound} · reopened` : String(i.confirmationRound ?? ""),
      i.createdAt instanceof Date ? i.createdAt.toISOString() : String(i.createdAt),
      i.resolvedAt instanceof Date ? i.resolvedAt.toISOString() : i.resolvedAt ? String(i.resolvedAt) : "",
    ]);
    const csv = [header, ...rows]
      .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    return new NextResponse(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store" } });
  }

  return NextResponse.json({
    filters: { from: from ?? null, to: to ?? null, status: status ?? "ALL", severity: severity ?? "ALL" },
    summary: {
      total,
      active,
      awaitingCustomer,
      closed,
      averageResolutionHours: avgResolutionHours,
      statusBreakdown,
      severityBreakdown,
      categoryBreakdown,
      topAssetCodes: formattedTopAssets,
      regionCounts,
      statusLabels,
      severityLabels: labels,
    },
    incidents: incidents.map((i) => ({
      id: i.id,
      title: i.title,
      status: i.status,
      currentTeam: i.currentTeam,
      severity: i.severity,
      category: i.category,
      confirmationRound: i.confirmationRound ?? 1,
      createdAt: i.createdAt,
      resolvedAt: i.resolvedAt,
      closedAt: i.closedAt,
      assignedTo: i.assignedToId ? { displayName: "Assigned" } : null,
      asset: i.asset ? { code: i.asset.code, name: i.asset.name } : { code: "—", name: "—" },
      region: i.region ? { name: i.region.name } : null,
      _count: { customers: 0, communications: 0 },
    })),
  }, { headers: { "Cache-Control": "no-store" } });
}
