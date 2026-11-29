import "dotenv/config";
import { prisma } from "@/lib/prisma";

/**
 * Clear one account's two-step sign-in on the server (docs/p13-operations-platform-plan.md T1),
 * for an administrator who lost both the phone and the recovery codes. Signs the account out
 * everywhere and is recorded in the audit log. Staff accounts can be reset from Staff management.
 *
 *   npm run reset-two-factor -- <e-mail>
 */
async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email) { console.error("Usage: npm run reset-two-factor -- <e-mail>"); process.exitCode = 2; return; }
  const user = await prisma.user.findFirst({ where: { email }, select: { id: true, organizationId: true, displayName: true, totpEnabledAt: true } });
  if (!user) { console.error(`No account with the e-mail ${email}.`); process.exitCode = 1; return; }
  if (!user.totpEnabledAt) { console.info(`${email} does not use two-step sign-in; nothing to do.`); return; }
  await prisma.$transaction([
    prisma.user.update({ where: { id: user.id }, data: { totpSecret: null, totpPendingSecret: null, totpEnabledAt: null, totpLastStep: null, totpRecoveryCodes: [], sessionVersion: { increment: 1 } } }),
    prisma.auditEvent.create({ data: { organizationId: user.organizationId, actorId: null, action: "TWO_FACTOR_RESET_ON_SERVER", entityType: "User", entityId: user.id, details: { label: user.displayName, searchText: `${user.displayName} two-step sign-in reset on the server` } } }),
  ]);
  console.info(`Two-step sign-in cleared for ${email}. They are signed out; if the organization requires it, they set it up again after signing in.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
