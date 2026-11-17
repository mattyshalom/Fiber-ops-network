import { z } from "zod";
import { decryptSecret, encryptSecret } from "@/lib/webhooks/crypto";

/**
 * SNMP credentials. Stored encrypted (the same AES-GCM key as webhook secrets,
 * WEBHOOK_SECRET_KEY or derived from SESSION_SECRET) and never returned by the
 * API: screens see only a hint such as "v2c community ••••ic".
 * The NMS only reads from devices; these credentials are never used to write.
 */
export const snmpCredentialsSchema = z.discriminatedUnion("version", [
  z.object({
    version: z.literal("V2C"),
    community: z.string().min(1, "Enter the SNMP community.").max(128),
  }).strict(),
  z.object({
    version: z.literal("V3"),
    username: z.string().min(1, "Enter the SNMPv3 user name.").max(64),
    securityLevel: z.enum(["noAuthNoPriv", "authNoPriv", "authPriv"]),
    authProtocol: z.enum(["md5", "sha", "sha224", "sha256", "sha384", "sha512"]).optional(),
    authKey: z.string().min(8, "SNMPv3 authentication keys are at least 8 characters.").max(128).optional(),
    privProtocol: z.enum(["des", "aes", "aes256b", "aes256r"]).optional(),
    privKey: z.string().min(8, "SNMPv3 privacy keys are at least 8 characters.").max(128).optional(),
  }).strict().superRefine((value, context) => {
    if (value.securityLevel !== "noAuthNoPriv" && (!value.authProtocol || !value.authKey)) {
      context.addIssue({ code: "custom", message: "Choose an authentication protocol and key for this security level." });
    }
    if (value.securityLevel === "authPriv" && (!value.privProtocol || !value.privKey)) {
      context.addIssue({ code: "custom", message: "Choose a privacy protocol and key for authPriv." });
    }
  }),
]);

export type SnmpCredentials = z.infer<typeof snmpCredentialsSchema>;

export function encryptCredentials(credentials: SnmpCredentials) {
  return encryptSecret(JSON.stringify(credentials));
}

export function decryptCredentials(stored: string): SnmpCredentials {
  return snmpCredentialsSchema.parse(JSON.parse(decryptSecret(stored)));
}

/** Safe to show: the version and the last two characters of the community or the v3 user. */
export function credentialHint(credentials: SnmpCredentials) {
  if (credentials.version === "V2C") return `v2c community ••••${credentials.community.slice(-2)}`;
  return `v3 user ${credentials.username} (${credentials.securityLevel})`;
}
