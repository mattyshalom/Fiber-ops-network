CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TYPE "AssetStatus" AS ENUM ('PLANNED', 'INSTALLED', 'COMMISSIONED', 'DAMAGED', 'RETIRED');
CREATE TYPE "Ownership" AS ENUM ('OWNED', 'LEASED', 'PARTNER');
CREATE TYPE "ConnectionStatus" AS ENUM ('PROPOSED', 'COMMISSIONED', 'RETIRED');

CREATE TABLE "Organization" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'NETWORK_PLANNER',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Region" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    CONSTRAINT "Region_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Project" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "regionId" UUID,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Asset" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" "AssetStatus" NOT NULL DEFAULT 'PLANNED',
    "ownership" "Ownership" NOT NULL DEFAULT 'OWNED',
    "geometry" JSONB NOT NULL,
    "properties" JSONB NOT NULL DEFAULT '{}',
    "strandCount" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "geom" geometry(Geometry, 4326),
    CONSTRAINT "Asset_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FiberStrand" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "cableId" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'AVAILABLE',
    CONSTRAINT "FiberStrand_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FiberEndpoint" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "strandId" UUID NOT NULL,
    "end" TEXT NOT NULL,
    CONSTRAINT "FiberEndpoint_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FiberConnection" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "endpointAId" UUID NOT NULL,
    "endpointBId" UUID NOT NULL,
    "status" "ConnectionStatus" NOT NULL DEFAULT 'PROPOSED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FiberConnection_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AuditEvent" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "actorId" UUID,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "details" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "User_organizationId_email_key" ON "User"("organizationId", "email");
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE UNIQUE INDEX "Region_organizationId_name_key" ON "Region"("organizationId", "name");
CREATE UNIQUE INDEX "Project_organizationId_code_key" ON "Project"("organizationId", "code");
CREATE INDEX "Project_regionId_idx" ON "Project"("regionId");
CREATE UNIQUE INDEX "Asset_organizationId_code_key" ON "Asset"("organizationId", "code");
CREATE INDEX "Asset_organizationId_type_status_idx" ON "Asset"("organizationId", "type", "status");
CREATE INDEX "Asset_projectId_idx" ON "Asset"("projectId");
CREATE INDEX "Asset_geom_gix" ON "Asset" USING GIST ("geom");
CREATE UNIQUE INDEX "FiberStrand_cableId_number_key" ON "FiberStrand"("cableId", "number");
CREATE INDEX "FiberStrand_organizationId_cableId_idx" ON "FiberStrand"("organizationId", "cableId");
CREATE UNIQUE INDEX "FiberEndpoint_strandId_end_key" ON "FiberEndpoint"("strandId", "end");
CREATE UNIQUE INDEX "FiberConnection_endpointAId_key" ON "FiberConnection"("endpointAId");
CREATE UNIQUE INDEX "FiberConnection_endpointBId_key" ON "FiberConnection"("endpointBId");
CREATE INDEX "AuditEvent_organizationId_createdAt_idx" ON "AuditEvent"("organizationId", "createdAt");

ALTER TABLE "User" ADD CONSTRAINT "User_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Region" ADD CONSTRAINT "Region_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Project" ADD CONSTRAINT "Project_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Project" ADD CONSTRAINT "Project_regionId_fkey" FOREIGN KEY ("regionId") REFERENCES "Region"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FiberStrand" ADD CONSTRAINT "FiberStrand_cableId_fkey" FOREIGN KEY ("cableId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FiberEndpoint" ADD CONSTRAINT "FiberEndpoint_strandId_fkey" FOREIGN KEY ("strandId") REFERENCES "FiberStrand"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FiberConnection" ADD CONSTRAINT "FiberConnection_endpointAId_fkey" FOREIGN KEY ("endpointAId") REFERENCES "FiberEndpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FiberConnection" ADD CONSTRAINT "FiberConnection_endpointBId_fkey" FOREIGN KEY ("endpointBId") REFERENCES "FiberEndpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE OR REPLACE FUNCTION sync_asset_geometry() RETURNS trigger AS $$
BEGIN
  IF NEW."geometry" IS NOT NULL THEN
    NEW.geom := ST_SetSRID(ST_GeomFromGeoJSON(NEW."geometry"::text), 4326);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "Asset_geometry_sync" BEFORE INSERT OR UPDATE OF "geometry" ON "Asset"
FOR EACH ROW EXECUTE FUNCTION sync_asset_geometry();
