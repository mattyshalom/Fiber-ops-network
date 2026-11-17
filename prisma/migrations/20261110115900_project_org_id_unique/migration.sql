-- The composite foreign keys added from 20261110120000 onwards reference
-- Project("organizationId", "id"), which needs this unique index. It was
-- created on development databases outside the migration history, so fresh
-- databases could not be migrated. IF NOT EXISTS keeps it a no-op where it exists.
CREATE UNIQUE INDEX IF NOT EXISTS "Project_organizationId_id_key" ON "Project"("organizationId", "id");
