import { beforeAll, describe, expect, it } from "vitest";
import { GET as getSettings, PUT as putSettings } from "@/app/api/billing/documents/route";
import { POST as emailRoute } from "@/app/api/billing/documents/[entryId]/email/route";
import { GET as wallet } from "@/app/api/billing/customers/[id]/wallet/route";
import { documentEmailText, emailDocumentNow, planDocumentEmails, sendDocumentEmails } from "@/lib/billing/document-email";
import type { MailMessage, SmtpConfig } from "@/lib/mailer";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** E-mailing invoices and receipts (2026-12-01). Nothing is really sent: a fake sender records the messages. */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const SMTP: SmtpConfig = { host: "smtp.invalid", port: 587, secure: false, user: null, password: null, from: "billing@isp.invalid" };
let outbox: MailMessage[] = [];
let failNext = 0;
const fakeSend = async (_c: SmtpConfig, m: MailMessage) => { if (failNext > 0) { failNext--; throw new Error("421 try later"); } outbox.push(m); };
let n = 0;
const entry = (customerId: string, kind: "PAYMENT" | "RENEWAL" | "FEE" | "ADJUSTMENT", amountKobo: number, createdAt = new Date()) =>
  prisma.ledgerEntry.create({ data: { organizationId: a.id, customerId, kind, amountKobo, description: kind === "PAYMENT" ? "Payment" : "Net Plus renewal", method: kind === "PAYMENT" ? "TRANSFER" : null, reference: `DE-${a.tag}-${++n}`, createdAt } });
const settings = (body: Record<string, unknown>) => putSettings(request("/x", { method: "PUT", body }));

beforeAll(async () => {
  a = await createOrg("Document e-mails");
  ids.ada = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `DE1-${a.tag}`, name: "Ada Obi", email: "ada@customer.invalid" } })).id;
  ids.bayo = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `DE2-${a.tag}`, name: "Bayo Ade" } })).id;
  ids.oldPayment = (await entry(ids.ada, "PAYMENT", 2_000_000, new Date(Date.now() - 86_400_000))).id.toString();
});

