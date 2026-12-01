import { BrandStyle } from "@/app/brand-style";
import type { Metadata } from "next";
import Link from "next/link";
import { PrintButton } from "@/app/usage-print-button";
import { customerSession } from "@/lib/billing/portal";
import { prisma } from "@/lib/prisma";

/** A printable receipt for one payment or renewal (the customer's own; print → save as PDF). */
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Receipt", robots: { index: false, follow: false } };
const naira = (kobo: number) => `₦${(Math.abs(kobo) / 100).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const date = (d: Date) => d.toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" });

export default async function Receipt({ params }: { params: Promise<{ orgId: string; entryId: string }> }) {
  const { orgId, entryId } = await params;
  const session = await customerSession(orgId);
  const notFound = <main className="usage-page"><section className="usage-card usage-message"><h1>Receipt not available</h1><p><Link href={`/my/${orgId}`}>Back to your account</Link></p></section></main>;
  if (!session || !/^\d{1,18}$/.test(entryId)) return notFound;
  const entry = await prisma.ledgerEntry.findFirst({ where: { id: BigInt(entryId), customerId: session.customerId, organizationId: orgId, kind: { in: ["PAYMENT", "RENEWAL", "FEE"] } },
    include: { organization: { select: { name: true, settings: true } }, customer: { select: { name: true, accountRef: true } }, subscription: { select: { plan: { select: { name: true, vatPercent: true, vatInclusive: true } } } } } });
  if (!entry) return notFound;
  const amount = Math.abs(entry.amountKobo);
  const plan = entry.subscription?.plan;
  const vat = plan && entry.kind === "RENEWAL" ? Math.round(amount - amount / (1 + plan.vatPercent / 100)) : null;
  return <main className="usage-page"><BrandStyle settings={entry.organization.settings} />
    <section className="usage-card my-card my-receipt">
      <header className="my-head"><div><span className="usage-eyebrow">{entry.organization.name}</span><h1>{entry.kind === "PAYMENT" ? "Payment receipt" : entry.kind === "FEE" ? "Installation fee" : "Renewal receipt"}</h1><p>No. {entry.id.toString()}</p></div></header>
      <dl className="my-receipt-lines">
        <div><dt>Customer</dt><dd>{entry.customer.name} · {entry.customer.accountRef}</dd></div>
        <div><dt>Date</dt><dd>{date(entry.createdAt)}</dd></div>
        <div><dt>{entry.kind === "PAYMENT" ? "Paid" : "Charged from wallet"}</dt><dd><strong>{naira(amount)}</strong></dd></div>
        {entry.kind === "PAYMENT" && <div><dt>Method</dt><dd>{(entry.method ?? "").toLowerCase()}{entry.reference ? ` · ${entry.reference}` : ""}</dd></div>}
        {entry.kind !== "PAYMENT" && <div><dt>For</dt><dd>{entry.description}</dd></div>}
        {vat !== null && <div><dt>Of which VAT ({plan!.vatPercent} %)</dt><dd>{naira(vat)}</dd></div>}
      </dl>
      <footer className="usage-foot my-print-hide"><PrintButton /> · <Link href={`/my/${orgId}`}>Back to your account</Link></footer>
    </section>
    <p className="privacy-link"><a href={`/privacy/${orgId}`}>Privacy notice</a></p>
  </main>;
}
