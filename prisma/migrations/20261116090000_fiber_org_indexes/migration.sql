-- P6 speed fixes: organization-scoped loads of the fibre graph read whole tables
-- without these (docs/performance-baseline.md). Indexes only; no data change.
-- CreateIndex
CREATE INDEX "FiberEndpoint_organizationId_idx" ON "FiberEndpoint"("organizationId");

-- CreateIndex
CREATE INDEX "FiberConnection_organizationId_status_idx" ON "FiberConnection"("organizationId", "status");

-- CreateIndex
CREATE INDEX "FatPort_organizationId_idx" ON "FatPort"("organizationId");
