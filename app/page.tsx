import { getSession } from "@/lib/session";
import { flags } from "@/lib/feature-flags";
import { MapWorkspace } from "@/app/map-workspace";
import { Login } from "@/app/login";

export default async function Home() {
  const session = await getSession();
  if (!session) return <Login />;
  return <MapWorkspace
    user={{ id: session.id, name: session.name, email: session.email, role: session.role }}
    passwordSetByAdmin={session.passwordSetByAdmin}
    predictiveHealth={{ closures: flags.p5DegradationJob, customers: flags.p5SlaForecastJob }}
    otdrEnabled={flags.p5OtdrParser}
    roiEnabled={flags.p5RoiReports}
    webhooksEnabled={flags.p5Webhooks}
    nmsEnabled={flags.nms}
    chatEnabled={flags.chat}
    kpiEnabled={flags.kpi}
    billingEnabled={flags.billing}
  />;
}
