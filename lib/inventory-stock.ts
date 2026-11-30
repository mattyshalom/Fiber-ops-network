import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { localDay, localTime } from "@/lib/billing/cycle";
import { moduleWhere } from "@/lib/modules";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { escapeTelegram, sendTelegramMessage, telegramConfig } from "@/lib/nms/telegram";
import { prisma } from "@/lib/prisma";

/**
 * Stock levels, value and low-stock alerts (docs/p13-operations-platform-plan.md T11).
 * An item is low when what is available (on hand less reserved, all active locations) is at or
 * under its reorder level (a reorder level of 0 means "do not watch"). A daily Telegram message
 * lists low items to inventory managers who connected Telegram and to chosen groups.
 */

export type StockLine = { id: string; sku: string; name: string; category: string; unit: string; available: number; onHand: number; reorderLevel: number; unitCostKobo: number | null; valueKobo: number; supplier: string | null; low: boolean };

export async function stockLevels(organizationId: string, db: Prisma.TransactionClient | typeof prisma = prisma): Promise<StockLine[]> {
  const items = await db.inventoryItem.findMany({ where: { organizationId, isActive: true }, orderBy: { name: "asc" },
    select: { id: true, sku: true, name: true, category: true, unit: true, reorderLevel: true, unitCostKobo: true, supplier: { select: { name: true } },
      balances: { where: { location: { isActive: true } }, select: { quantity: true, reservedQuantity: true } } } });
  return items.map((i) => {
    const onHand = i.balances.reduce((s, b) => s + b.quantity.toNumber(), 0);
    const available = i.balances.reduce((s, b) => s + b.quantity.minus(b.reservedQuantity).toNumber(), 0);
    const reorderLevel = i.reorderLevel.toNumber();
    return { id: i.id, sku: i.sku, name: i.name, category: i.category, unit: i.unit, onHand, available, reorderLevel, unitCostKobo: i.unitCostKobo,
      valueKobo: i.unitCostKobo ? Math.round(onHand * i.unitCostKobo) : 0, supplier: i.supplier?.name ?? null, low: reorderLevel > 0 && available <= reorderLevel };
  });
}

export const alertSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 08:00.").default("08:00"),
  /** Inventory managers (administrators, planners, NOC, field supervisors) who connected Telegram. */
  toManagers: z.boolean().default(true),
  groupIds: z.array(z.string().uuid()).max(20).default([]),
});
export type AlertSettings = z.infer<typeof alertSettingsSchema>;
export function readAlertSettings(settings: unknown): AlertSettings {
  const parsed = alertSettingsSchema.safeParse((settings as { inventoryAlerts?: unknown } | null)?.inventoryAlerts ?? {});
  return parsed.success ? parsed.data : alertSettingsSchema.parse({});
}

const MANAGER_ROLES = ["ORG_ADMIN", "PLATFORM_ADMIN", "NETWORK_PLANNER", "NOC_ENGINEER", "FIELD_SUPERVISOR"];

export async function alertRecipients(organizationId: string, s: AlertSettings) {
  const [people, groups] = await Promise.all([
    s.toManagers ? prisma.nmsAlertPreference.findMany({ where: { organizationId, telegram: true, telegramChatId: { not: null }, user: { role: { in: MANAGER_ROLES }, isActive: true } }, select: { telegramChatId: true } }) : [],
    s.groupIds.length ? prisma.nmsTelegramChat.findMany({ where: { organizationId, id: { in: s.groupIds } }, select: { chatId: true } }) : [],
  ]);
  return [...new Set([...people.map((p) => p.telegramChatId!), ...groups.map((g) => g.chatId)])];
}

const qty = (n: number) => (Number.isInteger(n) ? n.toLocaleString("en-NG") : n.toLocaleString("en-NG", { maximumFractionDigits: 3 }));

/** The message: low items, worst first (furthest under their level). Null when nothing is low. */
export function lowStockMessage(orgName: string, lines: StockLine[]) {
  const low = lines.filter((l) => l.low).sort((a, b) => a.available / (a.reorderLevel || 1) - b.available / (b.reorderLevel || 1));
  if (!low.length) return null;
  const rows = low.slice(0, 30).map((l) => `• <b>${escapeTelegram(l.name)}</b> (${escapeTelegram(l.sku)}): ${qty(l.available)} ${escapeTelegram(l.unit)} left, reorder at ${qty(l.reorderLevel)}${l.supplier ? ` · ${escapeTelegram(l.supplier)}` : ""}`);
  return `📦 <b>${escapeTelegram(orgName)}: ${low.length} item${low.length === 1 ? "" : "s"} low on stock</b>\n${rows.join("\n")}${low.length > 30 ? `\n…and ${low.length - 30} more (Inventory)` : ""}`;
}

type Sender = (chatId: string, html: string) => Promise<unknown>;

/** Once a day per organization after its time, when something is low (notifier). */
export async function sendDueLowStockAlerts(now = new Date(), send?: Sender) {
  const config = telegramConfig();
  const sender = send ?? (config ? (chatId: string, html: string) => sendTelegramMessage(config, chatId, html) : null);
  if (!sender) return [];
  const tz = rollupTimeZone();
  const today = localDay(now, tz).date; const time = localTime(now, tz);
  const orgs = await prisma.organization.findMany({ where: moduleWhere("inventory"), select: { id: true, name: true, settings: true } });
  const results: Array<{ organizationId: string; low: number; sent: number }> = [];
  for (const org of orgs) {
    const s = readAlertSettings(org.settings);
    if (!s.enabled || time < s.at) continue;
    const key = `inventory.lowstock.${org.id}`;
    const claimed = await prisma.$executeRaw`INSERT INTO "NmsWorkerState" (key, value, "updatedAt") VALUES (${key}, ${today}, now())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now() WHERE "NmsWorkerState".value < EXCLUDED.value`;
    if (!claimed) continue;
    const lines = await stockLevels(org.id);
    const html = lowStockMessage(org.name, lines);
    if (!html) { results.push({ organizationId: org.id, low: 0, sent: 0 }); continue; }
    let sent = 0;
    for (const chatId of await alertRecipients(org.id, s)) {
      try { await sender(chatId, html); sent++; } catch (error) { console.error("[inventory] low-stock message failed:", error instanceof Error ? error.message : error); }
    }
    results.push({ organizationId: org.id, low: lines.filter((l) => l.low).length, sent });
  }
  return results;
}
