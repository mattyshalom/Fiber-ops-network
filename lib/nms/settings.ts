import { z } from "zod";
import { DEFAULT_THRESHOLDS, resolveThresholds, thresholdsSchema, type Thresholds } from "@/lib/nms/alarm-rules";
import { parseCidr } from "@/lib/nms/net";
import { prisma } from "@/lib/prisma";

/**
 * NMS settings live in Organization.settings.nms:
 *   { allowedNetworks: ["10.20.0.0/16", ...] }
 * The poller contacts only addresses inside these ranges. With no ranges set,
 * nothing is polled.
 */
export const nmsSettingsSchema = z.object({
  allowedNetworks: z
    .array(z.string().trim().min(1))
    .max(100, "List at most 100 networks.")
    .transform((list, context) => {
      const normalized: string[] = [];
      for (const entry of list) {
        const cidr = parseCidr(entry);
        if (!cidr) {
          context.addIssue({ code: "custom", message: `"${entry}" is not an IPv4 network such as 10.20.0.0/16.` });
          return z.NEVER;
        }
        if (cidr.prefix < 8) {
          context.addIssue({ code: "custom", message: `"${entry}" is wider than /8. List your management networks, not the whole address space.` });
          return z.NEVER;
        }
        if (!normalized.includes(cidr.text)) normalized.push(cidr.text);
      }
      return normalized;
    }),
  /** Alarm limits; anything not set uses DEFAULT_THRESHOLDS (lib/nms/alarm-rules.ts). */
  thresholds: thresholdsSchema.optional(),
}).strict();

export type NmsSettings = { allowedNetworks: string[]; thresholds?: Partial<Thresholds> };

export function readNmsSettings(settings: unknown): NmsSettings {
  const raw = (settings as { nms?: unknown } | null)?.nms;
  const parsed = nmsSettingsSchema.safeParse(raw ?? { allowedNetworks: [] });
  return parsed.success ? parsed.data : { allowedNetworks: [] };
}

export function thresholdsFor(settings: NmsSettings): Thresholds {
  return resolveThresholds(settings.thresholds ?? {});
}

export { DEFAULT_THRESHOLDS };

export async function loadNmsSettings(organizationId: string) {
  const organization = await prisma.organization.findUnique({ where: { id: organizationId }, select: { settings: true } });
  return readNmsSettings(organization?.settings);
}
