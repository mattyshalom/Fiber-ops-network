export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

export function passwordPolicyError(password: string, context: { email: string; currentPassword?: string }) {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password.length > MAX_PASSWORD_LENGTH) return `Use no more than ${MAX_PASSWORD_LENGTH} characters.`;
  if (context.currentPassword !== undefined && password === context.currentPassword) {
    return "Choose a password that is different from your current one.";
  }
  const lowered = password.toLowerCase();
  const localPart = context.email.split("@")[0]?.toLowerCase() ?? "";
  if (lowered === context.email.toLowerCase() || (localPart.length >= 4 && lowered.includes(localPart))) {
    return "The password must not contain your email name.";
  }
  if (/^(.)\1+$/.test(password)) return "Avoid repeating a single character.";
  return null;
}
