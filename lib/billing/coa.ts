import { createSocket } from "node:dgram";
import { randomInt } from "node:crypto";
import { ATTR, CODE, decodeResponse, encodeRequest, ERROR_CAUSE, ipv4, mikrotikRateLimit, text, type Attribute } from "@/lib/billing/radius-packet";

/**
 * Sends a Disconnect-Request or CoA-Request to a router over UDP and waits for
 * its answer (RFC 5176). MikroTik: `/radius incoming set accept=yes port=3799`.
 */

export type CoaTarget = { host: string; port: number; secret: string };
export type CoaSession = { username: string; sessionId: string | null; framedIp: string | null };
export type CoaOutcome =
  | { ok: true; code: number }
  | { ok: false; reason: "NAK"; errorCause: number | null; text: string }
  | { ok: false; reason: "TIMEOUT" | "BAD_ANSWER" | "ERROR"; text: string };

export function sessionAttributes(session: CoaSession): Attribute[] {
  return [
    text(ATTR.USER_NAME, session.username),
    ...(session.sessionId ? [text(ATTR.ACCT_SESSION_ID, session.sessionId)] : []),
    ...(session.framedIp ? [ipv4(ATTR.FRAMED_IP_ADDRESS, session.framedIp)] : []),
  ];
}

export async function sendDynamicAuth(kind: "DISCONNECT" | "COA", target: CoaTarget, session: CoaSession, options: { rateLimit?: string; timeoutMs?: number; tries?: number } = {}): Promise<CoaOutcome> {
  const attributes = [...sessionAttributes(session), ...(kind === "COA" && options.rateLimit ? [mikrotikRateLimit(options.rateLimit)] : [])];
  const identifier = randomInt(256);
  const { packet, authenticator } = encodeRequest(kind === "DISCONNECT" ? CODE.DISCONNECT_REQUEST : CODE.COA_REQUEST, identifier, attributes, target.secret);
  const timeoutMs = options.timeoutMs ?? 3000;
  const tries = options.tries ?? 2;
  const socket = createSocket("udp4");
  try {
    return await new Promise<CoaOutcome>((resolve) => {
      let attempt = 0; let timer: ReturnType<typeof setTimeout> | null = null;
      const send = () => {
        attempt += 1;
        socket.send(packet, target.port, target.host, (error) => { if (error) { if (timer) clearTimeout(timer); resolve({ ok: false, reason: "ERROR", text: error.message }); } });
        timer = setTimeout(() => (attempt < tries ? send() : resolve({ ok: false, reason: "TIMEOUT", text: `No answer from ${target.host}:${target.port} (is /radius incoming enabled, and the secret right?)` })), timeoutMs);
      };
      socket.on("message", (message) => {
        try {
          const answer = decodeResponse(message, authenticator, target.secret);
          if (answer.identifier !== identifier) return; // not ours
          if (timer) clearTimeout(timer);
          if (!answer.authentic) return resolve({ ok: false, reason: "BAD_ANSWER", text: "The router's answer failed the secret check (secrets differ?)." });
          if (answer.code === CODE.DISCONNECT_ACK || answer.code === CODE.COA_ACK) return resolve({ ok: true, code: answer.code });
          if (answer.code === CODE.DISCONNECT_NAK || answer.code === CODE.COA_NAK) {
            const cause = answer.errorCause;
            return resolve({ ok: false, reason: "NAK", errorCause: cause, text: `Refused by the router${cause ? `: ${ERROR_CAUSE[cause] ?? `error ${cause}`}` : ""}${answer.message ? ` (${answer.message})` : ""}` });
          }
          resolve({ ok: false, reason: "BAD_ANSWER", text: `Unexpected answer code ${answer.code}.` });
        } catch (error) {
          if (timer) clearTimeout(timer);
          resolve({ ok: false, reason: "BAD_ANSWER", text: error instanceof Error ? error.message : "Unreadable answer." });
        }
      });
      socket.on("error", (error) => { if (timer) clearTimeout(timer); resolve({ ok: false, reason: "ERROR", text: error.message }); });
      send();
    });
  } finally {
    socket.close();
  }
}
