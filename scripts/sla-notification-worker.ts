import {
  IncidentSlaNotificationChannel,
  IncidentSlaNotificationStatus,
  IncidentStatus,
  Prisma,
} from "@prisma/client";
import { getIncidentSlaState, type IncidentSlaPolicy } from "@/lib/incident-sla";
import {
  incidentAlertRecipients,
  incidentSlaRepeatIntervalMinutes,
  incidentSlaWorkerLeaseMs,
  incidentSlaWorkerPollIntervalMs,
  notificationChannelsForRecipient,
  notificationRetryDelayMinutes,
  sendWhatsApp,
  slaAlertTemplateVariables,
  whatsappProviderConfig,
} from "@/lib/incident-sla-notifications";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { expirePortReservations } from "@/lib/reservations";
import { acquireWorkerLease } from "@/lib/worker-lease";

const notificationInclude = {
  incident: {
    include: {
      asset: { select: { code: true } },
      organization: { select: { incidentSlaPolicy: { include: { targets: true } } } },
    },
  },
  recipient: { select: { id: true, displayName: true, email: true, phoneNumber: true, whatsappOptIn: true } },
} satisfies Prisma.IncidentSlaNotificationInclude;

type DatabasePolicy = {
  enabled: boolean;
  timeZone: string | null;
  workingDays: number[];
  startTime: string | null;
  endTime: string | null;
  targets: IncidentSlaPolicy["targets"];
};

function usablePolicy(policy: DatabasePolicy | null): IncidentSlaPolicy | null {
  if (!policy?.enabled || !policy.timeZone || !policy.startTime || !policy.endTime) return null;
  return {
    enabled: true,
    timeZone: policy.timeZone,
    workingDays: policy.workingDays,
    startTime: policy.startTime,
    endTime: policy.endTime,
    targets: policy.targets,
  };
}

async function queueOverdueAlerts(now: Date) {
  const policies = await prisma.incidentSlaPolicy.findMany({
    where: { organization: moduleWhere("incidents") },
    include: { targets: true },
  });
  const twilioConfig = whatsappProviderConfig();
  let queued = 0;

  for (const policyRow of policies) {
    await prisma.incidentSlaPolicy.update({
      where: { id: policyRow.id },
      data: { workerHeartbeatAt: now, workerTwilioConfigured: Boolean(twilioConfig) },
    });
    if (!policyRow.enabled) continue;
    const policy = usablePolicy(policyRow);
    if (!policy) {
      console.error(`SLA policy for organization ${policyRow.organizationId} is enabled without a valid schedule.`);
      continue;
    }
    const [users, incidents] = await Promise.all([
      prisma.user.findMany({
        where: { organizationId: policyRow.organizationId, isActive: true },
        select: { id: true, role: true, email: true, phoneNumber: true, whatsappOptIn: true },
      }),
      prisma.incident.findMany({
        where: {
          organizationId: policyRow.organizationId,
          closedAt: null,
          status: { not: IncidentStatus.CLOSED },
        },
        select: {
          id: true,
          organizationId: true,
          title: true,
          severity: true,
          status: true,
          currentTeam: true,
          assignedToId: true,
          createdAt: true,
          closedAt: true,
          asset: { select: { code: true } },
        },
      }),
    ]);

    for (const incident of incidents) {
      const sla = getIncidentSlaState(incident, policy, now);
      if (!sla?.overdue) continue;
      const recipients = incidentAlertRecipients(incident, users);
      for (const recipient of recipients) {
        for (const channel of notificationChannelsForRecipient(recipient)) {
          const readyToSend = channel === IncidentSlaNotificationChannel.WHATSAPP && Boolean(twilioConfig);
          const status = readyToSend
            ? IncidentSlaNotificationStatus.PENDING
            : IncidentSlaNotificationStatus.WAITING_CONFIGURATION;
          const notification = await prisma.incidentSlaNotification.upsert({
            where: {
              incidentId_recipientId_channel: {
                incidentId: incident.id,
                recipientId: recipient.id,
                channel,
              },
            },
            create: {
              organizationId: incident.organizationId,
              incidentId: incident.id,
              recipientId: recipient.id,
              channel,
              status,
              nextAttemptAt: readyToSend ? now : null,
            },
            update: {},
          });
          if (notification.status === IncidentSlaNotificationStatus.CANCELLED
            || (readyToSend && notification.status === IncidentSlaNotificationStatus.WAITING_CONFIGURATION)) {
            await prisma.incidentSlaNotification.updateMany({
              where: { id: notification.id, status: notification.status },
              data: { status, nextAttemptAt: readyToSend ? now : null, lastError: null },
            });
          }
          queued += 1;
        }
      }
    }
  }
  return queued;
}

