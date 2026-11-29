"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { BellRing, Check, ExternalLink, LoaderCircle, Mail, MessageCircle, Pencil, Plus, Send, Trash2, X } from "lucide-react";
import { SEVERITIES, SeverityPill, type Severity } from "@/app/nms-alarms";

/** Alert channels, personal alert settings and routing rules (P7 N3, docs/p7-nms.md §17). */

type Status = { email: { configured: boolean; from: string | null }; telegram: { configured: boolean; username: string | null }; whatsapp: { configured: boolean; provider: string | null }; links: { configured: boolean } };
type Mine = {
  email: boolean; telegram: boolean; whatsapp: boolean; quietStart: string | null; quietEnd: string | null; timeZone: string;
  telegramLinked: boolean; telegramUsername: string | null; address: { email: string | null; phoneNumber: string | null; whatsappOptIn: boolean };
};
type Person = { id: string; displayName: string; role: string; reach: { email: boolean; telegram: boolean; whatsapp: boolean }; quietHours: string | null };
type Chat = { id: string; title: string; createdAt: string };
type Recipient = { level: 1 | 2; userId?: string | null; telegramChatId?: string | null; user?: { displayName: string } | null; telegramChat?: { title: string } | null };
type Rule = { id: string; name: string; minSeverity: Severity; escalateAfterMinutes: number | null; notifyRecovery: boolean; enabled: boolean; recipients: Recipient[] };
type LinkCode = { code: string; deepLink: string | null; instruction: string; minutes: number };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error ?? "Request failed.");
  return data as T;
}

const TIME_ZONES = ["Africa/Lagos", "Africa/Accra", "Africa/Nairobi", "Africa/Johannesburg", "Europe/London", "UTC"];
const ROLE_LABEL: Record<string, string> = { ORG_ADMIN: "Admin", PLATFORM_ADMIN: "Admin", NOC_ENGINEER: "NOC", ENGINEER: "Engineer", NETWORK_PLANNER: "Planner", FIELD_SUPERVISOR: "Field supervisor", CUSTOMER_SUPPORT: "Support" };

