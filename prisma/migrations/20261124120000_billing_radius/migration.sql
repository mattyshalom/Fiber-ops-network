-- P9 B1 (docs/p9-billing.md): plans, RADIUS routers, subscriptions, and the "radius" schema FreeRADIUS reads.

CREATE TYPE "SubscriptionStatus" AS ENUM ('PENDING', 'ACTIVE', 'GRACE', 'SUSPENDED', 'TERMINATED');

CREATE TYPE "AccessType" AS ENUM ('PPPOE', 'STATIC');

CREATE TABLE "BillingPlan" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "downloadKbps" INTEGER NOT NULL,
    "uploadKbps" INTEGER NOT NULL,
    "priceKobo" INTEGER NOT NULL,
    "vatPercent" DOUBLE PRECISION NOT NULL DEFAULT 7.5,
    "vatInclusive" BOOLEAN NOT NULL DEFAULT true,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BillingPlan_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RadiusNas" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "ipAddress" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "coaPort" INTEGER NOT NULL DEFAULT 3799,
    "nmsDeviceId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RadiusNas_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Subscription" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "accessType" "AccessType" NOT NULL DEFAULT 'PPPOE',
    "username" TEXT,
    "ntHash" TEXT,
    "staticIp" TEXT,
    "nasId" UUID,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'PENDING',
    "statusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidUntil" TIMESTAMP(3),
    "graceDays" INTEGER NOT NULL DEFAULT 2,
    "neverSuspend" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SubscriptionEvent" (
    "id" BIGSERIAL NOT NULL,
    "organizationId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "fromStatus" "SubscriptionStatus",
    "toStatus" "SubscriptionStatus",
    "actorId" UUID,
    "reason" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubscriptionEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BillingPlan_organizationId_name_key" ON "BillingPlan"("organizationId", "name");

CREATE UNIQUE INDEX "RadiusNas_ipAddress_key" ON "RadiusNas"("ipAddress");

CREATE UNIQUE INDEX "RadiusNas_organizationId_name_key" ON "RadiusNas"("organizationId", "name");

CREATE UNIQUE INDEX "Subscription_username_key" ON "Subscription"("username");

CREATE INDEX "Subscription_organizationId_status_idx" ON "Subscription"("organizationId", "status");

CREATE INDEX "Subscription_customerId_idx" ON "Subscription"("customerId");

CREATE INDEX "Subscription_organizationId_paidUntil_idx" ON "Subscription"("organizationId", "paidUntil");

CREATE INDEX "SubscriptionEvent_subscriptionId_at_idx" ON "SubscriptionEvent"("subscriptionId", "at");

ALTER TABLE "BillingPlan" ADD CONSTRAINT "BillingPlan_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "RadiusNas" ADD CONSTRAINT "RadiusNas_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_planId_fkey" FOREIGN KEY ("planId") REFERENCES "BillingPlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_nasId_fkey" FOREIGN KEY ("nasId") REFERENCES "RadiusNas"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "SubscriptionEvent" ADD CONSTRAINT "SubscriptionEvent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "SubscriptionEvent" ADD CONSTRAINT "SubscriptionEvent_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- RADIUS schema. FreeRADIUS logs in as its own role ("radius", created by
-- `npm run radius-db-role`), which can read only these views and write only
-- accounting. Column names follow FreeRADIUS 3.2's PostgreSQL schema.
-- NOTE: the views read "Subscription", "BillingPlan" and "RadiusNas"; a later
-- migration changing the columns they use must drop and recreate the views.
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS radius;

-- Check items: the NT hash (MS-CHAPv2; PAP is refused), one session at a time,
-- and an explicit reject for services that are not live.
CREATE VIEW radius.radcheck AS
  SELECT 1 AS id, s.username, 'NT-Password'::text AS attribute, ':='::varchar(2) AS op, ('0x' || s."ntHash")::text AS value
    FROM public."Subscription" s
   WHERE s."accessType" = 'PPPOE' AND s.username IS NOT NULL AND s."ntHash" IS NOT NULL AND s.status IN ('ACTIVE', 'GRACE', 'SUSPENDED')
  UNION ALL
  SELECT 2, s.username, 'Simultaneous-Use', ':=', '1'
    FROM public."Subscription" s
   WHERE s."accessType" = 'PPPOE' AND s.username IS NOT NULL AND s."ntHash" IS NOT NULL AND s.status IN ('ACTIVE', 'GRACE', 'SUSPENDED')
  UNION ALL
  SELECT 3, s.username, 'Auth-Type', ':=', 'Reject'
    FROM public."Subscription" s
   WHERE s."accessType" = 'PPPOE' AND s.username IS NOT NULL AND (s.status IN ('PENDING', 'TERMINATED') OR s."ntHash" IS NULL);