async function cancelInactiveNotifications(now: Date) {
  const notifications = await prisma.incidentSlaNotification.findMany({
    where: {
      status: {
        in: [
          IncidentSlaNotificationStatus.PENDING,
          IncidentSlaNotificationStatus.SENT,
          IncidentSlaNotificationStatus.WAITING_CONFIGURATION,
        ],
      },
    },
    include: notificationInclude,
  });
  let cancelled = 0;
  for (const notification of notifications) {
    const policy = usablePolicy(notification.incident.organization.incidentSlaPolicy);
    const sla = getIncidentSlaState(notification.incident, policy, now);
    const recipientEligible = notification.channel !== IncidentSlaNotificationChannel.WHATSAPP
      || Boolean(notification.recipient.phoneNumber && notification.recipient.whatsappOptIn);
    if (sla?.overdue && recipientEligible) continue;
    const result = await prisma.incidentSlaNotification.updateMany({
      where: { id: notification.id, status: notification.status },
      data: { status: IncidentSlaNotificationStatus.CANCELLED, nextAttemptAt: null },
    });
    cancelled += result.count;
  }
  return cancelled;
}

async function dispatchDueNotifications(now: Date) {
  await prisma.incidentSlaNotification.updateMany({
    where: {
      status: IncidentSlaNotificationStatus.SENDING,
      updatedAt: { lte: new Date(now.getTime() - incidentSlaWorkerLeaseMs) },
    },
    data: {
      status: IncidentSlaNotificationStatus.PENDING,
      nextAttemptAt: now,
      lastError: "Recovered an interrupted delivery attempt.",
    },
  });

  const due = await prisma.incidentSlaNotification.findMany({
    where: {
      status: { in: [IncidentSlaNotificationStatus.PENDING, IncidentSlaNotificationStatus.SENT] },
      nextAttemptAt: { lte: now },
    },
    orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }],
    take: 50,
    select: { id: true, status: true },
  });
  const twilioConfig = whatsappProviderConfig();
  let sent = 0;
  let failed = 0;

  for (const item of due) {
    const claimed = await prisma.incidentSlaNotification.updateMany({
      where: {
        id: item.id,
        status: item.status,
        nextAttemptAt: { lte: now },
      },
      data: { status: IncidentSlaNotificationStatus.SENDING, attempts: { increment: 1 } },
    });
    if (!claimed.count) continue;

    const notification = await prisma.incidentSlaNotification.findUnique({
      where: { id: item.id },
      include: notificationInclude,
    });
    if (!notification) continue;
    const policy = usablePolicy(notification.incident.organization.incidentSlaPolicy);
    const sla = getIncidentSlaState(notification.incident, policy, now);
    if (!sla?.overdue || notification.incident.status === IncidentStatus.CLOSED || notification.incident.closedAt) {
      await prisma.incidentSlaNotification.update({
        where: { id: notification.id },
        data: { status: IncidentSlaNotificationStatus.CANCELLED, nextAttemptAt: null },
      });
      continue;
    }
    if (notification.channel === IncidentSlaNotificationChannel.EMAIL) {
      await prisma.incidentSlaNotification.update({
        where: { id: notification.id },
        data: {
          status: IncidentSlaNotificationStatus.WAITING_CONFIGURATION,
          nextAttemptAt: null,
          lastError: "Email provider has not been selected.",
        },
      });
      continue;
    }
    if (!notification.recipient.phoneNumber || !notification.recipient.whatsappOptIn) {
      await prisma.incidentSlaNotification.update({
        where: { id: notification.id },
        data: { status: IncidentSlaNotificationStatus.CANCELLED, nextAttemptAt: null },
      });
      continue;
    }
    if (!twilioConfig) {
      await prisma.incidentSlaNotification.update({
        where: { id: notification.id },
        data: {
          status: IncidentSlaNotificationStatus.WAITING_CONFIGURATION,
          nextAttemptAt: null,
          lastError: "WhatsApp provider credentials are not configured.",
        },
      });
      continue;
    }

    const templateVariables = slaAlertTemplateVariables({
      assetCode: notification.incident.asset?.code ?? "—",
      incidentTitle: notification.incident.title,
      severity: notification.incident.severity,
      overdueMinutes: sla.elapsedMinutes - sla.targetMinutes,
    });
    try {
      await sendWhatsApp(twilioConfig, notification.recipient.phoneNumber, templateVariables);
      const sentAt = new Date();
      await prisma.incidentSlaNotification.update({
        where: { id: notification.id },
        data: {
          status: IncidentSlaNotificationStatus.SENT,
          lastSentAt: sentAt,
          nextAttemptAt: new Date(sentAt.getTime() + incidentSlaRepeatIntervalMinutes * 60_000),
          lastError: null,
        },
      });
      sent += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "WhatsApp provider request failed.";
      const delay = notificationRetryDelayMinutes(notification.attempts);
      await prisma.incidentSlaNotification.update({
        where: { id: notification.id },
        data: {
          status: IncidentSlaNotificationStatus.PENDING,
          nextAttemptAt: new Date(now.getTime() + delay * 60_000),
          lastError: message.slice(0, 240),
        },
      });
      console.error("SLA WhatsApp delivery failed.", {
        notificationId: notification.id,
        attempt: notification.attempts,
        error: message,
      });
      failed += 1;
    }
  }
  return { sent, failed };
}

