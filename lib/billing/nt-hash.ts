import { randomInt } from "node:crypto";

/**
 * PPPoE passwords (docs/p9-billing.md §2). MikroTik and FreeRADIUS use MS-CHAPv2,
 * which checks against the NT hash: MD4 of the password in UTF-16LE. Only the
 * hash is stored. MD4 is implemented here because Node's OpenSSL 3 build often
 * ships without it; it is used for nothing else.
 */

function md4(input: Uint8Array): Uint8Array {
  const rotl = (x: number, n: number) => (x << n) | (x >>> (32 - n));
  const length = input.length;
  const padded = new Uint8Array((((length + 8) >> 6) + 1) * 64);
  padded.set(input);
  padded[length] = 0x80;
  const bits = length * 8;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, bits >>> 0, true);
  view.setUint32(padded.length - 4, Math.floor(bits / 2 ** 32), true);
  let a = 0x67452301, b = 0xefcdab89, c = 0x98badcfe, d = 0x10325476;
  const F = (x: number, y: number, z: number) => (x & y) | (~x & z);
  const G = (x: number, y: number, z: number) => (x & y) | (x & z) | (y & z);
  const H = (x: number, y: number, z: number) => x ^ y ^ z;
  for (let offset = 0; offset < padded.length; offset += 64) {
    const X = Array.from({ length: 16 }, (_, i) => view.getUint32(offset + i * 4, true));
    const [aa, bb, cc, dd] = [a, b, c, d];
    for (const i of [0, 4, 8, 12]) {
      a = rotl((a + F(b, c, d) + X[i]) | 0, 3); d = rotl((d + F(a, b, c) + X[i + 1]) | 0, 7);
      c = rotl((c + F(d, a, b) + X[i + 2]) | 0, 11); b = rotl((b + F(c, d, a) + X[i + 3]) | 0, 19);
    }
    for (const i of [0, 1, 2, 3]) {
      a = rotl((a + G(b, c, d) + X[i] + 0x5a827999) | 0, 3); d = rotl((d + G(a, b, c) + X[i + 4] + 0x5a827999) | 0, 5);
      c = rotl((c + G(d, a, b) + X[i + 8] + 0x5a827999) | 0, 9); b = rotl((b + G(c, d, a) + X[i + 12] + 0x5a827999) | 0, 13);
    }
    for (const i of [0, 2, 1, 3]) {
      a = rotl((a + H(b, c, d) + X[i] + 0x6ed9eba1) | 0, 3); d = rotl((d + H(a, b, c) + X[i + 8] + 0x6ed9eba1) | 0, 9);
      c = rotl((c + H(d, a, b) + X[i + 4] + 0x6ed9eba1) | 0, 11); b = rotl((b + H(c, d, a) + X[i + 12] + 0x6ed9eba1) | 0, 15);
    }
    a = (a + aa) | 0; b = (b + bb) | 0; c = (c + cc) | 0; d = (d + dd) | 0;
  }
  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  [a, b, c, d].forEach((word, i) => outView.setUint32(i * 4, word >>> 0, true));
  return out;
}

/** NT hash as 32 upper-case hex characters (FreeRADIUS NT-Password). */
export function ntHash(password: string): string {
  const utf16 = new Uint8Array(password.length * 2);
  for (let i = 0; i < password.length; i++) { const code = password.charCodeAt(i); utf16[i * 2] = code & 0xff; utf16[i * 2 + 1] = code >> 8; }
  return Array.from(md4(utf16), (byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
}

/** md4 of raw bytes, exported for the test vectors only. */
export const md4Hex = (bytes: Uint8Array) => Array.from(md4(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

// No look-alike characters (0/O, 1/l/I): passwords are read out over the phone and typed into routers.
const ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function generatePassword(length = 10) {
  return Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
}

/** PPPoE user names: letters, digits, dot, dash, underscore, @ (for realms); 3–64 characters. */
export const USERNAME_RE = /^[A-Za-z0-9._@-]{3,64}$/;
