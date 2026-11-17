import { describe, expect, it } from "vitest";
import { smtpConfig } from "@/lib/mailer";
import { deviceLink, inQuietHours, renderAlarmMessage, renderBatchMessage, type MessageAlarm } from "@/lib/nms/messages";
import { nmsWhatsAppConfig } from "@/lib/nms/notify";
import { telegramConfig } from "@/lib/nms/telegram";
import { parseCommand } from "@/lib/nms/telegram-bot";

const alarm = (over: Partial<MessageAlarm> = {}): MessageAlarm => ({
  id: "a1", severity: "CRITICAL", title: "core-1 is down", detail: "No reply to ping or SNMP", type: "DEVICE_DOWN",
  openedAt: new Date("2026-11-17T09:00:00Z"), clearedAt: null, occurrences: 1, deviceId: "d1", deviceName: "core-1", siteName: "Alagbole PoP", ...over,
});
const now = new Date("2026-11-17T09:30:00Z");
const render = (kind: "OPENED" | "ESCALATED" | "CLEARED", a = alarm()) => renderAlarmMessage({ kind, alarm: a, appUrl: "https://ops.example.net", timeZone: "Africa/Lagos", now });

describe("alert messages", () => {
  it("states severity in words with a marker, the device, the time and a link", () => {
    const m = render("OPENED");
    expect(m.subject).toBe("[Critical] core-1 is down");
    expect(m.text).toBe([
      "🔴 CRITICAL: core-1 is down",
      "Device: core-1 · Alagbole PoP",
      "No reply to ping or SNMP. Since 17 Nov, 10:00.",
      "Open in FiberOps: https://ops.example.net/?nmsDevice=d1",
    ].join("\n"));
    expect(m.telegramHtml).toContain("🔴 <b>Critical</b>: core-1 is down");
    expect(m.whatsapp).toEqual({ "1": "Critical", "2": "core-1 is down", "3": "core-1 · Alagbole PoP — No reply to ping or SNMP. Since 17 Nov, 10:00." });
  });

  it("says how long an escalated alarm has gone unacknowledged", () => {
    expect(render("ESCALATED").text).toContain("Not acknowledged after 30 min.");
    expect(render("ESCALATED").subject).toBe("[Escalated · Critical] core-1 is down");
  });

  it("turns a recovery into good news with the outage length", () => {
    const m = render("CLEARED", alarm({ clearedAt: new Date("2026-11-17T09:46:00Z") }));
    expect(m.subject).toBe("[Recovered] core-1 is up again");
    expect(m.text).toContain("Lasted 46 min (since 17 Nov, 10:00).");
    expect(render("CLEARED", alarm({ title: "ether2 on core-1 is down", type: "INTERFACE_DOWN" })).subject).toBe("[Recovered] ether2 on core-1 is up again");
    expect(render("CLEARED", alarm({ title: "High CPU on core-1", type: "HIGH_CPU" })).subject).toBe("[Recovered] High CPU on core-1 — back to normal");
  });

  it("marks flapping and escapes text for Telegram and e-mail", () => {
    const m = render("OPENED", alarm({ title: "port <ge0> & co is down", occurrences: 4 }));
    expect(m.text).toContain("Flapping: 4 times recently.");
    expect(m.telegramHtml).toContain("port &lt;ge0&gt; &amp; co is down");
    expect(m.html).toContain("port &lt;ge0&gt; &amp; co is down");
  });

  it("works without a public address (no link)", () => {
    const m = renderAlarmMessage({ kind: "OPENED", alarm: alarm(), appUrl: null, timeZone: "UTC", now });
    expect(m.text).not.toContain("Open in FiberOps");
    expect(deviceLink(null, "d1")).toBeNull();
  });

  it("combines many alerts for one person into one message", () => {
    const items = Array.from({ length: 18 }, (_, i) => ({ kind: (i % 6 === 0 ? "CLEARED" : "OPENED") as "OPENED" | "CLEARED", alarm: alarm({ title: `olt-${i} is down`, severity: i % 2 ? "MAJOR" : "CRITICAL" }) }));
    const m = renderBatchMessage(items, "https://ops.example.net");
    expect(m.subject).toBe("[FiberOps] 18 monitoring alerts (15 new, 3 recovered)");
    expect(m.text.split("\n")).toHaveLength(1 + 15 + 1 + 1);
    expect(m.text).toContain("… and 3 more");
  });
});

describe("quiet hours", () => {
  it("handles ranges that cross midnight and the person's time zone", () => {
    const at = (iso: string) => new Date(iso);
    // 22:00–07:00 in Lagos (UTC+1).
    expect(inQuietHours("22:00", "07:00", "Africa/Lagos", at("2026-11-17T22:30:00Z"))).toBe(true); // 23:30 local
    expect(inQuietHours("22:00", "07:00", "Africa/Lagos", at("2026-11-17T05:30:00Z"))).toBe(true); // 06:30 local
    expect(inQuietHours("22:00", "07:00", "Africa/Lagos", at("2026-11-17T06:00:00Z"))).toBe(false); // 07:00 local
    expect(inQuietHours("12:00", "14:00", "Africa/Lagos", at("2026-11-17T11:30:00Z"))).toBe(true); // 12:30 local
    expect(inQuietHours(null, null, "Africa/Lagos", now)).toBe(false);
    expect(inQuietHours("10:00", "10:00", "Africa/Lagos", now)).toBe(false);
    expect(inQuietHours("22:00", "07:00", "Not/AZone", now)).toBe(false);
  });
});

describe("bot commands and channel set-up", () => {
  it("parses commands, including /cmd@BotName in groups", () => {
    expect(parseCommand("/start ABCD2345")).toEqual({ command: "start", argument: "ABCD2345" });
    expect(parseCommand("/link@FiberOpsBot ABCD2345")).toEqual({ command: "link", argument: "ABCD2345" });
    expect(parseCommand("/alarms")).toEqual({ command: "alarms", argument: null });
    expect(parseCommand("hello")).toBeNull();
    expect(parseCommand(undefined)).toBeNull();
  });

  it("only accepts complete channel settings", () => {
    expect(telegramConfig({ TELEGRAM_BOT_TOKEN: "123456:ABCdefGHIjklMNOpqrSTUvwxYZ" })).toEqual({ token: "123456:ABCdefGHIjklMNOpqrSTUvwxYZ", apiBase: "https://api.telegram.org" });
    expect(telegramConfig({ TELEGRAM_BOT_TOKEN: "not-a-token" })).toBeNull();
    expect(smtpConfig({ SMTP_HOST: "smtp.example.net", SMTP_FROM: "noc@example.net" })).toMatchObject({ port: 587, secure: false });
    expect(smtpConfig({ SMTP_HOST: "smtp.example.net", SMTP_FROM: "noc@example.net", SMTP_PORT: "465" })).toMatchObject({ secure: true });
    expect(smtpConfig({ SMTP_HOST: "smtp.example.net" })).toBeNull();
    // WhatsApp alerts need their own approved template on top of the provider settings.
    const twilio = { TWILIO_ACCOUNT_SID: "AC123", TWILIO_AUTH_TOKEN: "secret", TWILIO_WHATSAPP_FROM: "+2348000000000" };
    expect(nmsWhatsAppConfig(twilio)).toBeNull();
    expect(nmsWhatsAppConfig({ ...twilio, NMS_WHATSAPP_CONTENT_SID: "HX123" })?.provider).toBe("twilio");
  });
});
