import "dotenv/config";
import { writeFileSync } from "node:fs";
import bcrypt from "bcryptjs";
import { generatePassword } from "@/lib/billing/nt-hash";
import { prisma } from "@/lib/prisma";

/**
 * The platform operator (docs/p11-modules.md §7) belongs to the platform owner's own organization
 * (Organization.isPlatform), never to an ISP's. Run on the server only; none of this can be done
 * from the app.
 *
 *   npm run platform-admin
 *       list the platform organization and its operators
 *   npm run platform-admin -- --setup "<Organization name>" <email> "<Full name>" [password-file]
 *       create the platform organization and its first operator (once). The one-time password is
 *       written to password-file if given, otherwise printed; it must be changed at first sign-in.
 *   npm run platform-admin -- <email>
 *       promote another account that is already in the platform organization
 */
async function list() {
  const orgs = await prisma.organization.findMany({ where: { isPlatform: true }, select: { name: true, users: { where: { role: "PLATFORM_ADMIN" }, select: { email: true, isActive: true } } } });
  if (!orgs.length) { console.info('No platform organization yet. Run: npm run platform-admin -- --setup "<Organization name>" <email> "<Full name>"'); return; }
  for (const o of orgs) console.info(`${o.name} (platform)\n${o.users.map((u) => `  ${u.email}${u.isActive ? "" : " — inactive"}`).join("\n") || "  no operators"}`);
  const stray = await prisma.user.findMany({ where: { role: "PLATFORM_ADMIN", organization: { isPlatform: false } }, select: { email: true, organization: { select: { name: true } } } });
  for (const s of stray) console.warn(`WARNING: ${s.email} (${s.organization.name}) has the platform role in an ISP organization; it gives no platform access. Change it back to ORG_ADMIN.`);
}

async function setup(name: string, email: string, displayName: string, passwordFile?: string) {
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !displayName) throw new Error('Usage: --setup "<Organization name>" <email> "<Full name>" [password-file]');
  if (await prisma.organization.findFirst({ where: { isPlatform: true } })) throw new Error("A platform organization already exists. Add operators to it with: npm run platform-admin -- <email>");
  if (await prisma.user.findFirst({ where: { email } })) throw new Error(`${email} already has an account. Use a separate e-mail for the platform operator.`);
  const password = generatePassword(16);
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    // Core only: the platform organization runs the platform, it does not operate a network.
    const org = await tx.organization.create({ data: { name, isPlatform: true, modules: ["core"], modulesChangedAt: now } });
    const user = await tx.user.create({ data: { organizationId: org.id, email, displayName, role: "PLATFORM_ADMIN", passwordHash: await bcrypt.hash(password, 12), passwordSetByAdmin: true, passwordChangedAt: now } });
    await tx.auditEvent.create({ data: { organizationId: org.id, actorId: null, action: "PLATFORM_ORGANIZATION_CREATED", entityType: "Organization", entityId: org.id,
      details: { label: `Platform organization "${name}" created with operator ${email} from the server`, operatorId: user.id } } });
  });
  if (passwordFile) {
    writeFileSync(passwordFile, `Platform operator ${email}\r\nOne-time password (change it at first sign-in, then delete this file): ${password}\r\n`);
    console.info(`Platform organization "${name}" created. ${email}'s one-time password is in ${passwordFile}.`);
  } else {
    console.info(`Platform organization "${name}" created.\n${email} one-time password (shown once; it must be changed at first sign-in): ${password}`);
  }
}

async function promote(email: string) {
  const user = await prisma.user.findFirst({ where: { email }, select: { id: true, role: true, organizationId: true, organization: { select: { isPlatform: true, name: true } } } });
  if (!user) throw new Error(`No account with e-mail ${email}.`);
  if (!user.organization.isPlatform) throw new Error(`${email} belongs to "${user.organization.name}", an ISP organization. Platform operators must be in the platform organization (see --setup).`);
  if (user.role === "PLATFORM_ADMIN") { console.info(`${email} is already a platform operator.`); return; }
  await prisma.$transaction([
    // A new session version signs them out, so the new role applies at their next sign-in.
    prisma.user.update({ where: { id: user.id }, data: { role: "PLATFORM_ADMIN", sessionVersion: { increment: 1 } } }),
    prisma.auditEvent.create({ data: { organizationId: user.organizationId, actorId: null, action: "PLATFORM_OPERATOR_PROMOTED", entityType: "User", entityId: user.id, details: { label: `${email} made platform operator (was ${user.role}) from the server`, from: user.role } } }),
  ]);
  console.info(`${email} is now a platform operator. Sign in again to see the Platform console.`);
}

async function main() {
  const [first, ...rest] = process.argv.slice(2);
  if (!first) return list();
  if (first === "--setup") return setup(rest[0]?.trim() ?? "", rest[1]?.trim().toLowerCase() ?? "", rest[2]?.trim() ?? "", rest[3]);
  return promote(first.trim().toLowerCase());
}

main()
  .catch((error) => { console.error("[platform-admin]", error instanceof Error ? error.message : error); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
