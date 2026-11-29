import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, codeFor, hashRecoveryCode, isRecoveryCode, newRecoveryCodes, newSecret, otpauthUri, stepAt, verifyCode } from "@/lib/totp";

// RFC 6238 appendix B, SHA-1 seed "12345678901234567890".
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890"));

describe("TOTP", () => {
  it("matches the RFC 6238 test vectors", () => {
    expect(codeFor(RFC_SECRET, stepAt(59_000), 8)).toBe("94287082");
    expect(codeFor(RFC_SECRET, stepAt(1_111_111_109_000), 8)).toBe("07081804");
    expect(codeFor(RFC_SECRET, stepAt(1_234_567_890_000), 8)).toBe("89005924");
    expect(codeFor(RFC_SECRET, stepAt(20_000_000_000_000), 8)).toBe("65353130");
  });

  it("round-trips base32 and makes 160-bit secrets", () => {
    const s = newSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Encode(base32Decode(s))).toBe(s);
    expect(() => base32Decode("not base32!")).toThrow();
  });

  it("accepts the current code and one step of drift, refuses others", () => {
    const secret = newSecret();
    const t = 1_700_000_000_000;
    const now = stepAt(t);
    expect(verifyCode(secret, codeFor(secret, now), t)).toBe(now);
    expect(verifyCode(secret, codeFor(secret, now - 1), t)).toBe(now - 1);
    expect(verifyCode(secret, codeFor(secret, now + 1), t)).toBe(now + 1);
    expect(verifyCode(secret, codeFor(secret, now - 3), t)).toBeNull();
    expect(verifyCode(secret, "12345", t)).toBeNull();
    expect(verifyCode(secret, "abcdef", t)).toBeNull();
  });

  it("refuses a code that was already used (replay)", () => {
    const secret = newSecret();
    const t = 1_700_000_000_000;
    const now = stepAt(t);
    const code = codeFor(secret, now);
    expect(verifyCode(secret, code, t, now)).toBeNull();
    expect(verifyCode(secret, codeFor(secret, now - 1), t, now)).toBeNull();
    expect(verifyCode(secret, codeFor(secret, now + 1), t, now)).toBe(now + 1);
  });

  it("builds the authenticator link", () => {
    expect(otpauthUri("FiberOps (IFB)", "a@b.ng", "ABC")).toBe("otpauth://totp/FiberOps%20(IFB)%3Aa%40b.ng?secret=ABC&issuer=FiberOps%20(IFB)&algorithm=SHA1&digits=6&period=30");
  });

  it("makes distinct recovery codes and hashes them independent of format", () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(isRecoveryCode(c)).toBe(true);
    expect(isRecoveryCode("123456")).toBe(false);
    expect(hashRecoveryCode("ABCD-efgh-jkmn")).toBe(hashRecoveryCode("abcdefghjkmn"));
  });
});
