import type { Metadata } from "next";
import Link from "next/link";
import { BrandStyle } from "@/app/brand-style";
import { readDocumentSettings } from "@/lib/billing/documents";
import { prisma } from "@/lib/prisma";

/**
 * Privacy notice for an internet service provider's customers (2026-12-01), as the Nigeria Data
 * Protection Act 2023 (NDPA) and the GAID 2025 expect: who controls the data, what is collected and
 * why (with the lawful basis), who it is shared with, how long it is kept, how it is protected, and
 * the customer's rights. The ISP is the data controller; ThinkNet runs FiberOps for it as processor.
 * Filled in from the organization's own details (Billing cycle → Invoices and receipts). A template:
 * each ISP should have it reviewed by its data protection officer or adviser.
 */
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Privacy notice", robots: { index: false, follow: false } };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function Privacy({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const org = UUID.test(orgId) ? await prisma.organization.findUnique({ where: { id: orgId }, select: { name: true, settings: true } }) : null;
  if (!org) return <main className="usage-page"><section className="usage-card usage-message"><h1>Page not found</h1><p>Check the address you were given.</p></section></main>;
  const d = readDocumentSettings(org.settings);
  const s = (org.settings as { supportPhone?: string; supportEmail?: string } | null) ?? {};
  const name = d.legalName || org.name;
  const email = d.email || s.supportEmail || "";
  const phone = d.phone || s.supportPhone || "";
  const contact = [email && `e-mail ${email}`, phone && `call ${phone}`, d.address && `write to ${d.address}`].filter(Boolean).join(", ") || "contact our office";

  return <main className="usage-page"><BrandStyle settings={org.settings} />
    <section className="usage-card my-card privacy-notice">
      <span className="usage-eyebrow">{org.name}</span>
      <h1>Privacy notice</h1>
      <p className="my-sub">How {name} uses the personal information of its internet customers and of people who ask to be connected, under the Nigeria Data Protection Act 2023.</p>

      <h2>Who is responsible</h2>
      <p>{name}{d.rcNumber ? ` (RC ${d.rcNumber})` : ""} is the data controller. To ask anything about your information, or to use your rights below, {contact}.
        {name} uses FiberOps, a system run for it by ThinkNet, which processes the information only on {name}&apos;s instructions.</p>

      <h2>What we collect</h2>
      <ul>
        <li><strong>Who you are and how to reach you:</strong> name, phone number, e-mail address, and your account number.</li>
        <li><strong>Where you are connected:</strong> your address and, if you share it, the location of your home or office, to check coverage and plan the installation.</li>
        <li><strong>Your service:</strong> your plan, login name, the equipment installed (such as the ONU and its serial number), connection times, the internet address given to you, data used, and signal quality on our network.</li>
        <li><strong>Payments:</strong> what you paid, when and how, invoices and receipts. Card payments are made on Paystack&apos;s pages; we never see or keep your card number.</li>
        <li><strong>Support and visits:</strong> your messages and requests, notes and photos from technicians&apos; visits, and your signature when you sign off a visit.</li>
      </ul>

      <h2>Why we use it, and on what basis</h2>
      <ul>
        <li><strong>To provide the service you asked for</strong> (contract): connecting you, billing, receipts, support, repairs and keeping your service running.</li>
        <li><strong>To meet our legal duties</strong> (legal obligation): accounting and tax records, and duties under our licence from the Nigerian Communications Commission.</li>
        <li><strong>To run and protect our network</strong> (legitimate interest): monitoring for faults and outages, preventing misuse, and keeping the network secure.</li>
        <li><strong>To message you on WhatsApp or Telegram</strong> (your consent): only if you agreed or connected them. You can withdraw this at any time; we then use SMS, e-mail or calls.</li>
      </ul>

      <h2>Who we share it with</h2>
      <p>Only those who help us provide the service, under agreements that protect your information: Paystack (payments), Meta (WhatsApp messages, if you agreed), Telegram (if you connected it), our e-mail provider, and ThinkNet (who runs FiberOps for us). We share information with authorities only when the law requires it. We do not sell your information.
        Some of these providers may process information outside Nigeria; where they do, we rely on the safeguards the NDPA requires.</p>

      <h2>How long we keep it</h2>
      <p>While you are our customer, and afterwards only as long as needed: payment and accounting records for the period the law requires (generally six years), connection records as our licence requires, and other information no longer than needed for the purpose it was collected for. A request to be connected that does not go ahead is deleted or made anonymous when it is no longer needed.</p>

      <h2>How we protect it</h2>
      <p>Access is limited to staff who need it, by role, with personal accounts and two-step sign-in for sensitive work. Connections are encrypted, stored secrets are encrypted, and access to records is logged. If a breach puts your rights at risk, we will tell the Nigeria Data Protection Commission within 72 hours and tell you without delay.</p>

      <h2>Your rights</h2>
      <p>You can ask to see the information we hold about you, have it corrected, have it deleted where we no longer need it, receive a copy in a usable format, object to or restrict some uses, and withdraw consent you gave. We answer within one month. If you are not satisfied, you can complain to the Nigeria Data Protection Commission (ndpc.gov.ng).</p>

      <p className="my-sub">Last updated 1 December 2026. <Link href={`/my/${orgId}`}>Your account</Link></p>
    </section>
  </main>;
}
