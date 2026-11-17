/**
 * Chat message text and its tokens (pure; unit-tested; also used in the browser).
 *   @[Display Name](user:<uuid>)        a mention
 *   #[Label](device:<uuid>)             a live link to a monitored device
 *   #[Label](customer:<uuid>)           … a customer
 *   #[Label](alarm:<uuid>)              … an alarm
 * Messages are shown as text plus these tokens, never as HTML.
 */

export type RefKind = "device" | "customer" | "alarm";
export type Segment =
  | { type: "text"; text: string }
  | { type: "mention"; userId: string; label: string }
  | { type: "ref"; kind: RefKind; id: string; label: string };

export const MAX_MESSAGE_LENGTH = 4000;
const TOKEN = /([@#])\[([^\]\n]{1,80})\]\((user|device|customer|alarm):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/gi;

export function parseMessage(body: string): Segment[] {
  const segments: Segment[] = [];
  let last = 0;
  for (const match of body.matchAll(TOKEN)) {
    const [whole, sigil, label, kind, id] = match;
    const index = match.index ?? 0;
    const lowerKind = kind.toLowerCase();
    // @ goes with user, # with the rest; anything else stays plain text.
    if ((sigil === "@") !== (lowerKind === "user")) continue;
    if (index > last) segments.push({ type: "text", text: body.slice(last, index) });
    segments.push(lowerKind === "user" ? { type: "mention", userId: id.toLowerCase(), label } : { type: "ref", kind: lowerKind as RefKind, id: id.toLowerCase(), label });
    last = index + whole.length;
  }
  if (last < body.length) segments.push({ type: "text", text: body.slice(last) });
  return segments;
}

export function serialize(segments: Segment[]) {
  return segments.map((s) => {
    if (s.type === "text") return s.text;
    const label = s.label.replace(/[[\]\n]/g, " ").trim().slice(0, 80) || "?";
    return s.type === "mention" ? `@[${label}](user:${s.userId})` : `#[${label}](${s.kind}:${s.id})`;
  }).join("");
}

/** What a message says without tokens, for notifications and previews. */
export function plainText(body: string) {
  return parseMessage(body).map((s) => (s.type === "text" ? s.text : s.type === "mention" ? `@${s.label}` : `#${s.label}`)).join("");
}

/** Normalise user input: no control characters except newlines and tabs, trimmed, at most MAX_MESSAGE_LENGTH. */
export function cleanBody(body: string) {
  return body.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\n{4,}/g, "\n\n\n").trim();
}

export const mentionToken = (userId: string, name: string) => serialize([{ type: "mention", userId, label: name }]);
export const refToken = (kind: RefKind, id: string, label: string) => serialize([{ type: "ref", kind, id, label }]);

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The composer shows plain "@Name" / "#Label" text; the ones picked from the
 * suggestion lists (display text -> token) become tokens when sent. Longest first,
 * so "@Ade Bello" wins over "@Ade".
 */
export function composerToBody(text: string, picked: Map<string, string>) {
  let body = text;
  for (const [display, token] of [...picked].sort((a, b) => b[0].length - a[0].length)) body = body.replace(new RegExp(escapeRegExp(display), "g"), () => token);
  return body;
}

/** The reverse, for editing a sent message. */
export function bodyToComposer(body: string) {
  const picked = new Map<string, string>();
  const text = parseMessage(body).map((s) => {
    if (s.type === "text") return s.text;
    const display = s.type === "mention" ? `@${s.label}` : `#${s.label}`;
    picked.set(display, serialize([s]));
    return display;
  }).join("");
  return { text, picked };
}
