import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { forbiddenAdmin, isAdminRole, requireSession } from "@/lib/api";
import { incidentSlaTiers, isValidTimeZone } from "@/lib/incident-sla";
import { incidentSlaRepeatIntervalMinutes } from "@/lib/incident-sla-notifications";
import { prisma } from "@/lib/prisma";

const severities = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
const tiers = ["TOTAL_DOWNTIME", "MINOR", "BASIC_SUPPORT"] as const;
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const targetSchema = z.object({
  severity: z.enum(severities),
  tier: z.enum(tiers).nullable(),
  targetMinutes: z.number().int().positive().max(525600).nullable(),
}).refine((target) => (target.tier === null) === (target.targetMinutes === null), {
  message: "Choose both a target tier and duration, or leave both unset.",
});

const updateSchema = z.object({
  enabled: z.boolean(),
  timeZone: z.string().trim().max(64),
  workingDays: z.array(z.number().int().min(0).max(6)).max(7),
  startTime: z.union([z.literal(""), z.string().regex(timePattern)]),
  endTime: z.union([z.literal(""), z.string().regex(timePattern)]),
  targets: z.array(targetSchema).length(severities.length),
}).refine(({ workingDays }) => new Set(workingDays).size === workingDays.length, {
  message: "Working days must not be repeated.",
  path: ["workingDays"],
}).refine(({ targets }) => new Set(targets.map(({ severity }) => severity)).size === severities.length, {
  message: "Provide exactly one target row for each severity.",
  path: ["targets"],
}).refine(({ targets }) => {
  const mapped = targets.flatMap(({ tier }) => tier ? [tier] : []);
  return new Set(mapped).size === mapped.length;
}, {
  message: "Each target profile can be mapped to only one severity.",
  path: ["targets"],
}).superRefine((policy, context) => {
  if (!policy.enabled) return;
  if (!isValidTimeZone(policy.timeZone)) {
    context.addIssue({ code: "custom", message: "Enter a valid IANA time zone.", path: ["timeZone"] });
  }
  if (!policy.workingDays.length) {
    context.addIssue({ code: "custom", message: "Select at least one working day.", path: ["workingDays"] });
  }
  if (!policy.startTime || !policy.endTime || policy.startTime >= policy.endTime) {
    context.addIssue({ code: "custom", message: "Set a working-hours range where the end is after the start.", path: ["startTime"] });
  }
  if (!policy.targets.some(({ tier }) => tier)) {
    context.addIssue({ code: "custom", message: "Map at least one target profile to an incident severity.", path: ["targets"] });
  }
});

const selectPolicy = {
  targets: { orderBy: { severity: "asc" as const } },
} satisfies Prisma.IncidentSlaPolicyInclude;

function formatPolicy(policy: Prisma.IncidentSlaPolicyGetPayload<{ include: typeof selectPolicy }> | null) {
  const targets = new Map(policy?.targets.map((target) => [target.severity, target]) ?? []);
  return {
    enabled: policy?.enabled ?? false,
    timeZone: policy?.timeZone ?? "",
    workingDays: policy?.workingDays ?? [],
    startTime: policy?.startTime ?? "",
    endTime: policy?.endTime ?? "",
    updatedAt: policy?.updatedAt ?? null,
    workerHeartbeatAt: policy?.workerHeartbeatAt ?? null,
    tiers: incidentSlaTiers,
    targets: severities.map((severity) => {
      const target = targets.get(severity);
      return {
        severity,
        tier: target?.tier ?? null,
        targetMinutes: target?.targetMinutes ?? null,
      };
    }),
  };
}

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  const [policy, recentNotifications] = await Promise.all([
    prisma.incidentSlaPolicy.findUnique({
      where: { organizationId: session.organizationId },
      include: selectPolicy,
    }),
    prisma.incidentSlaNotification.findMany({
      where: { organizationId: session.organizationId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 12,
      select: {
        id: true,
        channel: true,
        status: true,
        createdAt: true,
        lastSentAt: true,
        incident: { select: { title: true, asset: { select: { code: true } }, device: { select: { name: true } } } },
        recipient: { select: { displayName: true } },
      },
    }),
  ]);
  return NextResponse.json({
    ...formatPolicy(policy),
    delivery: {
      twilioConfigured: policy?.workerHeartbeatAt ? policy.workerTwilioConfigured : null,
      emailProviderConfigured: false,
      repeatIntervalMinutes: incidentSlaRepeatIntervalMinutes,
      workerHeartbeatAt: policy?.workerHeartbeatAt ?? null,
      recentNotifications,
    },
  });
}

export async function PUT(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();

  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Incident SLA settings are invalid.", issues: parsed.error.issues }, { status: 400 });
  }
  const input = parsed.data;
  const activeTargets = input.targets.flatMap((target) => target.tier && target.targetMinutes !== null
    ? [{ severity: target.severity, tier: target.tier, targetMinutes: target.targetMinutes }]
    : []);

  const saved = await prisma.$transaction(async (tx) => {
    const policy = await tx.incidentSlaPolicy.upsert({
      where: { organizationId: session.organizationId },
      create: {
        organizationId: session.organizationId,
        enabled: input.enabled,
        timeZone: input.timeZone || null,
        workingDays: input.workingDays,
        startTime: input.startTime || null,
        endTime: input.endTime || null,
      },
      update: {
        enabled: input.enabled,
        timeZone: input.timeZone || null,
        workingDays: input.workingDays,
        startTime: input.startTime || null,
        endTime: input.endTime || null,
      },
    });
    await tx.incidentSlaTarget.deleteMany({ where: { policyId: policy.id } });
    if (activeTargets.length) {
      await tx.incidentSlaTarget.createMany({
        data: activeTargets.map(({ severity, tier, targetMinutes }) => ({
          policyId: policy.id,
          severity,
          tier,
          targetMinutes,
        })),
      });
    }
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId,
        actorId: session.id,
        action: "INCIDENT_SLA_POLICY_UPDATED",
        entityType: "IncidentSlaPolicy",
        entityId: policy.id,
        details: {
          label: "Incident SLA policy",
          searchText: `Incident SLA policy ${input.enabled ? "enabled" : "disabled"}`,
          changes: {
            enabled: { to: input.enabled },
            timeZone: { to: input.timeZone || null },
            workingDays: { to: input.workingDays },
            workingHours: { to: `${input.startTime || "unset"}–${input.endTime || "unset"}` },
            targets: { to: activeTargets.map(({ severity, tier, targetMinutes }) => ({ severity, tier, targetMinutes })) },
          },
        },
      },
    });
    return tx.incidentSlaPolicy.findUnique({ where: { id: policy.id }, include: selectPolicy });
  });
  return NextResponse.json(formatPolicy(saved));
}
