import { NextResponse } from "next/server";
import { z } from "zod";
import { isAdminRole, requireSession } from "@/lib/api";
import { hasModule } from "@/lib/modules";
import { WEBHOOK_EVENTS } from "@/lib/webhooks/events";

/** Shared checks for the webhook admin API: signed in, admin, feature on. */
export async function requireWebhookAdmin() {
  const { session, response } = await requireSession();
  if (response || !session) return { response };
  if (!(await hasModule(session.organizationId, "integrations"))) return { response: NextResponse.json({ error: "Webhooks are not enabled." }, { status: 404 }) };
  if (!isAdminRole(session.role)) return { response: NextResponse.json({ error: "Only administrators can manage webhooks." }, { status: 403 }) };
  return { session };
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const eventsSchema = z
  .array(z.enum(WEBHOOK_EVENTS))
  .min(1, "Choose at least one event.")
  .max(WEBHOOK_EVENTS.length)
  .transform((list) => Array.from(new Set(list)));

/** Never includes the secret — only its last four characters. */
export const subscriptionSelect = {
  id: true, url: true, description: true, events: true, secretHint: true, active: true, createdAt: true, updatedAt: true,
} as const;
