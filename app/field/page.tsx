import type { Metadata } from "next";
import { BrandStyle } from "@/app/brand-style";
import { FieldApp } from "@/app/field/field-app";
import { Login } from "@/app/login";
import { prisma } from "@/lib/prisma";
import { canUseFieldJobs } from "@/lib/roles";
import { getSession } from "@/lib/session";
import { twoFactorRequiredFor } from "@/lib/two-factor";

export const metadata: Metadata = { title: "FiberOps field jobs", manifest: "/field.webmanifest" };

/**
 * /field — the technician's job list on its own (2026-12-01): a light page for the phone that also
 * opens with no signal once it has been opened with signal (public/field-sw.js). The jobs it shows
 * are kept on the phone (app/jobs-workspace.tsx, lib/jobs/field-store.ts).
 */
export default async function FieldPage() {
  const session = await getSession();
  if (!session) return <Login />;
  const [org, me] = await Promise.all([
    prisma.organization.findUnique({ where: { id: session.organizationId }, select: { name: true, settings: true } }),
    prisma.user.findUnique({ where: { id: session.id }, select: { totpEnabledAt: true } }),
  ]);
  const blocked = !canUseFieldJobs(session.role) ? "Field jobs are for technicians and the people who send them."
    : twoFactorRequiredFor(session.role, org?.settings) && !me?.totpEnabledAt ? "Your organization requires two-step sign-in. Set it up in the full app first." : null;
  return <><BrandStyle settings={org?.settings} /><FieldApp name={session.name} organization={org?.name ?? ""} blocked={blocked} /></>;
}
