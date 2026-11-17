CREATE TYPE "IncidentSlaTier" AS ENUM ('TOTAL_DOWNTIME', 'MINOR', 'BASIC_SUPPORT');

CREATE TABLE "IncidentSlaPolicy" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "timeZone" VARCHAR(64),
    "workingDays" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
    "startTime" VARCHAR(5),
    "endTime" VARCHAR(5),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IncidentSlaPolicy_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "IncidentSlaTarget" (
    "policyId" UUID NOT NULL,
    "severity" "IncidentSeverity" NOT NULL,
    "tier" "IncidentSlaTier" NOT NULL,
    "targetMinutes" INTEGER NOT NULL,

    CONSTRAINT "IncidentSlaTarget_pkey" PRIMARY KEY ("policyId", "severity")
);

CREATE UNIQUE INDEX "IncidentSlaPolicy_organizationId_key" ON "IncidentSlaPolicy"("organizationId");
CREATE UNIQUE INDEX "IncidentSlaTarget_policyId_tier_key" ON "IncidentSlaTarget"("policyId", "tier");

ALTER TABLE "IncidentSlaPolicy"
ADD CONSTRAINT "IncidentSlaPolicy_organizationId_fkey"
FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "IncidentSlaTarget"
ADD CONSTRAINT "IncidentSlaTarget_policyId_fkey"
FOREIGN KEY ("policyId") REFERENCES "IncidentSlaPolicy"("id") ON DELETE CASCADE ON UPDATE CASCADE;
