import { createHmac, randomBytes } from "crypto";
import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, generateWebhookSecret, signPayload, verifySignature } from "@/lib/webhooks/crypto";
import { closeoutBecameReady, degradationCrossed, MAX_DELIVERY_ATTEMPTS, nextRetryDelayMs, riskElevated } from "@/lib/webhooks/events";
import { checkWebhookUrl, isPrivateAddress } from "@/lib/webhooks/url-guard";
import { closeoutIsReady } from "@/lib/webhooks/closeout";

describe("signatures", () => {
  const secret = "whsec_test";
  const body = JSON.stringify({ id: "evt_1", event: "otdr.faultDetected", data: { faultCount: 2 } });

  it("signs t.body with HMAC-SHA256 and verifies within the tolerance", () => {
    const header = signPayload(secret, body, 1_800_000_000);
    const expected = createHmac("sha256", secret).update(`1800000000.${body}`).digest("hex"); // independent recomputation
    expect(header).toBe(`t=1800000000,v1=${expected}`);
    expect(verifySignature(secret, body, header, { nowSeconds: 1_800_000_100 })).toBe(true);
  });

  it("rejects a changed body, wrong secret, missing header and replays outside 5 minutes", () => {
    const header = signPayload(secret, body, 1_800_000_000);
    expect(verifySignature(secret, body.replace("2", "3"), header, { nowSeconds: 1_800_000_000 })).toBe(false);
    expect(verifySignature("whsec_other", body, header, { nowSeconds: 1_800_000_000 })).toBe(false);
    expect(verifySignature(secret, body, null)).toBe(false);
    expect(verifySignature(secret, body, header, { nowSeconds: 1_800_000_301 })).toBe(false);
    expect(verifySignature(secret, body, "t=abc,v1=00")).toBe(false);
  });
});

describe("secret storage", () => {
  const key = randomBytes(32);
  it("generates high-entropy secrets", () => {
    const a = generateWebhookSecret();
    expect(a).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(generateWebhookSecret()).not.toBe(a);
  });
  it("round-trips through AES-GCM with a fresh IV each time and detects tampering", () => {
    const secret = generateWebhookSecret();
    const one = encryptSecret(secret, key);
    expect(encryptSecret(secret, key)).not.toBe(one);
    expect(one).not.toContain(secret);
    expect(decryptSecret(one, key)).toBe(secret);
    const parts = one.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => decryptSecret(parts.join("."), key)).toThrow();
    expect(() => decryptSecret(one, randomBytes(32))).toThrow();
  });
});

describe("isPrivateAddress", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.10", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "192.0.2.5", "::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "not-an-ip",
  ])("blocks %s", (address) => expect(isPrivateAddress(address)).toBe(true));
  it.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])("allows %s", (address) => expect(isPrivateAddress(address)).toBe(false));
});

describe("checkWebhookUrl", () => {
  it("requires https and a public, credential-free target", () => {
    expect(checkWebhookUrl("https://crm.example.com/hooks", false).ok).toBe(true);
    for (const bad of ["http://crm.example.com/hooks", "https://user:pass@crm.example.com/", "https://localhost:3000/x", "https://127.0.0.1/x", "https://[::1]/x", "https://169.254.169.254/latest/meta-data", "https://db.internal/x", "ftp://example.com", "not a url"]) {
      expect(checkWebhookUrl(bad, false), bad).toMatchObject({ ok: false });
    }
  });
  it("allows http and private targets only when explicitly enabled for local testing", () => {
    expect(checkWebhookUrl("http://127.0.0.1:4555/hook", true).ok).toBe(true);
    expect(checkWebhookUrl("https://user:pass@127.0.0.1/hook", true).ok).toBe(false);
  });
});

describe("retry schedule", () => {
  it("waits 5 s, 15 s, 45 s, 2 min then gives up after 5 attempts", () => {
    expect([1, 2, 3, 4].map(nextRetryDelayMs)).toEqual([5_000, 15_000, 45_000, 120_000]);
    expect(nextRetryDelayMs(MAX_DELIVERY_ATTEMPTS)).toBeNull();
    expect(MAX_DELIVERY_ATTEMPTS).toBe(5);
  });
});

describe("when events fire", () => {
  it("degradation: only on a move into a worse band at Warning or above", () => {
    expect(degradationCrossed("OK", "WARNING")).toBe(true);
    expect(degradationCrossed(undefined, "CRITICAL")).toBe(true); // first score
    expect(degradationCrossed("WARNING", "CRITICAL")).toBe(true);
    expect(degradationCrossed("WARNING", "WARNING")).toBe(false);
    expect(degradationCrossed("CRITICAL", "WARNING")).toBe(false);
    expect(degradationCrossed(undefined, "OK")).toBe(false);
  });
  it("SLA: only increases between known levels", () => {
    expect(riskElevated("LOW", "MEDIUM")).toBe(true);
    expect(riskElevated("MEDIUM", "CRITICAL")).toBe(true);
    expect(riskElevated("HIGH", "MEDIUM")).toBe(false);
    expect(riskElevated("UNKNOWN", "CRITICAL")).toBe(false);
    expect(riskElevated("HIGH", "UNKNOWN")).toBe(false);
  });
  it("closeout: only on the transition to ready", () => {
    expect(closeoutBecameReady(false, true)).toBe(true);
    expect(closeoutBecameReady(true, true)).toBe(false);
    expect(closeoutBecameReady(false, false)).toBe(false);
  });
});

describe("closeoutIsReady", () => {
  const passed = { status: "PASSED" };
  const allGates = { asBuilt: passed, boqReconciliation: { status: "WAIVED" }, punchList: passed, handover: { status: "NA" }, signOff: passed };
  const sign = (roles: string[]) => Object.fromEntries(roles.map((r) => [r, { userId: "u", at: "2026-11-14T00:00:00Z" }]));
  const allRoles = ["PROJECT_MANAGER", "NOC_ENGINEER", "INVENTORY_MANAGER", "ORG_ADMIN"];
  it("needs every gate resolved and every required sign-off", () => {
    expect(closeoutIsReady({ gates: allGates, signoffs: sign(allRoles) })).toBe(true);
    expect(closeoutIsReady({ gates: { ...allGates, punchList: { status: "PENDING" } }, signoffs: sign(allRoles) })).toBe(false);
    expect(closeoutIsReady({ gates: allGates, signoffs: sign(allRoles.slice(1)) })).toBe(false);
  });
});
