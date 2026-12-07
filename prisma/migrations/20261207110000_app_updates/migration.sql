-- App updates (docs/p14-updates.md): releases found by the server's updater, and the updates an
-- administrator asked for. Additive only.

CREATE TABLE "AppRelease" (
    "version" TEXT NOT NULL,
    "publishedAt" TIMESTAMPTZ(3) NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'NORMAL',
    "notes" JSONB NOT NULL,
    "image" TEXT NOT NULL,
    "minFrom" TEXT,
    "foundAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AppRelease_pkey" PRIMARY KEY ("version")
);

CREATE TABLE "AppUpdate" (
    "id" BIGSERIAL NOT NULL,
    "version" TEXT NOT NULL,
    "fromVersion" TEXT NOT NULL,
    "runAt" TIMESTAMPTZ(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "step" TEXT,
    "log" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT,
    "requestedById" UUID,
    "requestedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "AppUpdate_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AppUpdate_status_runAt_idx" ON "AppUpdate"("status", "runAt");

-- At most one update waiting or running at a time.
CREATE UNIQUE INDEX "AppUpdate_one_active" ON "AppUpdate" ((true)) WHERE "status" IN ('SCHEDULED', 'RUNNING');

ALTER TABLE "AppUpdate" ADD CONSTRAINT "AppUpdate_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
