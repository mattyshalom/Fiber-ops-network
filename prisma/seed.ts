import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { tubeNumberForStrand } from "../lib/cable";

const prisma = new PrismaClient();

async function main() {
  const email = process.env.DEMO_EMAIL?.trim().toLowerCase();
  const password = process.env.DEMO_PASSWORD;
  if (!email || !password || password.length < 12) {
    throw new Error("Set DEMO_EMAIL and a DEMO_PASSWORD of at least 12 characters before seeding.");
  }

  // Synthetic demonstration values only — not ThinkNet's real optical plant limits.
  const demoOpticalBudget = {
    downstream: { wavelengthNm: 1490, transmitterPowerDbm: 3, receiverSensitivityDbm: -28, receiverOverloadDbm: -8 },
    upstream: { wavelengthNm: 1310, transmitterPowerDbm: 2, receiverSensitivityDbm: -30, receiverOverloadDbm: null },
  };
  const organization = await prisma.organization.upsert({
    where: { id: "11111111-1111-4111-8111-111111111111" },
    update: { name: "ThinkNet Limited (synthetic demo)", settings: { opticalBudget: demoOpticalBudget } },
    create: { id: "11111111-1111-4111-8111-111111111111", name: "ThinkNet Limited (synthetic demo)", settings: { opticalBudget: demoOpticalBudget } },
  });
  const region = await prisma.region.upsert({
    where: { organizationId_name: { organizationId: organization.id, name: "Akute–Alagbole (synthetic)" } },
    update: {},
    create: { organizationId: organization.id, name: "Akute–Alagbole (synthetic)" },
  });
  const project = await prisma.project.upsert({
    where: { organizationId_code: { organizationId: organization.id, code: "DEMO-01" } },
    update: {},
    create: { organizationId: organization.id, regionId: region.id, code: "DEMO-01", name: "Synthetic access network" },
  });
  const passwordHash = await bcrypt.hash(password, 12);
  await prisma.user.upsert({
    where: { organizationId_email: { organizationId: organization.id, email } },
    update: { passwordHash, displayName: "Demo Network Planner", role: "NETWORK_PLANNER" },
    create: { organizationId: organization.id, email, passwordHash, displayName: "Demo Network Planner", role: "NETWORK_PLANNER" },
  });
  const teamAccounts = [
    { email: "support@thinknet-demo.local", displayName: "Demo Customer Support", role: "CUSTOMER_SUPPORT" },
    { email: "noc@thinknet-demo.local", displayName: "Demo NOC Engineer", role: "NOC_ENGINEER" },
    { email: "engineer@thinknet-demo.local", displayName: "Demo Field Engineer", role: "ENGINEER" },
    { email: "admin@thinknet-demo.local", displayName: "Demo Organization Admin", role: "ORG_ADMIN" },
  ] as const;
  const demoUsers = new Map<string, { id: string }>();
  for (const account of teamAccounts) {
    const accountEmail = account.email === email ? account.email.replace("@", "+team@") : account.email;
    const user = await prisma.user.upsert({
      where: { organizationId_email: { organizationId: organization.id, email: accountEmail } },
      update: { passwordHash, displayName: account.displayName, role: account.role },
      create: { organizationId: organization.id, ...account, email: accountEmail, passwordHash },
      select: { id: true },
    });
    demoUsers.set(account.role, user);
  }

  const assets = [
    { code: "DEMO-POP-01", name: "Alagbole PoP", type: "POP", status: "COMMISSIONED" as const, geometry: { type: "Point", coordinates: [3.583, 6.676] } },
    { code: "DEMO-CLOS-01", name: "Akute Closure 01", type: "CLOSURE", status: "INSTALLED" as const, geometry: { type: "Point", coordinates: [3.594, 6.691] } },
    { code: "DEMO-FAT-01", name: "Ajuwon FAT 01", type: "TERMINAL", status: "COMMISSIONED" as const, geometry: { type: "Point", coordinates: [3.606, 6.704] } },
    { code: "DEMO-CAB-01", name: "Access cable 01 · 24F", type: "CABLE", status: "INSTALLED" as const, strandCount: 24, tubeCount: 4, geometry: { type: "LineString", coordinates: [[3.583, 6.676], [3.588, 6.684], [3.594, 6.691], [3.601, 6.698], [3.606, 6.704]] } },
  ];
  for (const asset of assets) {
    const { tubeCount, ...assetFields } = asset as typeof asset & { tubeCount?: number };
    await prisma.asset.upsert({
      where: { organizationId_code: { organizationId: organization.id, code: asset.code } },
      update: {},
      create: {
        ...assetFields,
        organizationId: organization.id,
        projectId: project.id,
        status: asset.status,
        ...(tubeCount ? { properties: { tubeCount } } : {}),
      },
    });
  }
  await prisma.customer.upsert({
    where: { organizationId_accountRef: { organizationId: organization.id, accountRef: "DEMO-CUST-01" } },
    update: {},
    create: {
      organizationId: organization.id,
      accountRef: "DEMO-CUST-01",
      name: "Demo Fiber Customer",
      address: "Synthetic demo account",
    },
  });
  const engineer = demoUsers.get("ENGINEER");
  const demoPop = await prisma.asset.findUniqueOrThrow({
    where: { organizationId_code: { organizationId: organization.id, code: "DEMO-POP-01" } },
    select: { id: true },
  });
  if (engineer) {
    await prisma.userIncidentRegionCoverage.upsert({
      where: { userId_regionId: { userId: engineer.id, regionId: region.id } },
      update: {},
      create: { userId: engineer.id, regionId: region.id },
    });
    await prisma.userIncidentPopCoverage.upsert({
      where: { userId_popAssetId: { userId: engineer.id, popAssetId: demoPop.id } },
      update: {},
      create: { userId: engineer.id, popAssetId: demoPop.id },
    });
  }
  const cable = await prisma.asset.findUniqueOrThrow({
    where: { organizationId_code: { organizationId: organization.id, code: "DEMO-CAB-01" } },
  });
  if (await prisma.fiberStrand.count({ where: { cableId: cable.id } }) === 0) {
    await prisma.fiberStrand.createMany({
      data: Array.from({ length: 24 }, (_, index) => ({
        organizationId: organization.id,
        cableId: cable.id,
        number: index + 1,
        tubeNumber: tubeNumberForStrand(index + 1, 24, 4),
      })),
    });
    const strands = await prisma.fiberStrand.findMany({ where: { cableId: cable.id }, select: { id: true } });
    await prisma.fiberEndpoint.createMany({
      data: strands.flatMap(({ id }) => [
        { organizationId: organization.id, strandId: id, end: "A" },
        { organizationId: organization.id, strandId: id, end: "B" },
      ]),
    });
  }
  const untubed = await prisma.fiberStrand.findMany({ where: { cableId: cable.id, tubeNumber: null }, select: { id: true, number: true } });
  for (const strand of untubed) {
    await prisma.fiberStrand.update({ where: { id: strand.id }, data: { tubeNumber: tubeNumberForStrand(strand.number, 24, 4) } });
  }
}

main().finally(() => prisma.$disconnect());
