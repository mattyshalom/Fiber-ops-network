-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "modules" TEXT[] DEFAULT ARRAY['core', 'network', 'inventory', 'incidents', 'monitoring', 'subscribers', 'chat', 'kpi', 'insights', 'integrations']::TEXT[],
ADD COLUMN     "modulesChangedAt" TIMESTAMP(3);

