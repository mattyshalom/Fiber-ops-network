import { describe, expect, it } from "vitest";
import { generatePassword, md4Hex, ntHash, USERNAME_RE } from "@/lib/billing/nt-hash";

const ascii = (s: string) => new TextEncoder().encode(s);

describe("MD4 (RFC 1320 test suite)", () => {
  it.each([
    ["", "31d6cfe0d16ae931b73c59d7e0c089c0"],
    ["a", "bde52cb31de33e46245e05fbdbd6fb24"],
    ["abc", "a448017aaf21d8525fc10ae87aa6729d"],
    ["message digest", "d9130a8164549fe818874806e1c7014b"],
    ["abcdefghijklmnopqrstuvwxyz", "d79e1c308aa5bbcdeea8ed63df412da9"],
    ["12345678901234567890123456789012345678901234567890123456789012345678901234567890", "e33b4ddc9c38f2199c3e7b164fcc0536"],
  ])("md4(%j)", (input, hex) => expect(md4Hex(ascii(input))).toBe(hex));
});

describe("NT hash", () => {
  it("matches known NT hashes", () => {
    expect(ntHash("password")).toBe("8846F7EAEE8FB117AD06BDD830B7586C");
    expect(ntHash("")).toBe("31D6CFE0D16AE931B73C59D7E0C089C0");
  });
  it("generates readable passwords and checks user names", () => {
    const p = generatePassword();
    expect(p).toMatch(/^[a-km-zA-HJ-NP-Z2-9]{10}$/);
    expect(generatePassword()).not.toBe(p);
    expect(USERNAME_RE.test("tn-0042@thinknet")).toBe(true);
    expect(USERNAME_RE.test("has space")).toBe(false);
    expect(USERNAME_RE.test("x'; DROP")).toBe(false);
  });
});
