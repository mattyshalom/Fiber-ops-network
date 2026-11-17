import { lookup as dnsLookup, type LookupAddress } from "dns";
import { isIP } from "net";

/**
 * Webhook target safety (SSRF). Admins type the URL, the server makes the
 * request — so the server must never be pointed at itself, the database, the
 * local network or cloud metadata endpoints.
 *
 * - https only (http allowed only when private targets are allowed, for local testing);
 * - no credentials in the URL;
 * - every resolved address must be public. This is checked when the URL is
 *   saved AND inside the connection's own DNS lookup, so a hostname that is
 *   re-pointed at a private address after registration (DNS rebinding) is
 *   still refused. Redirects are never followed by the sender.
 *
 * WEBHOOK_ALLOW_PRIVATE_TARGETS=true lifts the address rule for local
 * development only.
 */

export const allowPrivateTargets = () => process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS?.trim().toLowerCase() === "true";

/** True for loopback, private, link-local, CGNAT, multicast, reserved and other non-public addresses. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPrivateIpv4(address);
  if (family === 6) {
    const lower = address.toLowerCase().split("%")[0];
    // IPv4 embedded in IPv6 (::ffff:a.b.c.d mapped, ::a.b.c.d compatible, or the hex forms) reaches IPv4 hosts.
    const dotted = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (dotted) return isPrivateIpv4(dotted[1]);
    const hex = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
    if (hex) {
      const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16);
      return isPrivateIpv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    if (lower === "::" || lower === "::1") return true;
    const first = parseInt(lower.split(":")[0] || "0", 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (lower.startsWith("64:ff9b:")) return true; // NAT64 can reach IPv4 private space
    if (lower.startsWith("2001:db8:") || lower.startsWith("2001:0db8:")) return true; // documentation
    return false;
  }
  return true; // not an IP at all — treat as unsafe
}

function isPrivateIpv4(address: string): boolean {
  const [a, b] = address.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 || // this-network, private, loopback, multicast + reserved
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64/10
    (a === 169 && b === 254) || // link-local incl. cloud metadata 169.254.169.254
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) || // 192.0.0/24 + 192.0.2/24 documentation
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51) || (a === 203 && b === 0) // documentation
  );
}

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

/** Static checks on the URL text (no DNS). */
export function checkWebhookUrl(raw: string, allowPrivate = allowPrivateTargets()): UrlCheck {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return { ok: false, reason: "Enter a full URL, e.g. https://crm.example.com/webhooks/fiberops." }; }
  if (url.protocol !== "https:" && !(allowPrivate && url.protocol === "http:")) return { ok: false, reason: "Webhook URLs must use https." };
  if (url.username || url.password) return { ok: false, reason: "Do not put credentials in the URL; verify the signature instead." };
  if (raw.length > 2000) return { ok: false, reason: "The URL is too long." };
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!allowPrivate && (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal"))) {
    return { ok: false, reason: "The URL points at a local or internal host." };
  }
  if (!allowPrivate && isIP(host) && isPrivateAddress(host)) return { ok: false, reason: "The URL points at a private or reserved IP address." };
  return { ok: true, url };
}

/** Full check including DNS: every address the host resolves to must be public. */
export async function resolveWebhookUrl(raw: string, allowPrivate = allowPrivateTargets()): Promise<UrlCheck> {
  const check = checkWebhookUrl(raw, allowPrivate);
  if (!check.ok || allowPrivate) return check;
  const host = check.url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return check;
  try {
    const addresses = await new Promise<LookupAddress[]>((resolve, reject) =>
      dnsLookup(host, { all: true }, (error, result) => (error ? reject(error) : resolve(result))));
    if (!addresses.length) return { ok: false, reason: "The host name does not resolve." };
    if (addresses.some((a) => isPrivateAddress(a.address))) return { ok: false, reason: "The host name resolves to a private or reserved address." };
    return check;
  } catch {
    return { ok: false, reason: "The host name does not resolve." };
  }
}

/**
 * A `lookup` for http(s).request that refuses private addresses at connect
 * time, so the address actually connected to is the one that was checked.
 */
export function guardedLookup(allowPrivate = allowPrivateTargets()) {
  return (hostname: string, options: object, callback: (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void) => {
    dnsLookup(hostname, { ...(options as object), all: true }, (error, addresses) => {
      if (error) return callback(error, "", 0);
      const list = addresses as LookupAddress[];
      const blocked = !allowPrivate && list.some((a) => isPrivateAddress(a.address));
      if (blocked || !list.length) {
        const refused = Object.assign(new Error(`Refused to connect: ${hostname} resolves to a private or reserved address.`), { code: "EWEBHOOKPRIVATE" });
        return callback(refused, "", 0);
      }
      if ((options as { all?: boolean }).all) return callback(null, list);
      return callback(null, list[0].address, list[0].family);
    });
  };
}
