import { beforeEach, describe, expect, it } from "vitest";
import {
  LOGIN_LOCK_MS,
  MAX_FAILED_LOGINS,
  clearLoginFailures,
  loginRetryAfterSeconds,
  recordLoginFailure,
} from "@/lib/login-throttle";
import { passwordPolicyError } from "@/lib/password-policy";

describe("passwordPolicyError", () => {
  const context = { email: "jane.doe@example.com" };
  it("accepts a strong password", () => {
    expect(passwordPolicyError("correct-horse-battery", context)).toBeNull();
  });
  it("rejects short, repeated, email-derived and unchanged passwords", () => {
    expect(passwordPolicyError("short", context)).toMatch(/at least 12/);
    expect(passwordPolicyError("aaaaaaaaaaaaaa", context)).toMatch(/repeating/);
    expect(passwordPolicyError("jane.doe-2026-x", context)).toMatch(/email/);
    expect(passwordPolicyError("same-password-123", { ...context, currentPassword: "same-password-123" })).toMatch(/different/);
  });
});

describe("login throttle", () => {
  beforeEach(() => clearLoginFailures("k"));
  it("locks after repeated failures and expires", () => {
    const start = 1_000_000;
    for (let i = 0; i < MAX_FAILED_LOGINS - 1; i += 1) recordLoginFailure("k", start);
    expect(loginRetryAfterSeconds("k", start)).toBe(0);
    recordLoginFailure("k", start);
    expect(loginRetryAfterSeconds("k", start + 1000)).toBeGreaterThan(0);
    expect(loginRetryAfterSeconds("k", start + LOGIN_LOCK_MS)).toBe(0);
  });
  it("clears on success", () => {
    for (let i = 0; i < MAX_FAILED_LOGINS; i += 1) recordLoginFailure("k", 1);
    clearLoginFailures("k");
    expect(loginRetryAfterSeconds("k", 2)).toBe(0);
  });
});
