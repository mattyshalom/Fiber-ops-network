import { createHash } from "node:crypto";

/**
 * RADIUS Dynamic Authorization packets (RFC 5176): Disconnect-Request and
 * CoA-Request to a router, and checking its answer (pure; unit-tested and
 * cross-checked against FreeRADIUS). docs/p9-billing.md §3.
 *
 * Request Authenticator (RFC 5176 §3.5, as for accounting, RFC 2866):
 *   MD5(Code + Identifier + Length + 16 zero octets + Attributes + Secret)
 * Response Authenticator (RFC 2865 §3):
 *   MD5(Code + Identifier + Length + Request Authenticator + Attributes + Secret)
 */

export const CODE = { DISCONNECT_REQUEST: 40, DISCONNECT_ACK: 41, DISCONNECT_NAK: 42, COA_REQUEST: 43, COA_ACK: 44, COA_NAK: 45 } as const;
export const ATTR = { USER_NAME: 1, NAS_IP_ADDRESS: 4, FRAMED_IP_ADDRESS: 8, REPLY_MESSAGE: 18, VENDOR_SPECIFIC: 26, ACCT_SESSION_ID: 44, ERROR_CAUSE: 101 } as const;
const MIKROTIK_VENDOR = 14988;
const MIKROTIK_RATE_LIMIT = 8;

/** RFC 5176 §3.5 Error-Cause values, in words. */
export const ERROR_CAUSE: Record<number, string> = {
  201: "Residual session context removed", 401: "Unsupported attribute", 402: "Missing attribute", 403: "NAS identification mismatch",
  404: "Invalid request", 405: "Unsupported service", 406: "Unsupported extension", 407: "Invalid attribute value",
  501: "Administratively prohibited", 502: "Request not routable", 503: "Session not found", 504: "Session context not removable",
  505: "Other proxy processing error", 506: "Resources unavailable", 507: "Request initiated", 508: "Multiple session selection unsupported",
};

export type Attribute = { type: number; value: Buffer };
export const text = (type: number, value: string): Attribute => ({ type, value: Buffer.from(value, "utf8") });
export const ipv4 = (type: number, value: string): Attribute => ({ type, value: Buffer.from(value.split(".").map(Number)) });
/** MikroTik rate limit as a vendor-specific attribute (dictionary.mikrotik: Mikrotik-Rate-Limit = 8). */
export function mikrotikRateLimit(value: string): Attribute {
  const data = Buffer.from(value, "utf8");
  const vsa = Buffer.alloc(6 + data.length);
  vsa.writeUInt32BE(MIKROTIK_VENDOR, 0); vsa.writeUInt8(MIKROTIK_RATE_LIMIT, 4); vsa.writeUInt8(2 + data.length, 5); data.copy(vsa, 6);
  return { type: ATTR.VENDOR_SPECIFIC, value: vsa };
}

function encodeAttributes(attributes: Attribute[]) {
  return Buffer.concat(attributes.map((a) => {
    if (a.value.length > 253) throw new Error(`Attribute ${a.type} is too long.`);
    return Buffer.concat([Buffer.from([a.type, a.value.length + 2]), a.value]);
  }));
}
const md5 = (...parts: Buffer[]) => createHash("md5").update(Buffer.concat(parts)).digest();

export function encodeRequest(code: number, identifier: number, attributes: Attribute[], secret: string) {
  const attrs = encodeAttributes(attributes);
  const length = 20 + attrs.length;
  if (length > 4096) throw new Error("RADIUS packet too large.");
  const header = Buffer.alloc(4);
  header.writeUInt8(code, 0); header.writeUInt8(identifier & 0xff, 1); header.writeUInt16BE(length, 2);
  const authenticator = md5(header, Buffer.alloc(16), attrs, Buffer.from(secret, "utf8"));
  return { packet: Buffer.concat([header, authenticator, attrs]), authenticator };
}

export type Decoded = { code: number; identifier: number; attributes: Attribute[]; authentic: boolean; errorCause: number | null; message: string | null };

/** Parse a router's answer and check it was made with our secret for our request. */
export function decodeResponse(packet: Buffer, requestAuthenticator: Buffer, secret: string): Decoded {
  if (packet.length < 20) throw new Error("RADIUS answer too short.");
  const code = packet.readUInt8(0); const identifier = packet.readUInt8(1); const length = packet.readUInt16BE(2);
  if (length < 20 || length > packet.length) throw new Error("RADIUS answer has a bad length.");
  const attrs = packet.subarray(20, length);
  const expected = md5(packet.subarray(0, 4), requestAuthenticator, attrs, Buffer.from(secret, "utf8"));
  const attributes: Attribute[] = [];
  for (let i = 0; i < attrs.length;) {
    const type = attrs.readUInt8(i); const len = attrs.readUInt8(i + 1);
    if (len < 2 || i + len > attrs.length) throw new Error("RADIUS answer has a bad attribute.");
    attributes.push({ type, value: attrs.subarray(i + 2, i + len) });
    i += len;
  }
  const cause = attributes.find((a) => a.type === ATTR.ERROR_CAUSE && a.value.length === 4);
  const message = attributes.find((a) => a.type === ATTR.REPLY_MESSAGE);
  return { code, identifier, attributes, authentic: expected.equals(packet.subarray(4, 20)), errorCause: cause ? cause.value.readUInt32BE(0) : null, message: message ? message.value.toString("utf8") : null };
}

/** Build an answer (used by tests and the fake router). */
export function encodeResponse(code: number, identifier: number, requestAuthenticator: Buffer, attributes: Attribute[], secret: string) {
  const attrs = encodeAttributes(attributes);
  const header = Buffer.alloc(4);
  header.writeUInt8(code, 0); header.writeUInt8(identifier, 1); header.writeUInt16BE(20 + attrs.length, 2);
  return Buffer.concat([header, md5(header, requestAuthenticator, attrs, Buffer.from(secret, "utf8")), attrs]);
}

/** Check a request's authenticator (the fake router in tests). */
export function verifyRequest(packet: Buffer, secret: string) {
  const length = packet.readUInt16BE(2);
  const expected = md5(packet.subarray(0, 4), Buffer.alloc(16), packet.subarray(20, length), Buffer.from(secret, "utf8"));
  return expected.equals(packet.subarray(4, 20));
}
