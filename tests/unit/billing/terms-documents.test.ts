import { describe, expect, it } from "vitest";
import { addMonths, chargeFor, DEFAULT_BILLING_SETTINGS, planCustomer, remindersFor, renewalCharge, type CycleSub } from "@/lib/billing/cycle";
import { quote } from "@/lib/billing/plan-change";
import { statementRange } from "@/lib/billing/statement-range";
import { PdfDocument, textWidth, winAnsi, wrap } from "@/lib/pdf/writer";

const TZ = "Africa/Lagos";
const plan = { name: "Net Plus", priceKobo: 2_280_000, vatPercent: 7.5, vatInclusive: true };
const settings = { ...DEFAULT_BILLING_SETTINGS, termDiscount3: 5, termDiscount12: 10 };
const now = new Date("2026-12-01T11:00:00Z");

describe("billing terms and discounts (T9)", () => {
  it("monthly with no discount costs exactly what it did before", () => {
    expect(renewalCharge(plan, {}, settings, now)).toMatchObject({ months: 1, amountKobo: chargeFor(plan), termDiscount: 0, personalDiscount: 0 });
    expect(renewalCharge(plan, { termMonths: 1 }, DEFAULT_BILLING_SETTINGS, now).amountKobo).toBe(2_280_000);
  });

  it("3 and 12 months use the organization's term discount, then the personal one", () => {
    expect(renewalCharge(plan, { termMonths: 3 }, settings, now).amountKobo).toBe(Math.round(2_280_000 * 3 * 0.95));
    expect(renewalCharge(plan, { termMonths: 12 }, settings, now).amountKobo).toBe(Math.round(2_280_000 * 12 * 0.9));
    expect(renewalCharge(plan, { termMonths: 12, discountPercent: 20 }, settings, now).amountKobo).toBe(Math.round(2_280_000 * 12 * 0.9 * 0.8));
    // A personal discount ending before the period starts no longer counts.
    expect(renewalCharge(plan, { discountPercent: 50, discountUntil: new Date("2026-11-30T23:59:59Z") }, settings, now).amountKobo).toBe(2_280_000);
    expect(renewalCharge(plan, { discountPercent: 50, discountUntil: new Date("2026-12-31T23:59:59Z") }, settings, now).amountKobo).toBe(1_140_000);
  });

  it("the cycle renews a 3-month service for 3 months, continuing from its paid-up date", () => {
    const paid = new Date("2026-11-30T23:00:00Z");
    const sub: CycleSub = { id: "s", status: "ACTIVE", paidUntil: paid, graceDays: 2, neverSuspend: false, plan, termMonths: 3 };
    const amount = Math.round(2_280_000 * 3 * 0.95);
    const { steps, balanceAfter } = planCustomer([sub], amount + 100, now, settings, TZ);
    expect(steps).toEqual([expect.objectContaining({ kind: "RENEW", amountKobo: amount, from: paid, to: addMonths(paid, 3, TZ), months: 3, discountNote: "5 % for 3 months", vatPercent: 7.5 })]);
    expect(balanceAfter).toBe(100);
    // Not enough for the whole term: grace, not a one-month renewal.
    expect(planCustomer([sub], amount - 1, now, settings, TZ).steps.map((s) => s.kind)).toEqual(["GRACE"]);
  });

  it("reminders compare the wallet with the term's price", () => {
    const sub: CycleSub = { id: "s", status: "ACTIVE", paidUntil: new Date("2026-12-02T11:00:00Z"), graceDays: 2, neverSuspend: false, plan, termMonths: 12 };
    expect(remindersFor(sub, 2_280_000 * 5, now, settings)).toEqual(["DUE_1D"]);
    expect(remindersFor(sub, 2_280_000 * 12, now, settings)).toEqual([]);
  });

  it("an upgrade in a 3-month period costs the difference for the time left, at the same discount", () => {
    const paidUntil = addMonths(new Date("2026-11-15T11:00:00Z"), 3, TZ);
    const start = addMonths(paidUntil, -3, TZ);
    const at = new Date((start.getTime() + paidUntil.getTime()) / 2);
    const big = { id: "big", name: "Net Max", priceKobo: 3_280_000, vatPercent: 7.5, vatInclusive: true };
    const q = quote({ status: "ACTIVE", paidUntil, plan: { id: "p", ...plan }, pendingPlanId: null }, big, at, TZ, { months: 3, factor: 0.95 });
    expect(q).toMatchObject({ kind: "UPGRADE_NOW", chargeKobo: Math.round(1_000_000 * 3 * 0.95 / 2) });
  });
});

describe("PDF writer", () => {
  it("writes a valid PDF: header, objects at the offsets the cross-reference table gives, trailer", () => {
    const pdf = new PdfDocument({ title: "Invoice INV-000001", author: "Test ISP" });
    pdf.text("INVOICE", 500, 60, { size: 18, bold: true, align: "right" }).text("₦22,800 → paid (Ada's)", 48, 100).line(48, 120, 547, 120).rect(48, 130, 100, 20, [0.9, 0.9, 0.9]);
    pdf.addPage().text("Page two", 48, 60);
    const buf = pdf.toBuffer(); const text = buf.toString("latin1");
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
    const xref = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(xref, xref + 4)).toBe("xref");
    const offsets = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    offsets.forEach((o, i) => expect(text.slice(o, o + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
    expect(text).toContain("/Count 2");
    expect(text).toContain("/BaseFont /Helvetica-Bold");
  });

  it("text is WinAnsi: naira as NGN, arrows as ->, other characters replaced", () => {
    expect(Buffer.from(winAnsi("₦5 → é – ✓")).toString("latin1")).toBe("NGN 5 -> \xe9 \x96 ?");
    expect(textWidth("ii", 10)).toBeCloseTo(4.44, 2);
    expect(textWidth("MM", 10, true)).toBeCloseTo(16.66, 2);
    expect(wrap("one two three four five six", 40, 10)).toEqual(["one two", "three", "four five", "six"]);
  });
});

describe("statement periods", () => {
  const at = new Date("2026-12-15T10:00:00Z");
  it("last N months up to today, or from / to as local days", () => {
    const r = statementRange(new URLSearchParams("months=3"), at, TZ);
    expect(r).toEqual({ from: new Date("2026-09-15T23:00:00Z"), to: new Date("2026-12-15T23:00:00Z") });
    expect(statementRange(new URLSearchParams("from=2026-11-01&to=2026-11-30"), at, TZ)).toEqual({ from: new Date("2026-10-31T23:00:00Z"), to: new Date("2026-11-30T23:00:00Z") });
    expect(statementRange(new URLSearchParams("from=2026-11-30&to=2026-11-01"), at, TZ)).toMatchObject({ error: expect.any(String) });
    expect(statementRange(new URLSearchParams("from=2020-01-01&to=2026-11-01"), at, TZ)).toMatchObject({ error: expect.stringMatching(/two years/) });
  });
});
