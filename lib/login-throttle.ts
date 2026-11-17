export const MAX_FAILED_LOGINS = 5;
export const LOGIN_LOCK_MS = 15 * 60 * 1000;

type Entry = { failures: number; firstFailureAt: number };

// In-memory only: limits online guessing per process; use a shared store when running several app instances.
const attempts = new Map<string, Entry>();

export function loginThrottleKey(email: string, ip: string) {
  return `${email.toLowerCase()}|${ip}`;
}

export function loginRetryAfterSeconds(key: string, now = Date.now()) {
  const entry = attempts.get(key);
  if (!entry) return 0;
  if (now - entry.firstFailureAt >= LOGIN_LOCK_MS) {
    attempts.delete(key);
    return 0;
  }
  return entry.failures >= MAX_FAILED_LOGINS ? Math.ceil((entry.firstFailureAt + LOGIN_LOCK_MS - now) / 1000) : 0;
}

export function recordLoginFailure(key: string, now = Date.now()) {
  const entry = attempts.get(key);
  if (!entry || now - entry.firstFailureAt >= LOGIN_LOCK_MS) {
    attempts.set(key, { failures: 1, firstFailureAt: now });
    return;
  }
  entry.failures += 1;
  if (attempts.size > 5000) {
    for (const [existingKey, value] of attempts) if (now - value.firstFailureAt >= LOGIN_LOCK_MS) attempts.delete(existingKey);
  }
}

export function clearLoginFailures(key: string) {
  attempts.delete(key);
}