describe("automatic e-mails", () => {
  it("are off until an administrator switches them on; nothing older than the switch is ever sent", async () => {
    await entry(ids.ada, "PAYMENT", 1_000_000);
    expect(await planDocumentEmails(500, a.id)).toBe(0);
    await signInAs(a.users.ORG_ADMIN);
    const before = await readJson<{ emailReady: boolean; emailReceiptsFrom: string | null }>(await getSettings());
    expect(before.body).toMatchObject({ emailReady: false, emailReceiptsFrom: null });
    const on = await readJson<{ emailReceiptsFrom: string | null; emailInvoicesFrom: string | null; legalName: string }>(await settings({ legalName: "Test ISP Ltd", email: "accounts@isp.invalid", emailReceipts: true }));
    expect(on.status).toBe(200);
    expect(on.body.emailReceiptsFrom).not.toBeNull();
    expect(on.body.emailInvoicesFrom).toBeNull();
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "BILLING_DOCUMENT_SETTINGS", details: { path: ["label"], string_contains: "e-mailing receipts on" } } })).toBe(1);
    // Saving the details again keeps the moment it was switched on.
    const again = await readJson<{ emailReceiptsFrom: string }>(await settings({ legalName: "Test ISP Ltd", email: "accounts@isp.invalid" }));
    expect(again.body.emailReceiptsFrom).toBe(on.body.emailReceiptsFrom);
    // Only payments from now: the two earlier ones are never queued; a renewal is not (invoices are off).
    ids.payment = (await entry(ids.ada, "PAYMENT", 1_500_000)).id.toString();
    ids.bayoPayment = (await entry(ids.bayo, "PAYMENT", 500_000)).id.toString();
    await entry(ids.ada, "RENEWAL", -1_500_000);
    expect(await planDocumentEmails(500, a.id)).toBe(2);
    expect(await planDocumentEmails(500, a.id)).toBe(0); // once per document
    expect((await prisma.billingDocumentEmail.findMany({ where: { organizationId: a.id } })).map((r) => r.ledgerEntryId.toString()).sort()).toEqual([ids.payment, ids.bayoPayment].sort());
  });

  it("sends the receipt as PDF with the reply-to address; a customer with no address is skipped with the reason", async () => {
    outbox = [];
    expect(await sendDocumentEmails(20, SMTP, fakeSend, new Date(), a.id)).toMatchObject({ pending: 2, sent: 1 });
    expect(outbox).toHaveLength(1);
    const m = outbox[0];
    expect(m).toMatchObject({ to: "ada@customer.invalid", replyTo: "accounts@isp.invalid" });
    expect(m.subject).toMatch(/^Receipt RCT-\d{6}: payment of ₦15,000 received$/);
    expect(m.text).toContain("Hello Ada Obi,");
    expect(m.text).toContain(`Account DE1-${a.tag}.`);
    expect(m.attachments?.[0]).toMatchObject({ contentType: "application/pdf" });
    expect(m.attachments?.[0].filename).toMatch(/^RCT-\d{6}\.pdf$/);
    expect(m.attachments?.[0].content.subarray(0, 5).toString()).toBe("%PDF-");
    const rows = await prisma.billingDocumentEmail.findMany({ where: { organizationId: a.id }, orderBy: { id: "asc" } });
    expect(rows.map((r) => [r.ledgerEntryId.toString(), r.status, r.lastError])).toEqual([[ids.payment, "SENT", null], [ids.bayoPayment, "NOT_SENT", "The customer has no e-mail address."]]);
    // Nothing left to send.
    expect(await sendDocumentEmails(20, SMTP, fakeSend, new Date(), a.id)).toMatchObject({ pending: 0 });
  });

  it("a mail server failure is tried 3 times, 10 minutes apart, then left FAILED; no SMTP means NOT_SENT", async () => {
    await signInAs(a.users.ORG_ADMIN);
    await settings({ legalName: "Test ISP Ltd", email: "accounts@isp.invalid", emailInvoices: true });
    ids.invoice = (await entry(ids.ada, "FEE", -2_500_000)).id.toString();
    expect(await planDocumentEmails(500, a.id)).toBe(1);
    failNext = 3; outbox = [];
    const t0 = Date.now();
    expect(await sendDocumentEmails(20, SMTP, fakeSend, new Date(t0), a.id)).toMatchObject({ pending: 1, sent: 0 });
    expect(await sendDocumentEmails(20, SMTP, fakeSend, new Date(t0 + 60_000), a.id)).toMatchObject({ pending: 0 }); // waits 10 minutes
    await sendDocumentEmails(20, SMTP, fakeSend, new Date(t0 + 11 * 60_000), a.id);
    await sendDocumentEmails(20, SMTP, fakeSend, new Date(t0 + 22 * 60_000), a.id);
    const row = await prisma.billingDocumentEmail.findFirstOrThrow({ where: { ledgerEntryId: BigInt(ids.invoice) } });
    expect(row).toMatchObject({ status: "FAILED", attempts: 3, lastError: "421 try later" });
    expect(outbox).toHaveLength(0);
    const another = await entry(ids.ada, "RENEWAL", -1_500_000);
    await planDocumentEmails(500, a.id);
    await sendDocumentEmails(20, null, fakeSend, new Date(), a.id);
    expect(await prisma.billingDocumentEmail.findFirstOrThrow({ where: { ledgerEntryId: another.id } })).toMatchObject({ status: "NOT_SENT", lastError: "E-mail (SMTP) is not set up on the server." });
  });

  it("switching off stops new ones; switching on again starts from that new moment", async () => {
    await settings({ legalName: "Test ISP Ltd", email: "accounts@isp.invalid", emailReceipts: false, emailInvoices: false });
    await entry(ids.ada, "PAYMENT", 700_000);
    expect(await planDocumentEmails(500, a.id)).toBe(0);
    const on = await readJson<{ emailReceiptsFrom: string }>(await settings({ legalName: "Test ISP Ltd", email: "accounts@isp.invalid", emailReceipts: true }));
    expect(new Date(on.body.emailReceiptsFrom).getTime()).toBeGreaterThan(Date.now() - 5_000);
    expect(await planDocumentEmails(500, a.id)).toBe(0); // the payment made while it was off stays unsent
    await settings({ legalName: "Test ISP Ltd", email: "accounts@isp.invalid", emailReceipts: false });
  });
});

