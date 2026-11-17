import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { expirePortReservations } from "@/lib/reservations";

/**
 * One-shot sweep: lapse every OPEN port reservation past its expiry, with an
 * audit row per release. Used for single-instance deployments and cron; the
 * long-running sla-notification-worker performs the same sweep each cycle.
 */
async function main() {
  const organizations = await prisma.organization.findMany({ select: { id: true, name: true } });
  let expired = 0;
  for (const organization of organizations) {
    const count = await expirePortReservations(organization.id);
    if (count) console.info(`Expired ${count} port reservation(s) for ${organization.name}.`);
    expired += count;
  }
  console.info(`Reservation expiry sweep complete: ${expired} expired.`);
}

main()
  .catch((error) => {
    console.error("Reservation expiry sweep failed.", error instanceof Error ? error.message : "Unknown error.");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
