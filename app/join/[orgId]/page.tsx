import { BrandStyle } from "@/app/brand-style";
import type { Metadata } from "next";
import { JoinForm } from "@/app/join-form";
import { readRequestSettings } from "@/lib/billing/requests";
import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * Public sign-up page (docs/p10-requests.md): someone asks for a connection.
 * Open only when the organization turned it on (Connection requests → Settings).
 */
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Get connected", robots: { index: false, follow: false } };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function Join({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const org = UUID.test(orgId) && (await hasModule(orgId, "subscribers")) ? await prisma.organization.findUnique({ where: { id: orgId }, select: { name: true, settings: true } }) : null;
  const open = !!org && readRequestSettings(org.settings).enabled;
  const plans = open ? await prisma.billingPlan.findMany({ where: { organizationId: orgId, active: true }, select: { id: true, name: true, downloadKbps: true, uploadKbps: true, priceKobo: true }, orderBy: { priceKobo: "asc" } }) : [];
  const contact = (org?.settings as { supportPhone?: string; supportEmail?: string } | null) ?? {};
  return <main className="usage-page"><BrandStyle settings={org?.settings} />
    <section className="usage-card my-card join-card">
      <span className="usage-eyebrow">{org?.name ?? "Internet service"}</span>
      {open ? <>
        <h1>Get connected</h1>
        <p className="my-sub">Tell us where you need fibre internet. We check that your address is covered, then call you to arrange a free site visit and installation.</p>
        <JoinForm orgId={orgId} plans={plans} />
        {(contact.supportPhone || contact.supportEmail) && <p className="my-sub">Questions? {contact.supportPhone && <>Call {contact.supportPhone}</>}{contact.supportPhone && contact.supportEmail ? " or e-mail " : ""}{contact.supportEmail}</p>}
      </> : <>
        <h1>Sign-up is not open</h1>
        <p className="my-sub">This page is not taking requests at the moment. Please contact us directly.</p>
      </>}
    </section>
    <p className="privacy-link"><a href={`/privacy/${orgId}`}>Privacy notice</a></p>
  </main>;
}