async function expireStaleReservations(now: Date) {
  const organizations = await prisma.organization.findMany({ select: { id: true } });
  let expired = 0;
  for (const organization of organizations) {
    expired += await expirePortReservations(organization.id, prisma, now);
  }
  return expired;
}

async function runCycle(now = new Date()) {
  const queued = await queueOverdueAlerts(now);
  const cancelled = await cancelInactiveNotifications(now);
  const dispatch = await dispatchDueNotifications(now);
  const reservationsExpired = await expireStaleReservations(now);
  return { queued, cancelled, reservationsExpired, ...dispatch };
}

let stopRequested = false;
let wakeWorker: (() => void) | undefined;
function stopWorker() {
  stopRequested = true;
  wakeWorker?.();
}

process.once("SIGINT", stopWorker);
process.once("SIGTERM", stopWorker);

async function main() {
  // One running copy only: a second one would double-send or double-act (lib/worker-lease.ts).
  const lease = await acquireWorkerLease("sla-notification-worker");
  if (!lease) { process.exitCode = 1; await prisma.$disconnect(); return; }
  console.info(`SLA notification worker started; polling every ${incidentSlaWorkerPollIntervalMs / 1000}s (also lapses expired port reservations).`);
  while (!stopRequested) {
    try {
      const result = await runCycle();
      if (result.cancelled || result.sent || result.failed || result.reservationsExpired) {
        console.info("SLA notification cycle completed.", result);
      }
    } catch (error) {
      console.error("SLA notification cycle failed.", error instanceof Error ? error.message : "Unknown worker error.");
    }
    if (stopRequested) break;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        wakeWorker = undefined;
        resolve();
      }, incidentSlaWorkerPollIntervalMs);
      wakeWorker = () => {
        clearTimeout(timer);
        wakeWorker = undefined;
        resolve();
      };
    });
  }
  await prisma.$disconnect();
  console.info("SLA notification worker stopped.");
}

main().catch(async (error) => {
  console.error("SLA notification worker stopped unexpectedly.", error instanceof Error ? error.message : "Unknown worker error.");
  await prisma.$disconnect();
  process.exitCode = 1;
});
