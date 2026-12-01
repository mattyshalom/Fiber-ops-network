import { BrandStyle } from "@/app/brand-style";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { UsageChart, UsageFigures } from "@/app/usage-view";
import { customerUsage, findUsageLink, resolveUsageRange, thisMonth } from "@/lib/nms/customer-usage";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, RATE_LIMITS } from "@/lib/rate-limit";

/**
 * A customer's own bandwidth use, opened from a private link (docs/p7-nms.md §23).
 * No login: the unguessable link is the key. Read-only, rendered on the server,
 * only this customer's traffic; the link expires and can be revoked by staff.
 */
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your internet usage", robots: { index: false, follow: false } };

const RANGES = [{ key: "24h", label: "24 hours", hours: 24 }, { key: "7d", label: "7 days", hours: 168 }, { key: "30d", label: "30 days", hours: 720 }, { key: "month", label: "This month", hours: 0 }];

function Message({ title, text }: { title: string; text: string }) {
  return <main className="usage-page"><section className="usage-card usage-message"><h1>{title}</h1><p>{text}</p></section></main>;
}

export default async function UsagePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ range?: string }> }) {
  const { token } = await params;
  const { range: rangeKey = "24h" } = await searchParams;
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "unknown";
  if (!checkRateLimit(RATE_LIMITS.usageLinkView, ip).allowed) return <Message title="Please wait a moment" text="This page was opened many times in a short while. Try again in a minute." />;

  const link = await findUsageLink(token);
  if (!link || !(await hasModule(link.organizationId, "monitoring"))) return <Message title="This link is not valid" text="It may have expired or been withdrawn. Ask your provider for a new one." />;
  const chosen = RANGES.find((r) => r.key === rangeKey) ?? RANGES[0];
  const range = chosen.key === "month" ? resolveUsageRange({ period: thisMonth() }) : resolveUsageRange({ hours: chosen.hours });
  const usage = await customerUsage(link.organizationId, link.customerId, range);
  if (!usage) return <Message title="This link is not valid" text="Ask your provider for a new one." />;
  await prisma.customerUsageLink.update({ where: { id: link.id }, data: { views: { increment: 1 }, lastViewedAt: new Date() } }).catch(() => {});
  const timeZone = rollupTimeZone();

  return <main className="usage-page"><BrandStyle settings={link.organization.settings} />
    <section className="usage-card">
      <header className="usage-head">
        <div><span className="usage-eyebrow">{link.organization.name}</span><h1>Your internet usage</h1><p>{usage.customer.accountRef} · {usage.customer.name}</p></div>
        <nav className="usage-ranges" aria-label="Period">{RANGES.map((r) => <Link key={r.key} href={`?range=${r.key}`} className={r.key === chosen.key ? "active" : ""} aria-current={r.key === chosen.key ? "page" : undefined}>{r.label}</Link>)}</nav>
      </header>
      <UsageFigures stats={usage.stats} capacityBps={usage.capacityBps} />
      <UsageChart points={usage.points} timeZone={timeZone} />
      <footer className="usage-foot">
        <p>{usage.source === "RAW" ? "Measured every minute and averaged over 5 minutes." : usage.source === "HOUR" ? "Hourly averages: short bursts are smoothed." : "Daily averages."} The 95th percentile is the speed your connection stayed under 95 % of the time.</p>
        <p>Updated {new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date())} · this link works until {new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone }).format(link.expiresAt)}.</p>
      </footer>
    </section>
  </main>;
}
