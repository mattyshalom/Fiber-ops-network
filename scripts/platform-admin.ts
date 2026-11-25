import "dotenv/config";
import { prisma } from "@/lib/prisma";

/**
 * Make an existing account the platform operator (docs/p11-modules.md §7), or list who is.
 * Run on the server only; the role cannot be given from the app.
 *
 *   npm run platform-admin              list platform operators
 *   npm run platform-admin -- <email>   promote this account
 */
async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email) {
    const admins = await prisma.user.findMany({ where: { role: "PLATFORM_ADMIN" }, select: { email: true, isActive: true, organization: { select: { name: true } } } });
    console.info(admins.length ? admins.map((a) => `${a.email} (${a.organization.name})${a.isActive ? "" : " — inactive"}`).join("\n") : "No platform operator yet. Run: npm run platform-admin -- <email>");
    return;
  }
  const user = await prisma.user.findFirst({ where: { email }, select: { id: true, role: true, organizationId: true } });
  if (!user) throw new Error(`No account with e-mail ${email}.`);
  if (user.role === "PLATFORM_ADMIN") { console.info(`${email} is already the platform operator.`); return; }
  await prisma.$transaction([
    // A new session version signs them out, so the new role applies at their next sign-in.
    prisma.user.update({ where: { id: user.id }, data: { role: "PLATFORM_ADMIN", sessionVersion: { increment: 1 } } }),
    prisma.auditEvent.create({ data: { organizationId: user.organizationId, actorId: null, action: "PLATFORM_OPERATOR_PROMOTED", entityType: "User", entityId: user.id, details: { label: `${email} made platform operator (was ${user.role}) from the server`, from: user.role } } }),
  ]);
  console.info(`${email} is now the platform operator. Sign in again to see the Platform console.`);
}

main()
  .catch((error) => { console.error("[platform-admin]", error instanceof Error ? error.message : error); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
