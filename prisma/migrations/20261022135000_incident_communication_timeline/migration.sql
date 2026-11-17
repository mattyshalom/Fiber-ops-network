CREATE TYPE "IncidentCommunicationChannel" AS ENUM (
    'PHONE',
    'EMAIL',
    'SMS',
    'WHATSAPP',
    'IN_PERSON',
    'OTHER'
);

CREATE TYPE "IncidentCommunicationDirection" AS ENUM ('OUTBOUND', 'INBOUND');

CREATE TYPE "IncidentCommunicationOutcome" AS ENUM (
    'ATTEMPTED',
    'NO_ANSWER',
    'LEFT_MESSAGE',
    'REACHED',
    'FOLLOW_UP_REQUESTED',
    'SERVICE_CONFIRMED',
    'SERVICE_STILL_DOWN'
);

CREATE TABLE "IncidentCommunication" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "confirmationRound" INTEGER NOT NULL DEFAULT 1,
    "customerId" UUID,
    "actorId" UUID,
    "channel" "IncidentCommunicationChannel" NOT NULL,
    "direction" "IncidentCommunicationDirection" NOT NULL,
    "outcome" "IncidentCommunicationOutcome" NOT NULL,
    "notes" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IncidentCommunication_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "IncidentCommunication_organizationId_incidentId_occurredAt_idx"
ON "IncidentCommunication"("organizationId", "incidentId", "occurredAt");

ALTER TABLE "IncidentCommunication"
ADD CONSTRAINT "IncidentCommunication_organizationId_fkey"
FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "IncidentCommunication"
ADD CONSTRAINT "IncidentCommunication_incidentId_fkey"
FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "IncidentCommunication"
ADD CONSTRAINT "IncidentCommunication_customerId_fkey"
FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "IncidentCommunication"
ADD CONSTRAINT "IncidentCommunication_actorId_fkey"
FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
