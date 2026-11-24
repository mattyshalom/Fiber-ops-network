import type { IncidentTeam } from "@prisma/client";

export const incidentSlaRepeatIntervalMinutes = 60;
export const incidentSlaWorkerPollIntervalMs = 60_000;
export const incidentSlaWorkerLeaseMs = 10 * 60_000;

export function notificationRetryDelayMinutes(attempt: number) {
  if (attempt <= 1) return 1;
  if (attempt === 2) return 5;
  if (attempt === 3) return 15;
  if (attempt === 4) return 30;
  return 60;
}

export type NotificationRecipient = {
  id: string;
  role: string;
  email: string;
  phoneNumber: string | null;
  whatsappOptIn: boolean;
};

export type NotificationIncident = {
  currentTeam: IncidentTeam;
  assignedToId: string | null;
};

export type TwilioWhatsAppConfig = {
  accountSid: string;
  authToken: string;
  from: string;
  contentSid: string;
};

export type MetaWhatsAppConfig = {
  accessToken: string;
  phoneNumberId: string;
  templateName: string;
  templateLanguage: string;
  apiVersion: string;
};

export type WhatsAppProviderConfig =
  | { provider: "twilio"; twilio: TwilioWhatsAppConfig }
  | { provider: "meta"; meta: MetaWhatsAppConfig };

const teamRole: Record<IncidentTeam, string> = {
  CUSTOMER_SUPPORT: "CUSTOMER_SUPPORT",
  NOC: "NOC_ENGINEER",
  ENGINEERING: "ENGINEER",
};
const administratorRoles = new Set(["PLATFORM_ADMIN", "ORG_ADMIN"]);

export function incidentAlertRecipients(incident: NotificationIncident, users: NotificationRecipient[]) {
  const recipients = new Map<string, NotificationRecipient>();
  for (const user of users) {
    if (user.role === teamRole[incident.currentTeam] || administratorRoles.has(user.role)) {
      recipients.set(user.id, user);
    }
  }
  if (incident.assignedToId) {
    const assignedEngineer = users.find(({ id }) => id === incident.assignedToId);
    if (assignedEngineer?.role === "ENGINEER") recipients.set(assignedEngineer.id, assignedEngineer);
  }
  return [...recipients.values()];
}

export function notificationChannelsForRecipient(user: NotificationRecipient) {
  return [
    ...(user.email ? ["EMAIL" as const] : []),
    ...(user.phoneNumber && user.whatsappOptIn ? ["WHATSAPP" as const] : []),
  ];
}

export function twilioWhatsAppConfig(environment: Record<string, string | undefined> = process.env): TwilioWhatsAppConfig | null {
  const accountSid = environment.TWILIO_ACCOUNT_SID?.trim();
  const authToken = environment.TWILIO_AUTH_TOKEN?.trim();
  const from = environment.TWILIO_WHATSAPP_FROM?.trim().replace(/^whatsapp:/, "");
  const contentSid = environment.TWILIO_WHATSAPP_CONTENT_SID?.trim();
  if (!accountSid || !authToken || !from || !/^\+[1-9]\d{7,14}$/.test(from) || !contentSid) return null;
  return { accountSid, authToken, from, contentSid };
}

function whatsappAddress(value: string) {
  return value.startsWith("whatsapp:") ? value : `whatsapp:${value}`;
}

export async function sendTwilioWhatsApp(
  config: TwilioWhatsAppConfig,
  recipient: string,
  templateVariables: Record<string, string>,
  fetcher: typeof fetch = fetch,
) {
  const body = new URLSearchParams({
    From: whatsappAddress(config.from),
    To: whatsappAddress(recipient),
    ContentSid: config.contentSid,
    ContentVariables: JSON.stringify(templateVariables),
  });
  const response = await fetcher(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    // Twilio says why (e.g. 63007 sender not WhatsApp-enabled, 21608 unverified number); never echo credentials.
    const detail = await response.json().catch(() => null) as { code?: number; message?: string } | null;
    throw new Error(`Twilio WhatsApp delivery failed with HTTP ${response.status}.${detail?.message ? ` Twilio: ${detail.message}${detail.code ? ` (${detail.code})` : ""}` : ""}`);
  }
}

export function metaWhatsAppConfig(environment: Record<string, string | undefined> = process.env): MetaWhatsAppConfig | null {
  const accessToken = environment.META_WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneNumberId = environment.META_WHATSAPP_PHONE_NUMBER_ID?.trim();
  const templateName = environment.META_WHATSAPP_TEMPLATE_NAME?.trim();
  const templateLanguage = environment.META_WHATSAPP_TEMPLATE_LANGUAGE?.trim() || "en";
  const apiVersion = environment.META_WHATSAPP_API_VERSION?.trim() || "v21.0";
  if (!accessToken || !phoneNumberId || !/^\d+$/.test(phoneNumberId) || !templateName
    || !/^v\d+\.\d+$/.test(apiVersion) || !/^[a-z]{2}(_[A-Z]{2})?$/.test(templateLanguage)) return null;
  return { accessToken, phoneNumberId, templateName, templateLanguage, apiVersion };
}

// WHATSAPP_PROVIDER selects the sender; Twilio remains the default.
export function whatsappProviderConfig(environment: Record<string, string | undefined> = process.env): WhatsAppProviderConfig | null {
  if (environment.WHATSAPP_PROVIDER?.trim().toLowerCase() === "meta") {
    const meta = metaWhatsAppConfig(environment);
    return meta ? { provider: "meta", meta } : null;
  }
  const twilio = twilioWhatsAppConfig(environment);
  return twilio ? { provider: "twilio", twilio } : null;
}

export async function sendMetaWhatsApp(
  config: MetaWhatsAppConfig,
  recipient: string,
  templateVariables: Record<string, string>,
  fetcher: typeof fetch = fetch,
) {
  const parameters = Object.keys(templateVariables)
    .sort((a, b) => Number(a) - Number(b))
    .map((key) => ({ type: "text", text: templateVariables[key] }));
  const response = await fetcher(`https://graph.facebook.com/${config.apiVersion}/${encodeURIComponent(config.phoneNumberId)}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: recipient.replace(/^\+/, ""),
      type: "template",
      template: {
        name: config.templateName,
        language: { code: config.templateLanguage },
        components: parameters.length ? [{ type: "body", parameters }] : [],
      },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Meta WhatsApp delivery failed with HTTP ${response.status}.`);
}

export async function sendWhatsApp(
  config: WhatsAppProviderConfig,
  recipient: string,
  templateVariables: Record<string, string>,
  fetcher: typeof fetch = fetch,
) {
  return config.provider === "meta"
    ? sendMetaWhatsApp(config.meta, recipient, templateVariables, fetcher)
    : sendTwilioWhatsApp(config.twilio, recipient, templateVariables, fetcher);
}

export function slaAlertTemplateVariables(input: {
  assetCode: string;
  incidentTitle: string;
  severity: string;
  overdueMinutes: number;
}) {
  const overdueHours = Math.floor(input.overdueMinutes / 60);
  const overdueRemainder = input.overdueMinutes % 60;
  const overdueDuration = overdueHours
    ? `${overdueHours}h${overdueRemainder ? ` ${overdueRemainder}m` : ""}`
    : `${overdueRemainder}m`;
  return {
    "1": input.assetCode,
    "2": input.incidentTitle,
    "3": input.severity,
    "4": overdueDuration,
  };
}
