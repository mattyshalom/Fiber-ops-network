import { NmsDeviceKind } from "@prisma/client";
import { z } from "zod";
import { snmpCredentialsSchema } from "@/lib/nms/credentials";
import { parseIpv4 } from "@/lib/nms/net";

/** Device input rules, shared by the API and the CSV import (no request or database code here). */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const optionalText = (max: number) => z.string().trim().max(max).transform((value) => value || null).nullable().optional();

/** Fields shared by create and update. On update every field is optional. */
const deviceFields = {
  name: z.string().trim().min(1, "Enter a device name.").max(80),
  kind: z.nativeEnum(NmsDeviceKind),
  vendor: optionalText(60),
  model: optionalText(60),
  managementIp: z.string().trim().refine((value) => parseIpv4(value) !== null, "Enter an IPv4 management address such as 10.20.0.1."),
  pingEnabled: z.boolean(),
  /** null removes SNMP (ping only); omitted on update keeps the stored credentials. */
  snmp: snmpCredentialsSchema.nullable(),
  snmpPort: z.number().int().min(1).max(65535),
  pollIntervalSec: z.number().int().min(30, "Poll at most every 30 seconds.").max(3600),
  enabled: z.boolean(),
  siteAssetId: z.string().regex(UUID, "Choose a site from the list.").nullable(),
  parentId: z.string().regex(UUID, "Choose an upstream device from the list.").nullable(),
};

export const createDeviceSchema = z.object({
  ...deviceFields,
  vendor: deviceFields.vendor,
  model: deviceFields.model,
  pingEnabled: deviceFields.pingEnabled.default(true),
  snmp: deviceFields.snmp.default(null),
  snmpPort: deviceFields.snmpPort.default(161),
  pollIntervalSec: deviceFields.pollIntervalSec.default(60),
  enabled: deviceFields.enabled.default(true),
  siteAssetId: deviceFields.siteAssetId.default(null),
  parentId: deviceFields.parentId.default(null),
}).strict().refine((value) => value.pingEnabled || value.snmp !== null, "Turn on ping, SNMP or both, or the device cannot be monitored.");

export const updateDeviceSchema = z.object({
  name: deviceFields.name.optional(),
  kind: deviceFields.kind.optional(),
  vendor: deviceFields.vendor,
  model: deviceFields.model,
  managementIp: deviceFields.managementIp.optional(),
  pingEnabled: deviceFields.pingEnabled.optional(),
  snmp: deviceFields.snmp.optional(),
  snmpPort: deviceFields.snmpPort.optional(),
  pollIntervalSec: deviceFields.pollIntervalSec.optional(),
  enabled: deviceFields.enabled.optional(),
  siteAssetId: deviceFields.siteAssetId.optional(),
  parentId: deviceFields.parentId.optional(),
}).strict();
