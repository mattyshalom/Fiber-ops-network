import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PrintButton } from "@/app/usage-print-button";
import { DailyTable, UsageChart, UsageFigures } from "@/app/usage-view";
import { hasModule } from "@/lib/modules";
import { shiftPeriod, periodLabel, PERIOD_RE } from "@/lib/kpi/periods";
import { customerUsage, resolveUsageRange, thisMonth } from "@/lib/nms/customer-usage";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";

/**
 * Monthly bandwidth statement for a customer (docs/p7-nms.md §23): staff open it,
 * then print or save it as PDF and send it. Shows only the customer's own traffic.
 */
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Bandwidth usage statement", robots: { index: false, follow: false } };

export default async function CustomerReport({ params, searchParams }: { params: Promise<{ customerId: string }>; searchParams: Promise<{ period?: string }> }) {
  const session = await getSession();
  if (!session) redirect("/");
  if (!(await hasModule(session.organizationId, "monitoring"))) notFound();
  const { customerId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(customerId)) notFound();
  const { period: requested } = await searchParams;
  // Statements are usually for the last complete month.
  const period = requested && PERIOD_RE.test(requested) ? requested : shiftPeriod(thisMonth(), -1);
  const usage = await customerUsage(session.organizationId, customerId, resolveUsageRange({ period }));
  if (!usage) notFound();
  const org = await prisma.organization.findUnique({ where: { id: session.organizationId }, select: { name: true } });
  const timeZone = rollupTimeZone();
  const months = Array.from({ length: 12 }, (_, i) => shiftPeriod(thisMonth(), -i));

  return <main className="usage-page usage-report">
    <div className="usage-toolbar">
      <Link className="soft-button" href="/">Back to FiberOps</Link>
      <nav className="usage-ranges" aria-label="Month">{months.slice(0, 6).map((m) => <Link key={m} href={`?period=${m}`} className={m === period ? "active" : ""} aria-current={m === period ? "page" : undefined}>{periodLabel(m)}</Link>)}</nav>
      <PrintButton />
    </div>
    <section className="usage-card">
      <header className="usage-head">
        <div><span className="usage-eyebrow">{org?.name}</span><h1>Bandwidth usage statement</h1><p>{usage.customer.accountRef} · {usage.customer.name}</p></div>
        <div className="usage-period"><span>Period</span><strong>{periodLabel(period)}</strong>{period === thisMonth() && <small>month in progress</small>}</div>
      </header>
      <UsageFigures stats={usage.stats} capacityBps={usage.capacityBps} />
      <UsageChart points={usage.points} timeZone={timeZone} title="Download and upload over the month" />
      {usage.daily && usage.daily.length > 0 && <><h2 className="usage-h2">Day by day</h2><DailyTable days={usage.daily} /></>}
      <footer className="usage-foot">
        <p>{usage.ports.length} service port{usage.ports.length === 1 ? "" : "s"}{usage.capacityBps ? ` · connection speed ${Math.round(usage.capacityBps / 1e6).toLocaleString()} Mb/s` : ""}. {usage.source === "DAY" ? "Daily averages." : "Hourly averages: short bursts are smoothed."} The 95th percentile is the speed the connection stayed under 95 % of the time, the usual basis for usage-based billing.</p>
        <p>Prepared {new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone }).format(new Date())} by {session.name}.</p>
      </footer>
    </section>
  </main>;
}
