import { BrandStyle } from "@/app/brand-style";
import type { Metadata } from "next";
import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * "Your service is paused" (docs/p9-billing.md §3): the page a suspended
 * customer's browser is sent to by the router's walled garden. Public, no
 * personal details (the router cannot tell us who is asking). B4/B5 add
 * paying from here; payment restores the connection automatically.
 */
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your internet service is paused", robots: { index: false, follow: false } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function Paused({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const org = UUID.test(orgId) ? await prisma.organization.findUnique({ where: { id: orgId }, select: { name: true, settings: true } }) : null;
  const canPay = !!org && (await hasModule(orgId, "subscribers"));
  const contact = (org?.settings as { supportPhone?: string; supportEmail?: string } | null) ?? {};
  return <main className="usage-page"><BrandStyle settings={org?.settings} />
    <section className="usage-card paused-card">
      <span className="usage-eyebrow">{org?.name ?? "Your internet provider"}</span>
      <h1>Your internet service is paused</h1>
      <p>Your subscription&apos;s paid-up period has ended, so browsing is paused for now. Nothing has been lost: your account, plan and settings are kept.</p>
      <ol className="paused-steps">
        <li><strong>Renew your subscription</strong>: sign in below to pay online or see your own bank account number, or use your usual payment channel.</li>
        <li><strong>Your connection comes back on its own</strong> as soon as the payment is confirmed — usually within a minute. You may need to refresh this page.</li>
      </ol>
      {(contact.supportPhone || contact.supportEmail) && <p className="paused-contact">Need help? {contact.supportPhone && <>Call <a href={`tel:${contact.supportPhone}`}>{contact.supportPhone}</a></>}{contact.supportPhone && contact.supportEmail ? " or " : ""}{contact.supportEmail && <>e-mail <a href={`mailto:${contact.supportEmail}`}>{contact.supportEmail}</a></>}.</p>}
      {canPay && <p><a className="primary-button paused-pay" href={`/my/${orgId}`}>Sign in to pay</a></p>}
      <p className="paused-foot">Already paid? Wait a minute, then reload. If it is still paused after 10 minutes, contact us with your account number.</p>
    </section>
    <p className="privacy-link"><a href={`/privacy/${orgId}`}>Privacy notice</a></p>
  </main>;
}