describe("e-mailing one document by hand", () => {
  it("staff send a document to the customer's or a typed address; it is audited and shows on the wallet", async () => {
    outbox = [];
    const r = await emailDocumentNow({ id: a.users.CUSTOMER_SUPPORT.id, organizationId: a.id }, BigInt(ids.oldPayment), null, SMTP, fakeSend);
    expect(r).toMatchObject({ status: "SENT", toAddress: "ada@customer.invalid" });
    const other = await emailDocumentNow({ id: a.users.CUSTOMER_SUPPORT.id, organizationId: a.id }, BigInt(ids.invoice), "ada.work@office.invalid", SMTP, fakeSend);
    expect(other.status).toBe("SENT");
    expect(outbox.map((m) => [m.to, m.subject.split(" ")[0]])).toEqual([["ada@customer.invalid", "Receipt"], ["ada.work@office.invalid", "Invoice"]]);
    expect(outbox[1].text).toMatch(/Your invoice INV-\d{6} for Net Plus renewal \(₦25,000, /);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "BILLING_DOCUMENT_EMAILED" } })).toBe(2);
    await expect(emailDocumentNow({ id: a.users.CUSTOMER_SUPPORT.id, organizationId: a.id }, BigInt(ids.bayoPayment), null, SMTP, fakeSend)).rejects.toThrow(/no e-mail address/);
    await expect(emailDocumentNow({ id: a.users.CUSTOMER_SUPPORT.id, organizationId: a.id }, BigInt(ids.payment), "not an address", SMTP, fakeSend)).rejects.toThrow(/valid e-mail/);
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const w = await readJson<{ entries: Array<{ id: string; email: { status: string; toAddress: string } | null }> }>(await wallet(request("/x"), params({ id: ids.ada })));
    expect(w.body.entries.find((e) => e.id === ids.invoice)?.email).toMatchObject({ status: "SENT", toAddress: "ada.work@office.invalid" });
  });

  it("the route: no SMTP on the server is said plainly; engineers cannot send; other organizations' documents are not found", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const r = await readJson<{ error: string }>(await emailRoute(request("/x", { method: "POST", body: {} }), params({ entryId: ids.payment })));
    expect(r).toMatchObject({ status: 409, body: { error: expect.stringMatching(/not set up on this server/) } });
    await signInAs(a.users.ENGINEER);
    expect((await emailRoute(request("/x", { method: "POST", body: {} }), params({ entryId: ids.payment })))!.status).toBe(403);
    const b = await createOrg("Other ISP");
    await signInAs(b.users.CUSTOMER_SUPPORT);
    expect((await emailRoute(request("/x", { method: "POST", body: {} }), params({ entryId: ids.payment })))!.status).toBe(404);
  });

  it("the words: receipt thanks for the payment, invoice says what for; the portal link when the server knows its address", () => {
    const base = { org: "Test ISP Ltd", name: "Ada", account: "IFB1", number: "RCT-000001", amountKobo: 1_500_050, date: new Date("2026-12-01T10:00:00Z"), what: "Renewal", portalUrl: "https://ops.isp.invalid/my/x" };
    const r = documentEmailText("RECEIPT", base);
    expect(r.subject).toBe("Receipt RCT-000001: payment of ₦15,000.50 received");
    expect(r.text).toContain("on 1 December 2026");
    expect(r.text).toContain("https://ops.isp.invalid/my/x");
    expect(documentEmailText("INVOICE", { ...base, number: null, portalUrl: null }).subject).toBe("Invoice from Test ISP Ltd");
  });
});
