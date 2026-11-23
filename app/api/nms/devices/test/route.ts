import { NextResponse } from "next/server";
import { z } from "zod";
import { decryptCredentials, snmpCredentialsSchema } from "@/lib/nms/credentials";
import { requireNms, UUID } from "@/lib/nms/api";
import { diagnose } from "@/lib/nms/diagnose";
import { parseIpv4 } from "@/lib/nms/net";
import { ping } from "@/lib/nms/ping";
import { loadNmsSettings } from "@/lib/nms/settings";
import { readDevice } from "@/lib/nms/snmp";
import { prisma } from "@/lib/prisma";
import { RATE_LIMITS, rateLimited } from "@/lib/rate-limit";

const schema = z.object({
  managementIp: z.string().trim().refine((v) => parseIpv4(v) !== null, "Enter an IPv4 address such as 10.20.0.1."),
  snmpPort: z.number().int().min(1).max(65535).default(161),
  pingEnabled: z.boolean().default(true),
  /** New credentials; omit to use the stored ones of `deviceId` (editing a device without retyping them). */
  snmp: snmpCredentialsSchema.nullable().optional(),
  deviceId: z.string().regex(UUID).optional(),
}).strict();

/**
 * POST /api/nms/devices/test — "Test connection" (administrators): ping and one
 * SNMP read of an address, nothing saved. Returns what was found and advice.
 * The test runs from the app server; the poller must reach the same network.
 */
export async function POST(request: Request) {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid test." }, { status: 400 });
  const limited = rateLimited(RATE_LIMITS.nmsDeviceTest, session.id, "Too many connection tests. Wait a minute.");
  if (limited) return limited;

  const input = parsed.data;
  let credentials = input.snmp ?? null;
  if (input.snmp === undefined && input.deviceId) {
    const device = await prisma.nmsDevice.findFirst({ where: { id: input.deviceId, organizationId: session.organizationId }, select: { snmpCredentials: true } });
    if (!device) return NextResponse.json({ error: "Device not found." }, { status: 404 });
    credentials = device.snmpCredentials ? decryptCredentials(device.snmpCredentials) : null;
  }
  if (!credentials && !input.pingEnabled) return NextResponse.json({ error: "Turn on ping, SNMP or both to test." }, { status: 400 });

  const { allowedNetworks } = await loadNmsSettings(session.organizationId);
  const result = await diagnose({ address: input.managementIp, port: input.snmpPort, pingEnabled: input.pingEnabled, credentials, allowedNetworks }, { ping: (a) => ping(a), readDevice });
  return NextResponse.json(result);
}
