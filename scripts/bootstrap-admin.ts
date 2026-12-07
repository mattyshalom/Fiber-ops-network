import "dotenv/config";
import bcrypt from "bcryptjs";
import { passwordPolicyError } from "@/lib/password-policy";
import { prisma } from "@/lib/prisma";

/**
 * First-run bootstrap: create the first organization and its administrator
 * from BOOTSTRAP_ORG_NAME, BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD.
 *
 * Safe to run on every deployment: if the email already exists it does
 * nothing — it never changes an existing account, so an admin who renames or
 * re-passwords themselves is not reset. With the variables unset it only
 * reports whether any user exists. The new admin is shown the
 * "password set by an administrator" prompt to choose their own password.
 *
 * BOOTSTRAP_SERVER_OWNER="true" (set by scripts/install.sh on a customer's own server): the new
 * organization owns the server (Organization.isPlatform), so its administrators see one-click
 * updates (docs/p14-updates.md). Only when no organization owns it yet. It does not make anyone a
 * platform operator: that needs the PLATFORM_ADMIN role, which this never gives.
 *
 *   npm run bootstrap
 */
async function main() {
  const orgName = process.env.BOOTSTRAP_ORG_NAME?.trim();
  const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "";
  const users = await prisma.user.count();

  if (!email) {
    console.info(users
      ? `[bootstrap] ${users} user account(s) exist; nothing to do.`
      : "[bootstrap] No user accounts exist. Set BOOTSTRAP_ORG_NAME, BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD to create the first administrator.");
    return;
  }
  if (await prisma.user.findFirst({ where: { email } })) {
    console.info(`[bootstrap] ${email} already exists; leaving it unchanged.`);
    return;
  }
  if (!orgName) throw new Error("Set BOOTSTRAP_ORG_NAME together with BOOTSTRAP_ADMIN_EMAIL.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("BOOTSTRAP_ADMIN_EMAIL is not a valid email address.");
  const policy = passwordPolicyError(password, { email });
  if (policy) throw new Error(`BOOTSTRAP_ADMIN_PASSWORD: ${policy}`);

  const passwordHash = await bcrypt.hash(password, 12);
  const result = await prisma.$transaction(async (tx) => {
    let organization = (await tx.organization.findFirst({ where: { name: orgName } })) ?? (await tx.organization.create({ data: { name: orgName } }));
    if (process.env.BOOTSTRAP_SERVER_OWNER?.trim() === "true" && !(await tx.organization.findFirst({ where: { isPlatform: true } }))) {
      organization = await tx.organization.update({ where: { id: organization.id }, data: { isPlatform: true } });
    }
    const admin = await tx.user.create({
      data: { organizationId: organization.id, email, displayName: "Administrator", role: "ORG_ADMIN", passwordHash, passwordSetByAdmin: true, passwordChangedAt: new Date() },
    });
    await tx.auditEvent.create({
      data: { organizationId: organization.id, actorId: admin.id, action: "STAFF_ACCOUNT_CREATED", entityType: "User", entityId: admin.id, details: { label: `${email} created by first-run bootstrap`, role: "ORG_ADMIN" } },
    });
    return organization;
  });
  console.info(`[bootstrap] Created organization "${result.name}" and administrator ${email}. Sign in and change the password, then remove BOOTSTRAP_ADMIN_PASSWORD from the environment.`);
}

main()
  .catch((error) => {
    console.error("[bootstrap] Failed.", error instanceof Error ? error.message : "Unknown error.");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
