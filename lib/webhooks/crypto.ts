import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "crypto";

/**
 * Webhook secrets and signatures.
 *
 * Secrets: "whsec_" + 32 random bytes (base64url). Signing needs the secret
 * itself, so it is stored encrypted (AES-256-GCM) — never as a hash. The key is
 * WEBHOOK_SECRET_KEY (32 bytes, base64) or, if unset, derived from
 * SESSION_SECRET with HKDF under a webhook-specific label.
 *
 * Signature header (Stripe-style, so a captured delivery cannot be replayed later):
 *   X-FiberOps-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
 */

export const SIGNATURE_HEADER = "X-FiberOps-Signature";
export const DEFAULT_TOLERANCE_SECONDS = 300;

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}

/** Last 4 characters, for display ("…a1B2"). */
export function secretHint(secret: string): string {
  return secret.slice(-4);
}

function encryptionKey(): Buffer {
  const explicit = process.env.WEBHOOK_SECRET_KEY;
  if (explicit) {
    const key = Buffer.from(explicit, "base64");
    if (key.length !== 32) throw new Error("WEBHOOK_SECRET_KEY must be 32 bytes, base64-encoded.");
    return key;
  }
  const session = process.env.SESSION_SECRET;
  if (!session || session.length < 32) throw new Error("Set WEBHOOK_SECRET_KEY (or SESSION_SECRET) to store webhook secrets.");
  return Buffer.from(hkdfSync("sha256", session, "thinknet-fiberops", "webhook-secret-encryption-v1", 32));
}

/** "v1.<iv>.<tag>.<ciphertext>", all base64url. */
export function encryptSecret(secret: string, key: Buffer = encryptionKey()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
}

export function decryptSecret(stored: string, key: Buffer = encryptionKey()): string {
  const [version, iv, tag, ciphertext] = stored.split(".");
  if (version !== "v1" || !iv || !tag || !ciphertext) throw new Error("Unrecognised encrypted secret format.");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
}

export function signPayload(secret: string, body: string, timestampSeconds: number = Math.floor(Date.now() / 1000)): string {
  const mac = createHmac("sha256", secret).update(`${timestampSeconds}.${body}`).digest("hex");
  return `t=${timestampSeconds},v1=${mac}`;
}

/**
 * Receiver-side check (also documented in the README for integrators): the
 * signature matches the raw body and the timestamp is within the tolerance.
 */
export function verifySignature(
  secret: string,
  body: string,
  header: string | null | undefined,
  { toleranceSeconds = DEFAULT_TOLERANCE_SECONDS, nowSeconds = Math.floor(Date.now() / 1000) } = {},
): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=", 2) as [string, string]));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1 || Math.abs(nowSeconds - t) > toleranceSeconds) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(`${t}.${body}`).digest("hex"), "utf8");
  const given = Buffer.from(parts.v1, "utf8");
  return expected.length === given.length && timingSafeEqual(expected, given);
}
