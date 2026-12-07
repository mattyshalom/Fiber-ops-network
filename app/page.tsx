import { BrandStyle } from "@/app/brand-style";
import { getSession } from "@/lib/session";
import { flags } from "@/lib/feature-flags";
import { orgModules } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { sampleDataOf } from "@/lib/sample-data";
import { isPlatformOperator } from "@/lib/platform";
import { currentVersion } from "@/lib/app-version";
import { canManageUpdates } from "@/lib/updates";
import { twoFactorRequiredFor } from "@/lib/two-factor";
import { MapWorkspace } from "@/app/map-workspace";
import { Login } from "@/app/login";

export default async function Home() {
  const session = await getSession();
  if (!session) return <Login />;
  // Server switches AND this organization's modules (docs/p11-modules.md).
  const on = new Set(await orgModules(session.organizationId));
  const [org, me] = await Promise.all([
    prisma.organization.findUnique({ where: { id: session.organizationId }, select: { name: true, settings: true, logoUpdatedAt: true } }),
    prisma.user.findUnique({ where: { id: session.id }, select: { totpEnabledAt: true } }),
  ]);
  // The organization requires two-step sign-in for this role and it is not set up yet (docs/p13 T1).
  const twoFactorSetupRequired = twoFactorRequiredFor(session.role, org?.settings) && !me?.totpEnabledAt;
  const insights = on.has("insights");
  // Optional Grafana add-on (docs/p12-noc.md N5): a link for the platform operator only.
  const grafana = process.env.GRAFANA_URL?.trim() ?? "";
  const platformOperator = await isPlatformOperator(session);
  // One-click updates (docs/p14-updates.md): the server owner's administrators only.
  const canUpdate = await canManageUpdates(session);
  const grafanaUrl = platformOperator && /^https?:\/\/[^\s"<>]+$/.test(grafana) ? grafana : null;
  return <><BrandStyle settings={org?.settings} /><MapWorkspace
    user={{ id: session.id, name: session.name, email: session.email, role: session.role, fieldMapper: session.fieldMapper }}
    passwordSetByAdmin={session.passwordSetByAdmin}
    twoFactorSetupRequired={twoFactorSetupRequired}
    platformOperator={platformOperator}
    organization={{ name: org?.name ?? "", sampleData: !!sampleDataOf(org?.settings), logoUrl: org?.logoUpdatedAt ? `/api/organization/logo?v=${org.logoUpdatedAt.getTime()}` : null }}
    predictiveHealth={{ closures: insights && flags.p5DegradationJob, customers: insights && flags.p5SlaForecastJob }}
    otdrEnabled={insights && flags.p5OtdrParser}
    roiEnabled={insights && flags.p5RoiReports}
    webhooksEnabled={on.has("integrations")}
    nmsEnabled={on.has("monitoring")}
    chatEnabled={on.has("chat")}
    kpiEnabled={on.has("kpi")}
    billingEnabled={on.has("subscribers")}
    modules={[...on]}
    grafanaUrl={grafanaUrl}
    appVersion={currentVersion()}
    canUpdate={canUpdate}
  /></>;
}
