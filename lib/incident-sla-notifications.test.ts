import { describe, expect, it, vi } from "vitest";
import {
  incidentAlertRecipients,
  notificationChannelsForRecipient,
  notificationRetryDelayMinutes,
  sendMetaWhatsApp,
  sendTwilioWhatsApp,
  slaAlertTemplateVariables,
  twilioWhatsAppConfig,
  whatsappProviderConfig,
  type NotificationRecipient,
} from "./incident-sla-notifications";

const users: NotificationRecipient[] = [
  { id: "support", role: "CUSTOMER_SUPPORT", email: "support@example.test", phoneNumber: "+2348011111111", whatsappOptIn: true },
  { id: "noc", role: "NOC_ENGINEER", email: "noc@example.test", phoneNumber: null, whatsappOptIn: false },
  { id: "engineer", role: "ENGINEER", email: "engineer@example.test", phoneNumber: "+2348033333333", whatsappOptIn: false },
  { id: "admin", role: "ORG_ADMIN", email: "admin@example.test", phoneNumber: "+2348044444444", whatsappOptIn: true },
];

describe("incident SLA notification routing", () => {
  it("routes to the owning team, assigned Engineer and administrators without duplicates", () => {
    const recipients = incidentAlertRecipients({
      currentTeam: "ENGINEERING",
      assignedToId: "engineer",
    }, users);
    expect(recipients.map(({ id }) => id).sort()).toEqual(["admin", "engineer"]);
  });

  it("includes WhatsApp only for users with a number and explicit opt-in", () => {
    expect(notificationChannelsForRecipient(users[0])).toEqual(["EMAIL", "WHATSAPP"]);
    expect(notificationChannelsForRecipient(users[1])).toEqual(["EMAIL"]);
    expect(notificationChannelsForRecipient(users[2])).toEqual(["EMAIL"]);
  });

  it("does not claim Twilio is ready when any required secret is missing", () => {
    expect(twilioWhatsAppConfig({ TWILIO_ACCOUNT_SID: "AC123", TWILIO_AUTH_TOKEN: "", TWILIO_WHATSAPP_FROM: "+12345678901" })).toBeNull();
    expect(twilioWhatsAppConfig({
      TWILIO_ACCOUNT_SID: "AC123",
      TWILIO_AUTH_TOKEN: "secret",
      TWILIO_WHATSAPP_FROM: "+12345678901",
      TWILIO_WHATSAPP_CONTENT_SID: "HX123",
    })).toMatchObject({ accountSid: "AC123", from: "+12345678901", contentSid: "HX123" });
  });

  it("sends the Twilio WhatsApp form request and surfaces provider failures without response bodies", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 201 }));
    await sendTwilioWhatsApp({ accountSid: "AC123", authToken: "token", from: "+12345678901", contentSid: "HX123" }, "+12345678902", { "1": "POP-01" }, fetcher);
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("/Accounts/AC123/Messages.json"), expect.objectContaining({
      method: "POST",
      body: expect.any(URLSearchParams),
    }));
    const requestBody = fetcher.mock.calls[0][1]?.body as URLSearchParams;
    expect(requestBody.get("ContentSid")).toBe("HX123");
    expect(requestBody.get("ContentVariables")).toBe(JSON.stringify({ "1": "POP-01" }));
    expect(requestBody.has("Body")).toBe(false);

    const failingFetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("sensitive provider body", { status: 401 }));
    await expect(sendTwilioWhatsApp({ accountSid: "AC123", authToken: "token", from: "+12345678901", contentSid: "HX123" }, "+12345678902", {}, failingFetcher))
      .rejects.toThrow("Twilio WhatsApp delivery failed with HTTP 401.");
  });

  it("selects Meta only when requested and fully configured, defaulting to Twilio", () => {
    const meta = { META_WHATSAPP_ACCESS_TOKEN: "tok", META_WHATSAPP_PHONE_NUMBER_ID: "123456", META_WHATSAPP_TEMPLATE_NAME: "sla_alert" };
    expect(whatsappProviderConfig({ WHATSAPP_PROVIDER: "meta", ...meta })).toMatchObject({ provider: "meta", meta: { templateLanguage: "en", apiVersion: "v21.0" } });
    expect(whatsappProviderConfig({ WHATSAPP_PROVIDER: "meta", META_WHATSAPP_ACCESS_TOKEN: "tok" })).toBeNull();
    expect(whatsappProviderConfig(meta)).toBeNull();
  });

  it("sends a Meta Cloud API template message with ordered body parameters and hides failure bodies", async () => {
    const config = { accessToken: "tok", phoneNumberId: "123456", templateName: "sla_alert", templateLanguage: "en", apiVersion: "v21.0" };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 200 }));
    await sendMetaWhatsApp(config, "+2348012345678", { "2": "Fiber cut", "1": "POP-01" }, fetcher);
    expect(fetcher).toHaveBeenCalledWith("https://graph.facebook.com/v21.0/123456/messages", expect.objectContaining({ method: "POST" }));
    const body = JSON.parse(fetcher.mock.calls[0][1]?.body as string);
    expect(body).toMatchObject({ messaging_product: "whatsapp", to: "2348012345678", type: "template" });
    expect(body.template.components[0].parameters).toEqual([{ type: "text", text: "POP-01" }, { type: "text", text: "Fiber cut" }]);
    const failing = vi.fn<typeof fetch>().mockResolvedValue(new Response("sensitive", { status: 401 }));
    await expect(sendMetaWhatsApp(config, "+2348012345678", {}, failing)).rejects.toThrow("Meta WhatsApp delivery failed with HTTP 401.");
  });

  it("provides named placeholders for an approved Twilio WhatsApp template", () => {
    expect(slaAlertTemplateVariables({
      assetCode: "POP-01",
      incidentTitle: "Fiber damage",
      severity: "HIGH",
      overdueMinutes: 75,
    })).toEqual({ "1": "POP-01", "2": "Fiber damage", "3": "HIGH", "4": "1h 15m" });
  });

  it("backs off temporary delivery failures and caps retries at one hour", () => {
    expect([1, 2, 3, 4, 5].map(notificationRetryDelayMinutes)).toEqual([1, 5, 15, 30, 60]);
  });
});