export function AlertsPanel({ canManage, onClose }: { canManage: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<"mine" | "routing" | "channels" | "incidents">("mine");
  const [status, setStatus] = useState<Status | null>(null);
  useEffect(() => { api<Status>("/api/nms/alerts/status").then(setStatus).catch(() => {}); }, []);
  return <section className="panel ops-panel nms-form nms-alerts-panel" aria-label="Alerts">
    <div className="ops-panel-heading"><div><span className="eyebrow"><BellRing size={11} /> NOTIFICATIONS</span><h2>Alerts</h2></div>
      <div className="nms-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "mine"} className={`nms-chip ${tab === "mine" ? "active" : ""}`} onClick={() => setTab("mine")}>My alerts</button>
        {canManage && <button type="button" role="tab" aria-selected={tab === "routing"} className={`nms-chip ${tab === "routing" ? "active" : ""}`} onClick={() => setTab("routing")}>Who is told</button>}
        <button type="button" role="tab" aria-selected={tab === "incidents"} className={`nms-chip ${tab === "incidents" ? "active" : ""}`} onClick={() => setTab("incidents")}>Incidents</button>
        <button type="button" role="tab" aria-selected={tab === "channels"} className={`nms-chip ${tab === "channels" ? "active" : ""}`} onClick={() => setTab("channels")}>Channels</button>
        <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button>
      </div>
    </div>
    {tab === "mine" && <MyAlerts status={status} />}
    {tab === "routing" && canManage && <Routing status={status} />}
    {tab === "channels" && <Channels status={status} />}
    {tab === "incidents" && <AutoIncidents canManage={canManage} />}
  </section>;
}

type AutoSettings = {
  enabled: boolean; delayMinutes: number; types: string[]; incidentsModule: boolean;
  recent: Array<{ id: string; title: string; status: string; severity: string; createdAt: string; alarmsClearedAt: string | null; _count: { customers: number; alarms: number } }>;
};
const AUTO_TYPES: Array<[string, string]> = [
  ["DEVICE_DOWN", "A device stops answering"], ["PON_LOS", "Several ONTs on a PON port lose signal (fibre)"],
  ["PON_POWER", "Several ONTs on a PON port lose power"], ["INTERFACE_DOWN", "A port that feeds recorded fibre or customers goes down"],
];

/** Automatic incidents from alarms (docs/p13-operations-platform-plan.md T3). */
function AutoIncidents({ canManage }: { canManage: boolean }) {
  const [data, setData] = useState<AutoSettings | null>(null);
  const [draft, setDraft] = useState<{ enabled: boolean; delayMinutes: number; types: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const load = useCallback(async () => { const d = await api<AutoSettings>("/api/nms/alarm-incidents"); setData(d); setDraft({ enabled: d.enabled, delayMinutes: d.delayMinutes, types: d.types }); }, []);
  useEffect(() => { void load().catch((e) => setError(e instanceof Error ? e.message : "Unable to load.")); }, [load]);
  if (!data || !draft) return error ? <div className="form-error">{error}</div> : <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div>;
  const save = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError(""); setSaved(false);
    try { await api("/api/nms/alarm-incidents", { method: "PUT", body: JSON.stringify(draft) }); setSaved(true); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to save."); }
    finally { setBusy(false); }
  };
  const toggleType = (t: string) => setDraft({ ...draft, types: draft.types.includes(t) ? draft.types.filter((x) => x !== t) : [...draft.types, t] });
  return <form className="nms-auto-incidents" onSubmit={(e) => void save(e)}>
    <p className="nms-hint">When on, an alarm still open after the delay opens an incident for the NOC with the affected customers from your fibre records (or the ONTs that dropped) attached. Alarms of the same device join one incident. Suppressed alarms (maintenance, or an upstream device already down) never open one. <strong>Customer messages start off</strong> for these incidents; staff turn them on. When the alarms clear, the incident says so; staff confirm with customers and resolve it.</p>
    {!data.incidentsModule && <p className="form-error">Incidents are not part of your organization&apos;s plan.</p>}
    <label className="nms-check"><input type="checkbox" checked={draft.enabled} disabled={!canManage || busy || !data.incidentsModule} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} /> <strong>Open incidents automatically from alarms</strong></label>
    <label><span className="field-label">Only alarms still open after (minutes)</span><input className="text-input" type="number" min={1} max={240} value={draft.delayMinutes} disabled={!canManage || busy} onChange={(e) => setDraft({ ...draft, delayMinutes: Math.max(1, Math.min(240, Number(e.target.value) || 1)) })} /></label>
    <fieldset className="nms-fieldset"><legend className="field-label">For these alarms</legend>
      {AUTO_TYPES.map(([t, label]) => <label key={t} className="nms-check"><input type="checkbox" checked={draft.types.includes(t)} disabled={!canManage || busy} onChange={() => toggleType(t)} /> {label}</label>)}
    </fieldset>
    {canManage ? <button type="submit" className="primary-button" disabled={busy || !draft.types.length}>{busy ? "Saving…" : "Save"}</button> : <p className="nms-hint">Only administrators can change this.</p>}
    {saved && <span className="nms-fibre-ok" role="status"><Check size={12} aria-hidden /> Saved.</span>}
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="nms-auto-recent"><span className="field-label">Last incidents opened this way</span>
      {!data.recent.length ? <span className="nms-hint">None yet.</span> : <ul>{data.recent.map((i) => <li key={i.id}>
        <strong>{i.title}</strong>
        <span className="nms-hint">{new Date(i.createdAt).toLocaleString()} · {i.status.replaceAll("_", " ").toLowerCase()} · {i._count.customers} customer{i._count.customers === 1 ? "" : "s"} · {i._count.alarms} alarm{i._count.alarms === 1 ? "" : "s"}{i.alarmsClearedAt ? " · alarms cleared" : ""}</span>
      </li>)}</ul>}
    </div>
  </form>;
}

function ChannelBadge({ on, label }: { on: boolean; label: string }) {
  return <span className={`nms-channel ${on ? "on" : "off"}`}>{on ? <Check size={11} aria-hidden /> : <X size={11} aria-hidden />}{label}</span>;
}

function Channels({ status }: { status: Status | null }) {
  if (!status) return <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div>;
  return <div className="nms-channel-list">
    <div><Mail size={16} /><div><strong>E-mail</strong><span>{status.email.configured ? `Sent from ${status.email.from}` : "Not set up. Add SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD and SMTP_FROM to the server settings."}</span></div><ChannelBadge on={status.email.configured} label={status.email.configured ? "Ready" : "Not set up"} /></div>
    <div><Send size={16} /><div><strong>Telegram</strong><span>{status.telegram.configured ? `Bot ${status.telegram.username ? `@${status.telegram.username}` : "connected"}. People connect it under My alerts; groups under Who is told.` : "Not set up. Create a bot with @BotFather and put its token in TELEGRAM_BOT_TOKEN."}</span></div><ChannelBadge on={status.telegram.configured} label={status.telegram.configured ? "Ready" : "Not set up"} /></div>
    <div><MessageCircle size={16} /><div><strong>WhatsApp</strong><span>{status.whatsapp.configured ? `Through ${status.whatsapp.provider}.` : "Waiting for a provider (Twilio or Meta) and an approved alert template (NMS_WHATSAPP_CONTENT_SID or NMS_WHATSAPP_TEMPLATE_NAME)."}</span></div><ChannelBadge on={status.whatsapp.configured} label={status.whatsapp.configured ? "Ready" : "Not set up"} /></div>
    {!status.links.configured && <p className="nms-hint">Set APP_URL (the address people open FiberOps at) so alerts include a link to the device.</p>}
  </div>;
}

function MyAlerts({ status }: { status: Status | null }) {
  const [mine, setMine] = useState<Mine | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [link, setLink] = useState<LinkCode | null>(null);
  const load = useCallback(() => api<Mine>("/api/nms/alerts/me").then(setMine).catch((e) => setError(e instanceof Error ? e.message : "Unable to load.")), []);
  useEffect(() => { void load(); }, [load]);
  // While a code is waiting, notice when the bot has linked this person.
  useEffect(() => {
    if (!link) return;
    const timer = setInterval(async () => { const next = await api<Mine>("/api/nms/alerts/me").catch(() => null); if (next?.telegramLinked) { setMine(next); setLink(null); setNotice("Telegram connected."); } }, 4000);
    return () => clearInterval(timer);
  }, [link]);

  const save = async (patch: Partial<Mine>) => {
    setBusy("save"); setError(""); setNotice("");
    try { setMine(await api<Mine>("/api/nms/alerts/me", { method: "PUT", body: JSON.stringify(patch) })); } catch (e) { setError(e instanceof Error ? e.message : "Unable to save."); } finally { setBusy(""); }
  };
  const test = async (channel: string) => {
    setBusy(channel); setError(""); setNotice("");
    try { await api("/api/nms/alerts/test", { method: "POST", body: JSON.stringify({ channel }) }); setNotice(`Test sent by ${channel.toLowerCase()}.`); } catch (e) { setError(e instanceof Error ? e.message : "Not sent."); } finally { setBusy(""); }
  };
  const connect = async () => {
    setBusy("link"); setError("");
    try { setLink(await api<LinkCode>("/api/nms/alerts/link-code", { method: "POST", body: JSON.stringify({ purpose: "USER" }) })); } catch (e) { setError(e instanceof Error ? e.message : "Unable to make a code."); } finally { setBusy(""); }
  };
  const disconnect = async () => { setBusy("unlink"); try { setMine(await api<Mine>("/api/nms/alerts/me", { method: "DELETE" })); } finally { setBusy(""); } };

  if (!mine) return error ? <div className="form-error" role="alert">{error}</div> : <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div>;
  const quietOn = !!(mine.quietStart && mine.quietEnd);
  return <div className="nms-mine">
    <p className="nms-hint">You get the alarms that the routing rules send to you, on the channels you turn on here.</p>
    <div className="nms-mine-row">
      <label className="nms-check"><input type="checkbox" checked={mine.email} disabled={!!busy} onChange={(e) => void save({ email: e.target.checked })} /> <Mail size={14} /> E-mail</label>
      <span className="nms-sub">{mine.address.email ?? "No e-mail address on your account"}</span>
      {status?.email.configured && mine.email && <button type="button" className="text-action" disabled={!!busy} onClick={() => void test("EMAIL")}>Send test</button>}
    </div>
    <div className="nms-mine-row">
      <label className="nms-check"><input type="checkbox" checked={mine.telegram} disabled={!!busy} onChange={(e) => void save({ telegram: e.target.checked })} /> <Send size={14} /> Telegram</label>
      {mine.telegramLinked
        ? <><span className="nms-sub">Connected{mine.telegramUsername ? ` as @${mine.telegramUsername}` : ""}</span>
          {status?.telegram.configured && mine.telegram && <button type="button" className="text-action" disabled={!!busy} onClick={() => void test("TELEGRAM")}>Send test</button>}
          <button type="button" className="text-action danger-action" disabled={!!busy} onClick={() => void disconnect()}>Disconnect</button></>
        : status?.telegram.configured
          ? <button type="button" className="soft-button" disabled={!!busy} onClick={() => void connect()}>{busy === "link" ? <LoaderCircle size={13} className="spin" /> : <Send size={13} />} Connect Telegram</button>
          : <span className="nms-sub">Not set up on this server</span>}
    </div>
    {link && <div className="nms-link-code">
      <p>{link.deepLink ? <>Open <a className="text-action" href={link.deepLink} target="_blank" rel="noreferrer">the FiberOps bot <ExternalLink size={11} /></a> and press <b>Start</b>, or send</> : "Send"} <code>/start {link.code}</code> to the bot. The code works once, for {link.minutes} minutes.</p>
      <span className="nms-sub"><LoaderCircle size={11} className="spin" /> Waiting for Telegram…</span>
    </div>}
    <div className="nms-mine-row">
      <label className="nms-check"><input type="checkbox" checked={mine.whatsapp} disabled={!!busy || !mine.address.phoneNumber || !mine.address.whatsappOptIn} onChange={(e) => void save({ whatsapp: e.target.checked })} /> <MessageCircle size={14} /> WhatsApp</label>
      <span className="nms-sub">{!mine.address.phoneNumber ? "Add your phone number in your profile first." : !mine.address.whatsappOptIn ? "Allow WhatsApp messages in your profile first." : status?.whatsapp.configured ? mine.address.phoneNumber : `${mine.address.phoneNumber} · waiting for the server's WhatsApp provider`}</span>
      {status?.whatsapp.configured && mine.whatsapp && <button type="button" className="text-action" disabled={!!busy} onClick={() => void test("WHATSAPP")}>Send test</button>}
    </div>
    <fieldset className="nms-fieldset">
      <legend className="field-label">Quiet hours</legend>
      <label className="nms-check"><input type="checkbox" checked={quietOn} disabled={!!busy} onChange={(e) => void save(e.target.checked ? { quietStart: "22:00", quietEnd: "06:00" } : { quietStart: null, quietEnd: null })} /> Hold non-critical alerts during these hours (critical alarms always come through)</label>
      {quietOn && <QuietHours mine={mine} busy={!!busy} onSave={save} />}
    </fieldset>
    {notice && <div className="nms-notice" role="status">{notice}</div>}
    {error && <div className="form-error" role="alert">{error}</div>}
  </div>;
}

function QuietHours({ mine, busy, onSave }: { mine: Mine; busy: boolean; onSave: (p: Partial<Mine>) => Promise<void> }) {
  const [start, setStart] = useState(mine.quietStart ?? "22:00");
  const [end, setEnd] = useState(mine.quietEnd ?? "06:00");
  const [tz, setTz] = useState(mine.timeZone);
  const dirty = start !== mine.quietStart || end !== mine.quietEnd || tz !== mine.timeZone;
  return <div className="nms-form-grid nms-quiet">
    <label><span className="field-label">From</span><input className="text-input" type="time" value={start} onChange={(e) => setStart(e.target.value)} /></label>
    <label><span className="field-label">Until</span><input className="text-input" type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
    <label><span className="field-label">Time zone</span><select className="select-input" value={tz} onChange={(e) => setTz(e.target.value)}>{[...new Set([tz, ...TIME_ZONES])].map((z) => <option key={z} value={z}>{z}</option>)}</select></label>
    {dirty && <button type="button" className="primary-button" disabled={busy} onClick={() => void onSave({ quietStart: start, quietEnd: end, timeZone: tz })}>Save quiet hours</button>}
  </div>;
}

function Routing({ status }: { status: Status | null }) {
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [chats, setChats] = useState<Chat[]>([]);
  const [editing, setEditing] = useState<Rule | "new" | null>(null);
  const [groupCode, setGroupCode] = useState<LinkCode | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const [r, p, c] = await Promise.all([api<Rule[]>("/api/nms/alerts/rules"), api<Person[]>("/api/nms/alerts/people"), api<Chat[]>("/api/nms/alerts/telegram-chats")]);
    setRules(r); setPeople(p); setChats(c);
  }, []);
  useEffect(() => { load().catch((e) => setError(e instanceof Error ? e.message : "Unable to load.")); }, [load]);
  useEffect(() => {
    if (!groupCode) return;
    const timer = setInterval(() => { void api<Chat[]>("/api/nms/alerts/telegram-chats").then((c) => { if (c.length > chats.length) { setChats(c); setGroupCode(null); } }).catch(() => {}); }, 4000);
    return () => clearInterval(timer);
  }, [groupCode, chats.length]);

  const remove = async (rule: Rule) => {
    if (!window.confirm(`Delete the rule "${rule.name}"? Nobody will be told about these alarms through it any more.`)) return;
    try { await api(`/api/nms/alerts/rules/${rule.id}`, { method: "DELETE" }); await load(); } catch (e) { setError(e instanceof Error ? e.message : "Unable to delete."); }
  };
  const unlinkChat = async (chat: Chat) => {
    if (!window.confirm(`Unlink "${chat.title}"? It is removed from every rule.`)) return;
    try { await api(`/api/nms/alerts/telegram-chats/${chat.id}`, { method: "DELETE" }); await load(); } catch (e) { setError(e instanceof Error ? e.message : "Unable to unlink."); }
  };
  const linkGroup = async () => {
    try { setGroupCode(await api<LinkCode>("/api/nms/alerts/link-code", { method: "POST", body: JSON.stringify({ purpose: "GROUP" }) })); } catch (e) { setError(e instanceof Error ? e.message : "Unable to make a code."); }
  };

  if (!rules) return error ? <div className="form-error" role="alert">{error}</div> : <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div>;
  const who = (rule: Rule, level: 1 | 2) => rule.recipients.filter((r) => r.level === level).map((r) => r.user?.displayName ?? (r.telegramChat ? `Telegram: ${r.telegramChat.title}` : "?")).join(", ") || "nobody";
  return <div className="nms-routing">
    {error && <div className="form-error" role="alert">{error}</div>}
    {editing ? <RuleForm rule={editing === "new" ? null : editing} people={people} chats={chats} onCancel={() => setEditing(null)} onSaved={async () => { setEditing(null); await load(); }} />
      : <>
        {!rules.length && <div className="ops-empty">No rules yet, so nobody is told about alarms outside the app. Add one, for example: major and critical alarms to the NOC, escalating to the NOC lead after 15 minutes.</div>}
        <ul className="nms-rule-list">{rules.map((rule) => <li key={rule.id} className={rule.enabled ? "" : "off"}>
          <div>
            <strong>{rule.name}{!rule.enabled && <small> (off)</small>}</strong>
            <span><SeverityPill severity={rule.minSeverity} />{rule.minSeverity !== "CRITICAL" && " and worse"} → {who(rule, 1)}</span>
            {rule.escalateAfterMinutes !== null && <span>Not acknowledged after {rule.escalateAfterMinutes} min → {who(rule, 2)}</span>}
            <span className="nms-sub">{rule.notifyRecovery ? "Recovery is announced too." : "Recovery is not announced."}</span>
          </div>
          <div className="nms-alarm-actions">
            <button type="button" className="soft-button" onClick={() => setEditing(rule)}><Pencil size={13} /> Edit</button>
            <button type="button" className="soft-button danger-action" onClick={() => void remove(rule)}><Trash2 size={13} /> Delete</button>
          </div>
        </li>)}</ul>
        <button type="button" className="primary-button" onClick={() => setEditing("new")}><Plus size={14} /> Add rule</button>
      </>}
    <fieldset className="nms-fieldset">
      <legend className="field-label">Telegram groups</legend>
      {chats.length ? <ul className="nms-chat-list">{chats.map((c) => <li key={c.id}><Send size={13} /> {c.title}<button type="button" className="text-action danger-action" onClick={() => void unlinkChat(c)}>Unlink</button></li>)}</ul> : <p className="nms-hint">No groups linked yet.</p>}
      {status?.telegram.configured
        ? groupCode
          ? <div className="nms-link-code"><p>{groupCode.instruction}. The code works once, for {groupCode.minutes} minutes: <code>/link {groupCode.code}</code></p><span className="nms-sub"><LoaderCircle size={11} className="spin" /> Waiting for the group…</span></div>
          : <button type="button" className="soft-button" onClick={() => void linkGroup()}><Plus size={13} /> Link a Telegram group</button>
        : <p className="nms-hint">Telegram is not set up on this server.</p>}
    </fieldset>
  </div>;
}

