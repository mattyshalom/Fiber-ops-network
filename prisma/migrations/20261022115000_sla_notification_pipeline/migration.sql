CREATE TYPE "IncidentSlaNotificationChannel" AS ENUM ('EMAIL', 'WHATSAPP');
CREATE TYPE "IncidentSlaNotificationStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'WAITING_CONFIGURATION', 'CANCELLED');

ALTER TABLE "User"
ADD COLUMN "phoneNumber" VARCHAR(16),
ADD COLUMN "whatsappOptIn" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "IncidentSlaPolicy"
ADD COLUMN "workerHeartbeatAt" TIMESTAMP(3),
ADD COLUMN "workerTwilioConfigured" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "IncidentSlaNotification" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "recipientId" UUID NOT NULL,
    "channel" "IncidentSlaNotificationChannel" NOT NULL,
    "status" "IncidentSlaNotificationStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "lastSentAt" TIMESTAMP(3),
    "nextAttemptAt" TIMESTAMP(3),
    "lastError" VARCHAR(240),

    CONSTRAINT "IncidentSlaNotification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "IncidentSlaNotification_incidentId_recipientId_channel_key"
ON "IncidentSlaNotification"("incidentId", "recipientId", "channel");
CREATE INDEX "IncidentSlaNotification_status_nextAttemptAt_idx"
ON "IncidentSlaNotification"("status", "nextAttemptAt");
CREATE INDEX "IncidentSlaNotification_organizationId_createdAt_idx"
ON "IncidentSlaNotification"("organizationId", "createdAt");

ALTER TABLE "IncidentSlaNotification"
ADD CONSTRAINT "IncidentSlaNotification_organizationId_fkey"
FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "IncidentSlaNotification"
ADD CONSTRAINT "IncidentSlaNotification_incidentId_fkey"
FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "IncidentSlaNotification"
ADD CONSTRAINT "IncidentSlaNotification_recipientId_fkey"
FOREIGN KEY ("recipientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
