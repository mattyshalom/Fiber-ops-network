import { describe, expect, it } from "vitest";
import { howToPay, whatsappVariables } from "@/lib/billing/notices";
import { canSend, maskPhone, normalizePhone, readWhatsApp } from "@/lib/billing/whatsapp";

describe("phone numbers for WhatsApp", () => {
  it("turns Nigerian numbers into +234… and keeps other international numbers", () => {
    expect(normalizePhone("0803 123 4567")).toBe("+2348031234567");
    expect(normalizePhone("2348031234567")).toBe("+2348031234567");
    expect(normalizePhone("+234 803-123-4567")).toBe("+2348031234567");
    expect(normalizePhone("+447700900123")).toBe("+447700900123");
    expect(normalizePhone("12345")).toBeNull();
    expect(normalizePhone(null)).toBeNull();
    expect(maskPhone("+2348031234567")).toBe("+234•••••567");
  });
});

describe("message content", () => {
  const v = { org: "ThinkNet", name: "Ada Obi", account: "TN-42", plan: "Net Plus", amountKobo: 2_280_000, paidUntil: new Date("2026-12-24T10:00:00Z"), graceDays: 2, balanceKobo: 280_000, howToPay: "transfer to 9930000042 (Wema Bank)" };
  it("fills each template's variables in the documented order", () => {
    expect(whatsappVariables("DUE_5D", v)).toEqual(["Ada", "Net Plus", "24 December 2026", "₦20,000", "transfer to 9930000042 (Wema Bank)"]);
    expect(whatsappVariables("SUSPENDED", v)).toEqual(["Ada", "Net Plus", "₦20,000", "transfer to 9930000042 (Wema Bank)"]);
    expect(whatsappVariables("RENEWED", v)).toEqual(["Ada", "₦22,800", "Net Plus", "24 December 2026", "₦2,800"]);
  });
  it("says how to pay: their own account number and their page", () => {
    expect(howToPay("org-1", { accountNumber: "9930000042", bankName: "Wema Bank" }, "https://fiberops.example/")).toBe("transfer to 9930000042 (Wema Bank) or https://fiberops.example/my/org-1");
    expect(howToPay("org-1", null, undefined)).toBe("");
  });
  it("is ready only with a provider, its credentials and the template", () => {
    const w = readWhatsApp({});
    expect(w.provider).toBeNull();
    expect(canSend({ ...w, provider: "meta", meta: { ...w.meta, accessToken: "t", phoneNumberId: "123" }, templates: { receipt: "fo_receipt" } }, "receipt")).toBe(true);
    expect(canSend({ ...w, provider: "meta", meta: { ...w.meta, accessToken: "t", phoneNumberId: "123" }, templates: {} }, "receipt")).toBe(false);
  });
});