function RuleForm({ rule, people, chats, onCancel, onSaved }: { rule: Rule | null; people: Person[]; chats: Chat[]; onCancel: () => void; onSaved: () => Promise<void> }) {
  const key = (r: { userId?: string | null; telegramChatId?: string | null }) => (r.userId ? `u:${r.userId}` : `c:${r.telegramChatId}`);
  const [name, setName] = useState(rule?.name ?? "NOC on duty");
  const [minSeverity, setMinSeverity] = useState<Severity>(rule?.minSeverity ?? "MAJOR");
  const [escalate, setEscalate] = useState(rule ? rule.escalateAfterMinutes !== null : true);
  const [minutes, setMinutes] = useState(rule?.escalateAfterMinutes ?? 15);
  const [recovery, setRecovery] = useState(rule?.notifyRecovery ?? true);
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [level1, setLevel1] = useState<Set<string>>(new Set(rule?.recipients.filter((r) => r.level === 1).map(key)));
  const [level2, setLevel2] = useState<Set<string>>(new Set(rule?.recipients.filter((r) => r.level === 2).map(key)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError("");
    const toRecipients = (set: Set<string>, level: 1 | 2) => [...set].map((k) => (k.startsWith("u:") ? { level, userId: k.slice(2) } : { level, telegramChatId: k.slice(2) }));
    const body = { name, minSeverity, escalateAfterMinutes: escalate ? minutes : null, notifyRecovery: recovery, enabled, recipients: [...toRecipients(level1, 1), ...(escalate ? toRecipients(level2, 2) : [])] };
    try {
      await api(rule ? `/api/nms/alerts/rules/${rule.id}` : "/api/nms/alerts/rules", { method: rule ? "PUT" : "POST", body: JSON.stringify(body) });
      await onSaved();
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to save."); } finally { setBusy(false); }
  }

  const picker = (set: Set<string>, setSet: (s: Set<string>) => void, label: string) => <fieldset className="nms-fieldset nms-picker">
    <legend className="field-label">{label}</legend>
    {people.map((p) => {
      const k = `u:${p.id}`;
      const ways = [p.reach.email && "e-mail", p.reach.telegram && "Telegram", p.reach.whatsapp && "WhatsApp"].filter(Boolean).join(", ");
      return <label key={k} className="nms-check"><input type="checkbox" checked={set.has(k)} onChange={(e) => { const next = new Set(set); if (e.target.checked) next.add(k); else next.delete(k); setSet(next); }} />
        {p.displayName} <small className="nms-sub">{ROLE_LABEL[p.role] ?? p.role} · {ways || "no channel yet"}{p.quietHours ? ` · quiet ${p.quietHours}` : ""}</small></label>;
    })}
    {chats.map((c) => {
      const k = `c:${c.id}`;
      return <label key={k} className="nms-check"><input type="checkbox" checked={set.has(k)} onChange={(e) => { const next = new Set(set); if (e.target.checked) next.add(k); else next.delete(k); setSet(next); }} /> <Send size={12} /> {c.title} <small className="nms-sub">Telegram group</small></label>;
    })}
  </fieldset>;

  return <form onSubmit={submit} className="nms-rule-form">
    <div className="nms-form-grid">
      <label><span className="field-label">Rule name</span><input className="text-input" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label><span className="field-label">Alarms at least as severe as</span><select className="select-input" value={minSeverity} onChange={(e) => setMinSeverity(e.target.value as Severity)}>{SEVERITIES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></label>
    </div>
    {picker(level1, setLevel1, "Tell at once")}
    <label className="nms-check"><input type="checkbox" checked={escalate} onChange={(e) => setEscalate(e.target.checked)} /> Escalate if nobody acknowledges</label>
    {escalate && <>
      <label className="nms-inline-number">after <input className="text-input" type="number" min={1} max={1440} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} /> minutes, tell:</label>
      {picker(level2, setLevel2, "Escalate to")}
    </>}
    <label className="nms-check"><input type="checkbox" checked={recovery} onChange={(e) => setRecovery(e.target.checked)} /> Also tell them when it recovers</label>
    <label className="nms-check"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Rule is on</label>
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="nms-form-actions">
      <button type="submit" className="primary-button" disabled={busy}>{busy && <LoaderCircle size={14} className="spin" />} {rule ? "Save rule" : "Add rule"}</button>
      <button type="button" className="soft-button" onClick={onCancel} disabled={busy}>Cancel</button>
    </div>
  </form>;
}