-- Reply items. Live: the plan's speed (MikroTik rate limit is upload/download
-- as seen from the customer), a fixed address if any. Suspended: the walled
-- garden address list and a low rate, so only the payment page works.
CREATE VIEW radius.radreply AS
  SELECT 10 AS id, s.username, 'Mikrotik-Rate-Limit'::text AS attribute, ':='::varchar(2) AS op, (p."uploadKbps" || 'k/' || p."downloadKbps" || 'k')::text AS value
    FROM public."Subscription" s JOIN public."BillingPlan" p ON p.id = s."planId"
   WHERE s."accessType" = 'PPPOE' AND s.username IS NOT NULL AND s.status IN ('ACTIVE', 'GRACE')
  UNION ALL
  SELECT 11, s.username, 'Framed-IP-Address', ':=', s."staticIp"
    FROM public."Subscription" s
   WHERE s."accessType" = 'PPPOE' AND s.username IS NOT NULL AND s."staticIp" IS NOT NULL AND s.status IN ('ACTIVE', 'GRACE', 'SUSPENDED')
  UNION ALL
  SELECT 12, s.username, 'Acct-Interim-Interval', ':=', '300'
    FROM public."Subscription" s
   WHERE s."accessType" = 'PPPOE' AND s.username IS NOT NULL AND s.status IN ('ACTIVE', 'GRACE', 'SUSPENDED')
  UNION ALL
  SELECT 20, s.username, 'Mikrotik-Address-List', ':=', 'fo-suspended'
    FROM public."Subscription" s
   WHERE s."accessType" = 'PPPOE' AND s.username IS NOT NULL AND s.status = 'SUSPENDED'
  UNION ALL
  SELECT 21, s.username, 'Mikrotik-Rate-Limit', ':=', '512k/512k'
    FROM public."Subscription" s
   WHERE s."accessType" = 'PPPOE' AND s.username IS NOT NULL AND s.status = 'SUSPENDED';

-- Groups are not used (read_groups = no); empty views keep the standard queries valid.
CREATE VIEW radius.radusergroup AS SELECT NULL::int AS id, NULL::text AS username, NULL::text AS groupname, 0 AS priority WHERE false;
CREATE VIEW radius.radgroupcheck AS SELECT NULL::int AS id, NULL::text AS groupname, NULL::text AS attribute, NULL::varchar(2) AS op, NULL::text AS value WHERE false;
CREATE VIEW radius.radgroupreply AS SELECT NULL::int AS id, NULL::text AS groupname, NULL::text AS attribute, NULL::varchar(2) AS op, NULL::text AS value WHERE false;

-- RADIUS clients (read when FreeRADIUS starts).
CREATE VIEW radius.nas AS
  SELECT (row_number() OVER (ORDER BY n."createdAt"))::int AS id, n."ipAddress"::text AS nasname, n.name AS shortname, 'other'::text AS type,
         NULL::int AS ports, n.secret, NULL::text AS server, NULL::text AS community, n.name AS description
    FROM public."RadiusNas" n;

-- Accounting, written by FreeRADIUS (standard 3.2 layout).
CREATE TABLE radius.radacct (
  radacctid bigserial PRIMARY KEY,
  acctsessionid text NOT NULL,
  acctuniqueid text NOT NULL UNIQUE,
  username text,
  realm text,
  nasipaddress inet NOT NULL,
  nasportid text,
  nasporttype text,
  acctstarttime timestamp with time zone,
  acctupdatetime timestamp with time zone,
  acctstoptime timestamp with time zone,
  acctinterval bigint,
  acctsessiontime bigint,
  acctauthentic text,
  connectinfo_start text,
  connectinfo_stop text,
  acctinputoctets bigint,
  acctoutputoctets bigint,
  calledstationid text,
  callingstationid text,
  acctterminatecause text,
  servicetype text,
  framedprotocol text,
  framedipaddress inet,
  framedipv6address inet,
  framedipv6prefix inet,
  framedinterfaceid text,
  delegatedipv6prefix inet,
  class text
);
CREATE INDEX radacct_active_session_idx ON radius.radacct (acctuniqueid) WHERE acctstoptime IS NULL;
CREATE INDEX radacct_bulk_close ON radius.radacct (nasipaddress, acctstarttime) WHERE acctstoptime IS NULL;
CREATE INDEX radacct_start_user_idx ON radius.radacct (acctstarttime, username);
CREATE INDEX radacct_open_user_idx ON radius.radacct (username) WHERE acctstoptime IS NULL;
CREATE INDEX radacct_class_idx ON radius.radacct (class);

CREATE TABLE radius.radpostauth (
  id bigserial PRIMARY KEY,
  username text NOT NULL,
  pass text,
  reply text,
  calledstationid text,
  callingstationid text,
  authdate timestamp with time zone NOT NULL DEFAULT now(),
  class text
);
CREATE INDEX radpostauth_username_idx ON radius.radpostauth (username, authdate);

-- When a router restarts (Accounting-On/Off), its open sessions are closed.
CREATE TABLE radius.nasreload (
  nasipaddress inet PRIMARY KEY,
  reloadtime timestamp with time zone NOT NULL
);
