import { NmsAlarmSeverity, type Prisma } from "@prisma/client";
import { z } from "zod";
import { UUID } from "@/lib/nms/schemas";
import { prisma } from "@/lib/prisma";

/** Alert rule input and what the screens see of a rule. */
export const recipientSchema = z.object({
  level: z.union([z.literal(1), z.literal(2)]),
  userId: z.string().regex(UUID).optional(),
  telegramChatId: z.string().regex(UUID).optional(),
}).strict().refine((r) => !!r.userId !== !!r.telegramChatId, "Each recipient is either a person or a Telegram group.");

export const ruleSchema = z.object({
  name: z.string().trim().min(1, "Name the rule.").max(80),
  minSeverity: z.nativeEnum(NmsAlarmSeverity),
  escalateAfterMinutes: z.number().int().min(1).max(1440).nullable(),
  notifyRecovery: z.boolean().default(true),
  enabled: z.boolean().default(true),
  recipients: z.array(recipientSchema).max(100),
}).strict()
  .refine((r) => r.recipients.some((x) => x.level === 1), "Choose at least one person or group to tell first.")
  .refine((r) => r.escalateAfterMinutes === null || r.recipients.some((x) => x.level === 2), "Choose who to escalate to, or turn escalation off.");

export const ruleInclude = {
  recipients: {
    select: {
      id: true, level: true, userId: true, telegramChatId: true,
      user: { select: { id: true, displayName: true, role: true } },
      telegramChat: { select: { id: true, title: true } },
    },
  },
} satisfies Prisma.NmsAlertRuleInclude;

/** Every person and group must belong to the organization. Returns an error message or null. */
export async function checkRecipients(organizationId: string, recipients: Array<{ userId?: string; telegramChatId?: string }>) {
  const userIds = [...new Set(recipients.map((r) => r.userId).filter((x): x is string => !!x))];
  const chatIds = [...new Set(recipients.map((r) => r.telegramChatId).filter((x): x is string => !!x))];
  const [users, chats] = await Promise.all([
    userIds.length ? prisma.user.count({ where: { id: { in: userIds }, organizationId, isActive: true } }) : 0,
    chatIds.length ? prisma.nmsTelegramChat.count({ where: { id: { in: chatIds }, organizationId } }) : 0,
  ]);
  if (users !== userIds.length) return "A chosen person was not found or is inactive.";
  if (chats !== chatIds.length) return "A chosen Telegram group was not found.";
  return null;
}
