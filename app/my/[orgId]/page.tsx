import { BrandStyle } from "@/app/brand-style";
import type { Metadata } from "next";
import Link from "next/link";
import { ConnectionCheck, LiveTraffic, PlanChanger, PortalActions, PortalSignIn, PreviewBanner, SpeedTest, SupportTickets, TermChooser } from "@/app/my-portal";
import { connectionCheck } from "@/lib/billing/connection-check";
import { customerBotLink } from "@/lib/billing/customer-telegram";
import { customerSession } from "@/lib/billing/portal";
import { portalData, type PortalData } from "@/lib/billing/portal-data";
import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * The customer's own page (docs/p9-billing.md §17–18). Signed in with the
 * account number and a code by WhatsApp (or e-mail). Tabs: overview (period
 * progress, outages, wallet and paying, services, plan change), usage and speed
 * (live traffic, speed test, sessions, months), support (requests), payments.
 */
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "My account", robots: { index: false, follow: false } };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TZ = "Africa/Lagos";

const naira = (kobo: number) => `${kobo < 0 ? "−" : ""}₦${(Math.abs(kobo) / 100).toLocaleString("en-NG", { minimumFractionDigits: kobo % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const speed = (kbps: number) => (kbps >= 1000 ? `${+(kbps / 1000).toFixed(kbps % 1000 ? 1 : 0)} Mb/s` : `${kbps} kb/s`);
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: TZ }) : "—");
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: TZ }) : "—");
const size = (b: number) => (b >= 1e12 ? `${(b / 1e12).toFixed(2)} TB` : b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${Math.round(b / 1e6)} MB`);
const duration = (s: number) => { const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`; };
const STATUS: Record<string, { text: string; tone: string }> = {
  ACTIVE: { text: "Active", tone: "ok" }, GRACE: { text: "Payment due", tone: "warn" }, SUSPENDED: { text: "Paused — unpaid", tone: "bad" }, PENDING: { text: "Not active yet", tone: "none" },
};
const TABS = [["overview", "Overview"], ["usage", "Usage & speed"], ["support", "Support"], ["payments", "Payments"]] as const;
type Tab = (typeof TABS)[number][0];

/** Day X of the period, days left; amber in the last 5 days, red when 2 or fewer or past due. */
function PeriodBar({ start, end, now }: { start: string | null; end: string | null; now: number }) {
  if (!start || !end) return null;
  const s = new Date(start).getTime(); const e = new Date(end).getTime();
  const total = Math.max(1, Math.round((e - s) / 86_400_000));
  const used = Math.min(total, Math.max(0, Math.floor((now - s) / 86_400_000) + 1));
  const left = Math.ceil((e - now) / 86_400_000);
  const pct = Math.min(100, Math.max(0, ((now - s) / (e - s)) * 100));
  const tone = left <= 2 ? "bad" : left <= 5 ? "warn" : "ok";
  return <div className="my-period" role="group" aria-label="Subscription period">
    <div className="my-period-head"><span>Day {used} of {total}</span><strong className={`tone-${tone}-text`}>{left > 0 ? `${left} day${left === 1 ? "" : "s"} left` : "Due now"}</strong></div>
    <div className="my-bar" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={used} aria-label={`Day ${used} of ${total}`}><span className={`tone-${tone}`} style={{ width: `${pct}%` }} /></div>
    <div className="my-period-foot"><span>{day(start)}</span><span>renews {day(end)}</span></div>
  </div>;
}

export default async function MyAccount({ params, searchParams }: { params: Promise<{ orgId: string }>; searchParams: Promise<{ paid?: string; tab?: string; report?: string; new?: string }> }) {
  const { orgId } = await params;
  const { paid, tab: tabParam, report, new: startRequest } = await searchParams;
  const org = UUID.test(orgId) && (await hasModule(orgId, "subscribers")) ? await prisma.organization.findUnique({ where: { id: orgId }, select: { name: true, settings: true } }) : null;
  if (!org) return <main className="usage-page"><section className="usage-card usage-message"><h1>Page not found</h1><p>Check the address you were given.</p></section></main>;
  const session = await customerSession(orgId);
  if (!session) return <main className="usage-page"><BrandStyle settings={org.settings} /><section className="usage-card my-card"><span className="usage-eyebrow">{org.name}</span><h1>Your account</h1><PortalSignIn orgId={orgId} telegramLink={await customerBotLink()} /></section><p className="privacy-link"><a href={`/privacy/${orgId}`}>Privacy notice</a></p></main>;

  const [d, check] = await Promise.all([portalData(orgId, session.customerId), connectionCheck(orgId, session.customerId)]);
  const checkView = { ...check, since: check.since?.toISOString() ?? null, checkedAt: check.checkedAt?.toISOString() ?? null };
  const prefill = report ? { subject: check.title.slice(0, 120), body: [`${check.title}.`, ...check.advice, "", "What I have tried: "].join("\n") } : null;
  const tab: Tab = (TABS.find(([k]) => k === tabParam)?.[0]) ?? "overview";
  const now = Date.now();
  return <main className="usage-page"><BrandStyle settings={org.settings} />
    <section className="usage-card my-card">
      <header className="my-head">
        <div><span className="usage-eyebrow">{d.org.name}</span><h1>Hello, {d.customer.name.split(/\s+/)[0]}</h1><p>Account {d.customer.accountRef}</p></div>
      </header>
      {session.preview && <PreviewBanner orgId={orgId} name={d.customer.name} />}
      {paid && <p className="my-note ok">Thank you. Your payment is being confirmed; your service updates within a minute — refresh this page.</p>}
      {d.outages.map((o, i) => <p key={i} className="my-note bad" role="status"><strong>We know about a problem affecting your service</strong> — {o.title} (since {when(o.since)}, {o.status.toLowerCase().replace(/_/g, " ")}). Our team is on it; no need to report it.</p>)}
      <nav className="my-tabs" aria-label="Sections">{TABS.map(([k, label]) => <Link key={k} href={`?tab=${k}`} className={tab === k ? "active" : ""} aria-current={tab === k ? "page" : undefined}>{label}{k === "support" && d.unreadReplies > 0 ? <span className="my-badge">{d.unreadReplies}</span> : null}</Link>)}</nav>

      {tab === "overview" && <ConnectionCheck orgId={orgId} initial={checkView} preview={!!session.preview} />}
      {tab === "overview" && <Overview d={d} orgId={orgId} now={now} preview={!!session.preview} />}
      {tab === "usage" && <>
        <LiveTraffic orgId={orgId} />
        <SpeedTest orgId={orgId} planDownBps={(d.services[0]?.downloadKbps ?? 0) * 1000} planUpBps={(d.services[0]?.uploadKbps ?? 0) * 1000} />
        <h2 className="my-h2">Recent sessions</h2>
        {!d.sessions.length ? <p className="my-sub">No sessions recorded yet.</p> : <div className="my-scroll"><table className="my-table"><thead><tr><th>Connected</th><th>Duration</th><th>Downloaded</th><th>Uploaded</th><th>Ended</th></tr></thead>
          <tbody>{d.sessions.map((s, i) => <tr key={i}><td>{when(s.start)}<small className="my-sub">{s.ip ?? ""}</small></td><td>{s.stop ? duration(s.seconds) : "still on"}</td><td>{size(s.down)}</td><td>{size(s.up)}</td><td>{s.stop ? `${when(s.stop)}${s.cause ? ` · ${s.cause.replace(/-/g, " ").toLowerCase()}` : ""}` : "—"}</td></tr>)}</tbody></table></div>}
        {d.usage.length > 0 && <><h2 className="my-h2">Data used per month</h2>
          <table className="my-table"><thead><tr><th>Month</th><th>Downloaded</th><th>Uploaded</th></tr></thead>
            <tbody>{d.usage.map((u) => <tr key={u.month}><td>{new Date(u.month).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })}</td><td>{size(u.down)}</td><td>{size(u.up)}</td></tr>)}</tbody></table></>}
      </>}
      {tab === "support" && <SupportTickets orgId={orgId} services={d.services.map((s) => ({ id: s.id, label: `${s.plan}${s.login ? ` (${s.login})` : ""}` }))} preview={!!session.preview} prefill={prefill} start={startRequest ?? null} />}
      {tab === "payments" && <>
        <PortalActions orgId={orgId} canPayOnline={d.org.canPayOnline} owedKobo={d.owedKobo} hasEmail={!!d.customer.email} bankAccount={d.bankAccount} email={d.customer.email} whatsappOptIn={d.customer.whatsappOptIn} phoneMasked={d.customer.phoneMasked} whatsappAvailable={d.org.whatsappAvailable} telegramConnected={d.customer.telegramConnected} telegramLink={d.org.telegramLink} preview={!!session.preview} />
        <p className="my-sub">Phone number {d.customer.phoneMasked ?? "not set"} · <Link href="?tab=support&new=PHONE_CHANGE">Change it</Link> · <Link href="?tab=support&new=RELOCATION">Moving house?</Link></p>
        <h2 className="my-h2">Payments and renewals</h2>
        <p className="my-sub">Statement (PDF): <a href={`/api/my/${orgId}/statement?months=3`}>last 3 months</a> · <a href={`/api/my/${orgId}/statement?months=6`}>6 months</a> · <a href={`/api/my/${orgId}/statement?months=12`}>12 months</a></p>
        {!d.entries.length ? <p className="my-sub">Nothing yet.</p> : <div className="my-scroll"><table className="my-table"><thead><tr><th>Date</th><th>What</th><th>Amount</th><th></th></tr></thead>
          <tbody>{d.entries.map((e) => <tr key={e.id}><td>{new Date(e.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: TZ })}</td><td>{e.description}</td><td className={e.amountKobo > 0 ? "my-in" : ""}>{e.amountKobo > 0 ? "+" : ""}{naira(e.amountKobo)}</td>
            <td>{e.document && <><a href={`/api/my/${orgId}/documents/${e.id}`}>{e.document.kind === "RECEIPT" ? "Receipt" : "Invoice"}{e.document.number ? ` ${e.document.number}` : ""} (PDF)</a>{" · "}<Link href={`/my/${orgId}/receipt/${e.id}`}>print</Link></>}</td></tr>)}</tbody></table></div>}
      </>}

      <footer className="usage-foot">{d.org.supportPhone || d.org.supportEmail ? <>Help: {d.org.supportPhone}{d.org.supportPhone && d.org.supportEmail ? " · " : ""}{d.org.supportEmail} · </> : null}<Link href="?tab=support">Ask for help</Link></footer>
    </section>
    <p className="privacy-link"><a href={`/privacy/${orgId}`}>Privacy notice</a></p>
  </main>;
}

function Overview({ d, orgId, now, preview }: { d: PortalData; orgId: string; now: number; preview: boolean }) {
  return <>
    <div className="my-wallet">
      <div><span className="my-label">Wallet</span><strong>{naira(d.balanceKobo)}</strong></div>
      {d.owedKobo > 0 && <div><span className="my-label">To pay for the next renewal</span><strong>{naira(d.owedKobo)}</strong></div>}
      <Link className="primary-button my-wallet-pay" href="?tab=payments">Pay or top up</Link>
    </div>
    {d.installs.length > 0 && <InstallProgress installs={d.installs} />}
    <h2 className="my-h2">Your service</h2>
    {!d.services.length ? <p className="my-sub">No active service on this account.</p> : d.services.map((s) => {
      const st = STATUS[s.status] ?? { text: s.status, tone: "none" };
      return <div key={s.id} className="my-service">
        <div><strong>{s.plan}</strong><span className="my-sub">{speed(s.downloadKbps)} down · {speed(s.uploadKbps)} up · {naira(s.monthlyKobo)} a month</span></div>
        <span className={`my-status tone-${st.tone}`}>{st.text}</span>
        {(s.status === "ACTIVE" || s.status === "GRACE") && <div className="my-span"><PeriodBar start={s.periodStart} end={s.paidUntil} now={now} /></div>}
        <dl>
          <div><dt>Paid up to</dt><dd>{day(s.paidUntil)}</dd></div>
          {s.login && <div><dt>Connection</dt><dd>{s.online ? `Online since ${when(s.online)}` : "Offline"}</dd></div>}
          {s.login && <div><dt>Login</dt><dd className="my-mono">{s.login}</dd></div>}
          {s.pendingPlan && <div><dt>Changing to</dt><dd>{s.pendingPlan} at the next renewal</dd></div>}
          <div><dt>Next renewal</dt><dd>{naira(s.renewalKobo)} for {s.termMonths === 1 ? "1 month" : `${s.termMonths} months`}{s.discountPercent ? ` (your ${s.discountPercent} % discount included)` : ""}</dd></div>
        </dl>
        <div className="my-span"><span className="my-label">How often you pay</span><TermChooser orgId={orgId} subscriptionId={s.id} current={s.termMonths} terms={s.terms} preview={preview} /></div>
        <div className="my-span"><PlanChanger orgId={orgId} subscriptionId={s.id} currentPlanId={s.planId} plans={d.plans} /></div>
      </div>;
    })}
  </>;
}

const STAGES = [["NEW", "Request received"], ["SURVEY", "Site survey"], ["INSTALL", "Installation"], ["DONE", "Connected"]] as const;

/** Where a connection request stands (T9): received → survey → installation → connected. */
function InstallProgress({ installs }: { installs: PortalData["installs"] }) {
  return <>{installs.map((r) => {
    const at = STAGES.findIndex(([k]) => k === r.stage);
    const detail: Record<string, string | null> = {
      NEW: `Received ${day(r.requestedAt)}`,
      SURVEY: r.surveyAt ? `${r.surveyResult === "NOT_FEASIBLE" ? "Surveyed" : "Survey"} ${day(r.surveyAt)}${r.surveyResult === "FEASIBLE" ? " · we can connect you" : r.surveyResult === "NOT_FEASIBLE" ? " · not possible yet" : ""}` : null,
      INSTALL: r.installAt ? `Planned for ${day(r.installAt)}` : null,
      DONE: r.installedAt ? `Connected ${day(r.installedAt)}` : null,
    };
    return <section key={r.id} className="my-install" aria-label="Your installation">
      <h2 className="my-h2">Your installation{r.plan ? ` · ${r.plan}` : ""}</h2>
      <p className="my-sub">{r.address}</p>
      <ol className="my-steps">{STAGES.map(([k, label], i) => <li key={k} className={i < at || r.stage === "DONE" ? "done" : i === at ? "current" : ""}>
        <strong>{label}</strong>{detail[k] && (i <= at || r.stage === "DONE") ? <span className="my-sub">{detail[k]}</span> : null}</li>)}</ol>
      {r.stage === "LOST" && <p className="my-note">This request was closed. Ask us if you still want to be connected.</p>}
      {r.amountDueKobo ? <p className="my-note">To book your installation, pay {naira(r.amountDueKobo)} (installation and first month). <Link href="?tab=payments">Pay now</Link></p> : null}
    </section>;
  })}</>;
}
