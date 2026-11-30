"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent, type KeyboardEvent } from "react";
import {
  ArrowLeft, AtSign, Bell, BellOff, CornerUpLeft, Download, FileText, Hash, LoaderCircle, LogOut, MessageSquarePlus, Paperclip, Pencil, Plus, Send, Settings2, SmilePlus, Trash2, Users, X,
} from "lucide-react";
import { REACTIONS } from "@/lib/chat/reactions";
import { FO_LIVE, onLive } from "@/app/live-stream";
import { bodyToComposer, composerToBody, mentionToken, parseMessage, refToken, type RefKind, type Segment } from "@/lib/chat/tokens";

/** Team chat (P8, docs/p8-chat.md). */

type Kind = "TEAM" | "DEPARTMENT" | "GROUP" | "DIRECT";
type ChannelItem = { id: string; kind: Kind; name: string; title: string; description: string | null; lastMessageAt: string | null; directUserId: string | null; memberCount: number | null; muted: boolean; canManage: boolean; unread: number; mentions: number };
type ChannelDetail = { id: string; kind: Kind; name: string; description: string | null; roles: string[]; muted: boolean; lastReadId: string; canManage: boolean; canLeave: boolean; members: Array<{ id: string; displayName: string; role: string; owner: boolean }> };
type Attachment = { id: string; name: string; type: string; size: number; width: number | null; height: number | null; image: boolean; url: string };
type Reaction = { emoji: string; userIds: string[]; names: string[] };
type Message = { id: string; channelId: string; body: string; deleted: boolean; createdAt: string; editedAt: string | null; author: { id: string; displayName: string; role: string } | null; replyTo: { id: string; author: string | null; body: string; deleted: boolean } | null;
  attachments?: Attachment[]; reactions?: Reaction[] };
type Person = { id: string; displayName: string; role: string; me: boolean };
type RefOption = { kind: RefKind; id: string; label: string; detail: string };
type RefStatus = Record<string, unknown> & { kind: RefKind; id: string; missing?: boolean };

const ROLE_LABEL: Record<string, string> = { ORG_ADMIN: "Admin", PLATFORM_ADMIN: "Admin", NOC_ENGINEER: "NOC", ENGINEER: "Engineer", NETWORK_PLANNER: "Planner", FIELD_SUPERVISOR: "Field supervisor", CUSTOMER_SUPPORT: "Support" };
const EDIT_WINDOW_MS = 15 * 60_000;

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error ?? "Request failed.");
  return data as T;
}

const channelLabel = (c: { kind: Kind; title: string; name: string }) => (c.kind === "DIRECT" ? c.title : `#${c.name}`);
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(-2).map((w) => w[0]?.toUpperCase()).join("");
const dayLabel = (iso: string) => {
  const d = new Date(iso); const today = new Date(); const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
};
const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const fileSize = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const MAX_FILE = 8 * 1024 * 1024;
const MAX_FILES = 6;
const ACCEPT = "image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.kmz,.kml,.gpx,.txt,.csv,.log,.json";

/** Photos from phones are large: shrink to at most 2560 px (JPEG) before upload when big. GIFs are kept as they are. */
async function prepareFile(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 1.5 * 1024 * 1024) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[a-z0-9]+$/i, "") + ".jpg", { type: "image/jpeg" });
  } catch { return file; }
}
export function ChatWorkspace({ me, initialChannelId, onActiveChange, onOpenDevice }: { me: { id: string; name: string; role: string }; initialChannelId?: string | null; onActiveChange?: (channelId: string | null) => void; onOpenDevice?: (deviceId: string) => void }) {
  const [channels, setChannels] = useState<ChannelItem[] | null>(null);
  const [activeId, setActiveId] = useState<string | null>(initialChannelId ?? null);
  const [people, setPeople] = useState<Person[]>([]);
  const [dialog, setDialog] = useState<null | "group" | "direct">(null);
  const [error, setError] = useState("");
  const [mobileView, setMobileView] = useState<"list" | "conversation">(initialChannelId ? "conversation" : "list");

  const loadChannels = useCallback(async () => {
    const data = await api<{ channels: ChannelItem[] }>("/api/chat/channels");
    setChannels(data.channels);
    setActiveId((current) => current ?? data.channels.find((c) => c.kind === "TEAM")?.id ?? data.channels[0]?.id ?? null);
  }, []);
  useEffect(() => { loadChannels().catch((e) => setError(e instanceof Error ? e.message : "Unable to load chat.")); api<Person[]>("/api/chat/people").then(setPeople).catch(() => {}); }, [loadChannels]);
  useEffect(() => onLive((kind) => { if (kind === "chat" || kind === "poll" || kind === "visible") void loadChannels().catch(() => {}); }), [loadChannels]);
  // Opening from outside (a toast, a /?chat= link) – but not the echo of what I reported below.
  const reported = useRef<string | null>(null);
  useEffect(() => { if (initialChannelId && initialChannelId !== reported.current) { setActiveId(initialChannelId); setMobileView("conversation"); } }, [initialChannelId]);
  useEffect(() => { reported.current = activeId; onActiveChange?.(activeId); }, [activeId, onActiveChange]);

  const open = (id: string) => { setActiveId(id); setMobileView("conversation"); };
  const active = channels?.find((c) => c.id === activeId) ?? null;
  const sections: Array<{ title: string; items: ChannelItem[] }> = channels ? [
    { title: "Channels", items: channels.filter((c) => c.kind === "TEAM" || c.kind === "DEPARTMENT").sort((a, b) => (a.kind === "TEAM" ? -1 : b.kind === "TEAM" ? 1 : a.name.localeCompare(b.name))) },
    { title: "Groups", items: channels.filter((c) => c.kind === "GROUP") },
    { title: "Direct messages", items: channels.filter((c) => c.kind === "DIRECT") },
  ] : [];

  return <div className={`chat-workspace view-${mobileView}`}>
    <aside className="chat-sidebar panel" aria-label="Conversations">
      <div className="chat-sidebar-head">
        <h1>Team chat</h1>
        <div>
          <button type="button" className="icon-button small" title="New direct message" aria-label="New direct message" onClick={() => setDialog("direct")}><MessageSquarePlus size={15} /></button>
          <button type="button" className="icon-button small" title="New group" aria-label="New group" onClick={() => setDialog("group")}><Plus size={15} /></button>
        </div>
      </div>
      {error && <div className="form-error" role="alert">{error}</div>}
      {!channels ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div>
        : sections.map((section) => <div key={section.title} className="chat-section">
          <span className="chat-section-title">{section.title}</span>
          {!section.items.length ? <span className="chat-section-empty">{section.title === "Groups" ? "Create a group for a project or a site." : section.title === "Direct messages" ? "Message a colleague directly." : ""}</span>
            : <ul>{section.items.map((c) => <li key={c.id}>
              <button type="button" className={`chat-item ${c.id === activeId ? "active" : ""} ${c.unread && !c.muted ? "unread" : ""}`} onClick={() => open(c.id)} aria-current={c.id === activeId}>
                {c.kind === "DIRECT" ? <span className="chat-avatar small">{initials(c.title)}</span> : <Hash size={14} aria-hidden />}
                <span className="chat-item-name">{c.kind === "DIRECT" ? c.title : c.name}</span>
                {c.muted && <BellOff size={11} aria-label="Muted" />}
                {c.mentions > 0 && <span className="chat-badge mention" title={`${c.mentions} mention${c.mentions === 1 ? "" : "s"}`}><AtSign size={10} />{c.mentions}</span>}
                {c.unread > 0 && !c.mentions && <span className={`chat-badge ${c.muted ? "muted" : ""}`}>{c.unread > 99 ? "99+" : c.unread}</span>}
              </button>
            </li>)}</ul>}
        </div>)}
    </aside>
    <section className="chat-main panel" aria-label="Conversation">
      {active ? <Conversation key={active.id} item={active} me={me} people={people} onBack={() => setMobileView("list")} onChanged={loadChannels} onLeft={() => { setActiveId(null); setMobileView("list"); void loadChannels(); }} onOpenDevice={onOpenDevice} />
        : <div className="chat-empty">{channels?.length ? "Choose a conversation." : ""}</div>}
    </section>
    {dialog === "group" && <GroupDialog people={people.filter((p) => !p.me)} onClose={() => setDialog(null)} onCreated={async (id) => { setDialog(null); await loadChannels(); open(id); }} />}
    {dialog === "direct" && <DirectDialog people={people.filter((p) => !p.me)} onClose={() => setDialog(null)} onOpened={async (id) => { setDialog(null); await loadChannels(); open(id); }} />}
  </div>;
}

function Conversation({ item, me, people, onBack, onChanged, onLeft, onOpenDevice }: {
  item: ChannelItem; me: { id: string; name: string; role: string }; people: Person[];
  onBack: () => void; onChanged: () => Promise<void>; onLeft: () => void; onOpenDevice?: (deviceId: string) => void;
}) {
  const [detail, setDetail] = useState<ChannelDetail | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [firstUnreadId, setFirstUnreadId] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [showMembers, setShowMembers] = useState(false);
  const [refStatus, setRefStatus] = useState<Map<string, RefStatus>>(new Map());
  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const readTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastId = messages.length ? messages[messages.length - 1].id : null;

  // Open: details, the latest page, and where my unread messages start.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [d, page] = await Promise.all([api<ChannelDetail>(`/api/chat/channels/${item.id}`), api<{ messages: Message[]; hasMore: boolean }>(`/api/chat/channels/${item.id}/messages?limit=50`)]);
      if (cancelled) return;
      setDetail(d);
      setMessages(page.messages);
      setHasMore(page.hasMore);
      const firstUnread = page.messages.find((m) => BigInt(m.id) > BigInt(d.lastReadId) && m.author?.id !== me.id);
      setFirstUnreadId(firstUnread?.id ?? null);
      setLoading(false);
    })().catch((e) => { if (!cancelled) { setError(e instanceof Error ? e.message : "Unable to open the conversation."); setLoading(false); } });
    return () => { cancelled = true; };
  }, [item.id, me.id]);

  const fetchNewer = useCallback(async () => {
    if (!lastId) {
      const page = await api<{ messages: Message[]; hasMore: boolean }>(`/api/chat/channels/${item.id}/messages?limit=50`);
      setMessages(page.messages);
      return;
    }
    const page = await api<{ messages: Message[] }>(`/api/chat/channels/${item.id}/messages?after=${lastId}&limit=100`);
    if (page.messages.length) setMessages((current) => [...current, ...page.messages.filter((m) => !current.some((c) => c.id === m.id))]);
  }, [item.id, lastId]);
  // Edits and deletions change messages already on screen: refresh the visible window.
  const refreshVisible = useCallback(async () => {
    if (!messages.length) return fetchNewer();
    const firstId = BigInt(messages[0].id) - BigInt(1);
    const page = await api<{ messages: Message[] }>(`/api/chat/channels/${item.id}/messages?after=${firstId}&limit=100`);
    setMessages((current) => {
      const byId = new Map(page.messages.map((m) => [m.id, m]));
      const merged = current.map((m) => byId.get(m.id) ?? m);
      return [...merged, ...page.messages.filter((m) => !current.some((c) => c.id === m.id))];
    });
  }, [item.id, messages, fetchNewer]);
  useEffect(() => onLive((kind) => { if (kind === "chat" || kind === "poll" || kind === "visible") void refreshVisible().catch(() => {}); }), [refreshVisible]);

  // Keep the view at the bottom when new messages arrive, unless I scrolled up to read.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list && stickToBottom.current) list.scrollTop = list.scrollHeight;
  }, [messages.length, loading]);
  const onScroll = () => {
    const list = listRef.current;
    if (list) stickToBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  };

  // Mark as read when the newest message is on screen and the tab is visible.
  useEffect(() => {
    if (!lastId || document.visibilityState !== "visible" || !stickToBottom.current) return;
    if (readTimer.current) clearTimeout(readTimer.current);
    readTimer.current = setTimeout(() => { void api(`/api/chat/channels/${item.id}/read`, { method: "POST", body: JSON.stringify({ upToId: lastId }) }).then(() => { window.dispatchEvent(new CustomEvent(FO_LIVE, { detail: { kind: "chat-read" } })); return onChanged(); }).catch(() => {}); }, 800);
    return () => { if (readTimer.current) clearTimeout(readTimer.current); };
  }, [lastId, item.id, onChanged]);

  // Live status for the device, customer and alarm chips in view.
  const refs = useMemo(() => {
    const seen = new Map<string, { kind: RefKind; id: string }>();
    for (const m of messages) for (const s of parseMessage(m.body)) if (s.type === "ref") seen.set(`${s.kind}:${s.id}`, { kind: s.kind, id: s.id });
    return [...seen.values()].slice(-100);
  }, [messages]);
  const refKey = refs.map((r) => `${r.kind}:${r.id}`).join(",");
  const loadRefs = useCallback(async () => {
    if (!refs.length) return;
    const statuses = await api<RefStatus[]>("/api/chat/refs/resolve", { method: "POST", body: JSON.stringify({ refs }) });
    setRefStatus(new Map(statuses.map((s) => [`${s.kind}:${s.id}`, s])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refKey]);
  useEffect(() => { void loadRefs().catch(() => {}); }, [loadRefs]);
  useEffect(() => onLive((kind) => { if (kind !== "chat") void loadRefs().catch(() => {}); }), [loadRefs]);

  const loadEarlier = async () => {
    if (!messages.length) return;
    const list = listRef.current;
    const before = list?.scrollHeight ?? 0;
    const page = await api<{ messages: Message[]; hasMore: boolean }>(`/api/chat/channels/${item.id}/messages?before=${messages[0].id}&limit=50`);
    stickToBottom.current = false;
    setMessages((current) => [...page.messages, ...current]);
    setHasMore(page.hasMore);
    requestAnimationFrame(() => { if (list) list.scrollTop = list.scrollHeight - before; });
  };

  const send = async (body: string, attachmentIds: string[] = []) => {
    if (editing) {
      await api(`/api/chat/messages/${editing.id}`, { method: "PATCH", body: JSON.stringify({ body }) });
      setEditing(null);
      await refreshVisible();
      return;
    }
    const sent = await api<Message>(`/api/chat/channels/${item.id}/messages`, { method: "POST", body: JSON.stringify({ body, ...(replyTo ? { replyToId: replyTo.id } : {}), ...(attachmentIds.length ? { attachmentIds } : {}) }) });
    stickToBottom.current = true;
    setReplyTo(null);
    setFirstUnreadId(null);
    setMessages((current) => (current.some((m) => m.id === sent.id) ? current : [...current, sent]));
  };
  const react = async (m: Message, emoji: string) => {
    try {
      const r = await api<{ message: Message }>(`/api/chat/messages/${m.id}/reactions`, { method: "POST", body: JSON.stringify({ emoji }) });
      setMessages((current) => current.map((x) => (x.id === m.id ? { ...x, reactions: r.message.reactions } : x)));
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to react."); }
  };
  const remove = async (m: Message) => {
    if (!window.confirm("Delete this message?")) return;
    try { await api(`/api/chat/messages/${m.id}`, { method: "DELETE" }); await refreshVisible(); } catch (e) { setError(e instanceof Error ? e.message : "Unable to delete."); }
  };
  const toggleMute = async () => {
    if (!detail) return;
    await api(`/api/chat/channels/${item.id}`, { method: "PATCH", body: JSON.stringify({ muted: !detail.muted }) });
    setDetail({ ...detail, muted: !detail.muted });
    await onChanged();
  };
  const leave = async () => {
    if (!window.confirm(`Leave #${item.name}?`)) return;
    try { await api(`/api/chat/channels/${item.id}/members`, { method: "DELETE" }); onLeft(); } catch (e) { setError(e instanceof Error ? e.message : "Unable to leave."); }
  };

  const audience = detail?.members ?? [];
  const isAdmin = me.role === "ORG_ADMIN" || me.role === "PLATFORM_ADMIN";
  const notMember = item.kind === "GROUP" && !!detail && !detail.members.some((p) => p.id === me.id);
  const subtitle = item.kind === "DIRECT" ? ROLE_LABEL[people.find((p) => p.id === item.directUserId)?.role ?? ""] ?? "" : item.kind === "TEAM" ? "Everyone" : item.kind === "DEPARTMENT" ? detail?.description ?? "" : detail?.description || `${audience.length} members`;

  return <div className="chat-conversation">
    <header className="chat-head">
      <button type="button" className="icon-button small chat-back" aria-label="Back to conversations" onClick={onBack}><ArrowLeft size={16} /></button>
      <div className="chat-head-title">
        <h2>{channelLabel(item)}</h2>
        <span>{subtitle}{item.kind !== "DIRECT" && audience.length ? ` · ${audience.length} ${audience.length === 1 ? "person" : "people"}` : ""}</span>
      </div>
      <div className="chat-head-actions">
        {!notMember && <button type="button" className="icon-button small" aria-pressed={detail?.muted ?? false} title={detail?.muted ? "Unmute" : "Mute"} aria-label={detail?.muted ? "Unmute" : "Mute"} onClick={() => void toggleMute()}>{detail?.muted ? <BellOff size={15} /> : <Bell size={15} />}</button>}
        {item.kind !== "DIRECT" && <button type="button" className="icon-button small" aria-expanded={showMembers} title="People" aria-label="People" onClick={() => setShowMembers((v) => !v)}><Users size={15} /></button>}
        {detail?.canLeave && <button type="button" className="icon-button small" title="Leave group" aria-label="Leave group" onClick={() => void leave()}><LogOut size={15} /></button>}
      </div>
    </header>
    {showMembers && detail && <MembersPanel detail={detail} people={people} onClose={() => setShowMembers(false)} onSaved={async () => { setDetail(await api<ChannelDetail>(`/api/chat/channels/${item.id}`)); await onChanged(); }} />}
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="chat-messages" ref={listRef} onScroll={onScroll} role="log" aria-live="polite" aria-label={`Messages in ${channelLabel(item)}`}>
      {loading ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading messages…</div> : <>
        {hasMore && <button type="button" className="text-action chat-earlier" onClick={() => void loadEarlier()}>Load earlier messages</button>}
        {!messages.length && <div className="chat-empty">{item.kind === "DIRECT" ? `This is the start of your conversation with ${item.title}.` : `This is the start of ${channelLabel(item)}. Type @ to mention someone, # to point at a device or customer.`}</div>}
        {messages.map((m, i) => {
          const previous = messages[i - 1];
          const newDay = !previous || new Date(previous.createdAt).toDateString() !== new Date(m.createdAt).toDateString();
          const grouped = !newDay && m.id !== firstUnreadId && previous && previous.author?.id === m.author?.id && !m.replyTo && new Date(m.createdAt).getTime() - new Date(previous.createdAt).getTime() < 5 * 60_000;
          const mine = m.author?.id === me.id;
          const mentionsMe = parseMessage(m.body).some((s) => s.type === "mention" && s.userId === me.id);
          return <Fragment key={m.id}>
            {newDay && <div className="chat-day"><span>{dayLabel(m.createdAt)}</span></div>}
            {m.id === firstUnreadId && <div className="chat-new"><span>New messages</span></div>}
            <article tabIndex={0} aria-label={`${m.author?.displayName ?? "Former member"} at ${timeLabel(m.createdAt)}`} className={`chat-message ${grouped ? "grouped" : ""} ${mentionsMe ? "mentions-me" : ""}`}>
              {!grouped ? <span className="chat-avatar" aria-hidden>{initials(m.author?.displayName ?? "?")}</span> : <time className="chat-gutter-time" dateTime={m.createdAt}>{timeLabel(m.createdAt)}</time>}
              <div className="chat-message-body">
                {!grouped && <div className="chat-meta"><strong>{m.author?.displayName ?? "Former member"}</strong>{m.author && <span className="chat-role">{ROLE_LABEL[m.author.role] ?? ""}</span>}<time dateTime={m.createdAt}>{timeLabel(m.createdAt)}</time></div>}
                {m.replyTo && <div className="chat-quote"><CornerUpLeft size={11} aria-hidden /> <strong>{m.replyTo.author ?? "Someone"}</strong> {m.replyTo.deleted ? <em>deleted message</em> : <MessageText body={m.replyTo.body} meId={me.id} refStatus={refStatus} compact />}</div>}
                {m.deleted ? <p className="chat-text deleted">Message deleted</p> : <>
                  {(m.body || m.editedAt) && <p className="chat-text"><MessageText body={m.body} meId={me.id} refStatus={refStatus} onOpenDevice={onOpenDevice} />{m.editedAt && <span className="chat-edited"> (edited)</span>}</p>}
                  {!!m.attachments?.length && <Attachments files={m.attachments} />}
                  {!!m.reactions?.length && <div className="chat-reactions">{m.reactions.map((r) => {
                    const mine = r.userIds.includes(me.id);
                    return <button type="button" key={r.emoji} className={`chat-reaction ${mine ? "mine" : ""}`} aria-pressed={mine} disabled={notMember}
                      title={`${r.names.join(", ")}${mine ? " · click to take yours back" : ""}`} onClick={() => void react(m, r.emoji)}>{r.emoji}<span>{r.userIds.length}</span></button>;
                  })}</div>}
                </>}
              </div>
              {!m.deleted && <div className="chat-actions">
                {!notMember && <ReactionPicker onPick={(emoji) => void react(m, emoji)} />}
                <button type="button" className="icon-button small" title="Reply" aria-label="Reply" onClick={() => { setEditing(null); setReplyTo(m); }}><CornerUpLeft size={13} /></button>
                {mine && Date.now() - new Date(m.createdAt).getTime() < EDIT_WINDOW_MS && <button type="button" className="icon-button small" title="Edit" aria-label="Edit" onClick={() => { setReplyTo(null); setEditing(m); }}><Pencil size={13} /></button>}
                {(mine || isAdmin) && <button type="button" className="icon-button small" title="Delete" aria-label="Delete" onClick={() => void remove(m)}><Trash2 size={13} /></button>}
              </div>}
            </article>
          </Fragment>;
        })}
      </>}
    </div>
    {notMember
      ? <div className="chat-readonly">You are not in this group.</div>
      : <Composer key={editing?.id ?? "new"} channelLabel={channelLabel(item)} audience={audience.filter((p) => p.id !== me.id)} replyTo={replyTo} editing={editing}
          channelId={item.id} onCancel={() => { setReplyTo(null); setEditing(null); }} onSend={send} />}
  </div>;
}

/** Photos as thumbnails (open full size in a new tab), other files as download chips. */
function Attachments({ files }: { files: Attachment[] }) {
  const photos = files.filter((f) => f.image);
  const others = files.filter((f) => !f.image);
  return <div className="chat-files">
    {photos.length > 0 && <div className={`chat-photos count-${Math.min(photos.length, 3)}`}>{photos.map((f) => <a key={f.id} href={f.url} target="_blank" rel="noopener noreferrer" title={`${f.name} · ${fileSize(f.size)} · open full size`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- private file served by the app */}
      <img src={f.url} alt={f.name} loading="lazy" width={f.width ?? undefined} height={f.height ?? undefined} />
    </a>)}</div>}
    {others.map((f) => <a key={f.id} className="chat-file" href={`${f.url}?download=1`} title={`Download ${f.name}`}>
      <FileText size={16} aria-hidden /><span className="chat-file-name">{f.name}</span><small>{fileSize(f.size)}</small><Download size={13} aria-hidden />
    </a>)}
  </div>;
}

function ReactionPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  return <span className="chat-react-wrap">
    <button type="button" className="icon-button small" title="React" aria-label="React" aria-expanded={open} onClick={() => setOpen((v) => !v)}><SmilePlus size={13} /></button>
    {open && <span className="chat-react-menu" role="menu" onMouseLeave={() => setOpen(false)}>{REACTIONS.map((e) => <button type="button" key={e} role="menuitem" aria-label={`React ${e}`} onClick={() => { onPick(e); setOpen(false); }}>{e}</button>)}</span>}
  </span>;
}

/** Message text with mentions, live chips and links. Never rendered as HTML. */
function MessageText({ body, meId, refStatus, onOpenDevice, compact = false }: { body: string; meId: string; refStatus: Map<string, RefStatus>; onOpenDevice?: (id: string) => void; compact?: boolean }) {
  const segments = parseMessage(body);
  return <>{segments.map((s, i) => <SegmentView key={i} segment={s} meId={meId} status={s.type === "ref" ? refStatus.get(`${s.kind}:${s.id}`) : undefined} onOpenDevice={onOpenDevice} compact={compact} />)}</>;
}

const URL_RE = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)])/g;
function SegmentView({ segment: s, meId, status, onOpenDevice, compact }: { segment: Segment; meId: string; status?: RefStatus; onOpenDevice?: (id: string) => void; compact: boolean }) {
  const [open, setOpen] = useState(false);
  if (s.type === "text") {
    const parts = s.text.split(URL_RE);
    return <>{parts.map((p, i) => (i % 2 ? <a key={i} href={p} target="_blank" rel="noopener noreferrer nofollow">{p}</a> : <Fragment key={i}>{p}</Fragment>))}</>;
  }
  if (s.type === "mention") return <span className={`chat-mention ${s.userId === meId ? "me" : ""}`}>@{s.label}</span>;
  if (compact) return <span className="chat-ref">#{s.label}</span>;
  const missing = !status || status.missing;
  const state = s.kind === "device" ? String(status?.state ?? "") : s.kind === "alarm" ? String(status?.state ?? "") : String(status?.status ?? "");
  const tone = s.kind === "device" ? ({ UP: "ok", DEGRADED: "warn", DOWN: "bad" } as Record<string, string>)[state] ?? "muted"
    : s.kind === "alarm" ? (state === "CLEARED" ? "ok" : ({ CRITICAL: "bad", MAJOR: "bad", MINOR: "warn", WARNING: "warn" } as Record<string, string>)[String(status?.severity ?? "")] ?? "muted")
    : state === "ACTIVE" ? "ok" : "muted";
  const word = s.kind === "device" ? ({ UP: "up", DEGRADED: "degraded", DOWN: "down", UNKNOWN: "not polled", PAUSED: "paused" } as Record<string, string>)[state] ?? ""
    : s.kind === "alarm" ? (state === "CLEARED" ? "cleared" : String(status?.severity ?? "").toLowerCase())
    : state.toLowerCase();
  return <span className="chat-ref-wrap">
    <button type="button" className={`chat-ref tone-${missing ? "muted" : tone}`} aria-expanded={open} onClick={() => (s.kind === "device" && onOpenDevice && !missing ? onOpenDevice(s.id) : setOpen((v) => !v))}
      title={missing ? "No longer available" : s.kind === "device" ? "Open in Network monitoring" : "Show details"}>
      <span className="chat-ref-dot" aria-hidden />#{s.label}{word && !missing ? <small>{word}</small> : null}
    </button>
    {open && status && !status.missing && <span className="chat-ref-card" role="dialog" aria-label={s.label}>
      {s.kind === "customer" && <>
        <strong>{String(status.accountRef)} · {String(status.name)}</strong>
        <span>Account: {String(status.status).toLowerCase()} · SLA risk: {String(status.slaRisk).toLowerCase()}</span>
        <span>{(status.ports as string[]).length ? (status.ports as string[]).join(", ") : "Not connected to a FAT port"}</span>
        <span>{Number(status.openIncidents) ? `${status.openIncidents} open incident(s)` : "No open incidents"}</span>
        <span className="nms-sub">Router (ONT) status will show here once OLT monitoring is connected.</span>
      </>}
      {s.kind === "alarm" && <><strong>{String(status.title)}</strong><span>{String(status.severity).toLowerCase()} · {String(status.state).toLowerCase()} · since {new Date(String(status.openedAt)).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
        {onOpenDevice && <button type="button" className="text-action" onClick={() => onOpenDevice(String(status.deviceId))}>Open device</button>}</>}
      {s.kind === "device" && <><strong>{String(status.name)}</strong><span>{word}{status.lastError ? ` · ${String(status.lastError)}` : ""}</span></>}
      <button type="button" className="icon-button small" aria-label="Close" onClick={() => setOpen(false)}><X size={12} /></button>
    </span>}
  </span>;
}

type Pending = { key: string; name: string; size: number; preview: string | null; status: "uploading" | "ready" | "failed"; error?: string; attachment?: Attachment };

function Composer({ channelLabel: label, channelId, audience, replyTo, editing, onCancel, onSend }: {
  channelLabel: string; channelId: string; audience: Array<{ id: string; displayName: string; role: string }>; replyTo: Message | null; editing: Message | null;
  onCancel: () => void; onSend: (body: string, attachmentIds: string[]) => Promise<void>;
}) {
  const [files, setFiles] = useState<Pending[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => () => { for (const f of files) if (f.preview) URL.revokeObjectURL(f.preview); }, [files]);
  const addFiles = (list: FileList | File[]) => {
    const chosen = [...list].slice(0, Math.max(0, MAX_FILES - files.length));
    if (list.length > chosen.length) setError(`At most ${MAX_FILES} files per message.`);
    for (const raw of chosen) {
      const key = `${Date.now()}-${Math.random()}`;
      const preview = raw.type.startsWith("image/") ? URL.createObjectURL(raw) : null;
      setFiles((current) => [...current, { key, name: raw.name, size: raw.size, preview, status: "uploading" }]);
      void (async () => {
        const update = (patch: Partial<Pending>) => setFiles((current) => current.map((f) => (f.key === key ? { ...f, ...patch } : f)));
        try {
          const file = await prepareFile(raw);
          if (file.size > MAX_FILE) throw new Error(`${raw.name} is larger than 8 MB.`);
          const form = new FormData();
          form.set("file", file, file.name);
          const response = await fetch(`/api/chat/channels/${channelId}/attachments`, { method: "POST", body: form, credentials: "include" });
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error((data as { error?: string }).error ?? "Upload failed.");
          update({ status: "ready", attachment: data as Attachment, size: (data as Attachment).size });
        } catch (e) { update({ status: "failed", error: e instanceof Error ? e.message : "Upload failed." }); }
      })();
    }
  };
  const dropFile = (f: Pending) => {
    setFiles((current) => current.filter((x) => x.key !== f.key));
    if (f.preview) URL.revokeObjectURL(f.preview);
    if (f.attachment) void fetch(`/api/chat/attachments/${f.attachment.id}`, { method: "DELETE", credentials: "include" }).catch(() => {});
  };
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = [...e.clipboardData.files];
    if (pasted.length && !editing) { e.preventDefault(); addFiles(pasted); }
  };
  const onDrop = (e: DragEvent<HTMLFormElement>) => {
    e.preventDefault(); setDragging(false);
    if (!editing && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  };
  const uploading = files.some((f) => f.status === "uploading");
  const ready = files.filter((f) => f.status === "ready" && f.attachment).map((f) => f.attachment!.id);
  const initial = editing ? bodyToComposer(editing.body) : { text: "", picked: new Map<string, string>() };
  const [text, setText] = useState(initial.text);
  const [picked, setPicked] = useState(initial.picked);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [suggest, setSuggest] = useState<{ sigil: "@" | "#"; start: number; query: string } | null>(null);
  const [options, setOptions] = useState<Array<{ key: string; label: string; detail: string; display: string; token: string }>>([]);
  const [highlight, setHighlight] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.focus();
    if (editing) el.setSelectionRange(el.value.length, el.value.length);
  }, [replyTo, editing]);

  // What is being typed after @ or # at the cursor.
  const detect = (value: string, cursor: number) => {
    const before = value.slice(0, cursor);
    const match = before.match(/(^|\s)([@#])([^\n@#]{0,30})$/);
    setSuggest(match ? { sigil: match[2] as "@" | "#", start: cursor - match[3].length - 1, query: match[3] } : null);
    setHighlight(0);
  };
  useEffect(() => {
    if (!suggest) { setOptions([]); return; }
    if (suggest.sigil === "@") {
      const q = suggest.query.toLowerCase();
      setOptions(audience.filter((p) => p.displayName.toLowerCase().includes(q)).slice(0, 8).map((p) => ({ key: p.id, label: p.displayName, detail: ROLE_LABEL[p.role] ?? p.role, display: `@${p.displayName}`, token: mentionToken(p.id, p.displayName) })));
      return;
    }
    if (!suggest.query.trim()) { setOptions([]); return; }
    const timer = setTimeout(() => {
      api<RefOption[]>(`/api/chat/refs?q=${encodeURIComponent(suggest.query)}`).then((found) => setOptions(found.map((r) => ({ key: `${r.kind}:${r.id}`, label: r.label, detail: r.detail, display: `#${r.label}`, token: refToken(r.kind, r.id, r.label) })))).catch(() => setOptions([]));
    }, 180);
    return () => clearTimeout(timer);
  }, [suggest, audience]);

  const choose = (option: (typeof options)[number]) => {
    if (!suggest) return;
    const cursor = suggest.start + 1 + suggest.query.length;
    const next = `${text.slice(0, suggest.start)}${option.display} ${text.slice(cursor)}`;
    setText(next);
    setPicked((current) => new Map(current).set(option.display, option.token));
    setSuggest(null);
    requestAnimationFrame(() => { const at = suggest.start + option.display.length + 1; area.current?.setSelectionRange(at, at); area.current?.focus(); });
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const body = composerToBody(text, picked).trim();
    if ((!body && !ready.length) || busy || uploading) return;
    setBusy(true); setError("");
    try {
      await onSend(body, ready);
      setText(""); setPicked(new Map());
      setFiles((current) => { for (const f of current) if (f.preview) URL.revokeObjectURL(f.preview); return []; });
    } catch (e) { setError(e instanceof Error ? e.message : "Not sent."); } finally { setBusy(false); area.current?.focus(); }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggest && options.length) {
      if (e.key === "ArrowDown") { e.preventDefault(); setHighlight((h) => (h + 1) % options.length); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setHighlight((h) => (h - 1 + options.length) % options.length); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); choose(options[highlight]); return; }
    }
    if (e.key === "Escape") { if (suggest) setSuggest(null); else if (replyTo || editing) onCancel(); return; }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); }
  };

  return <form className={`chat-composer ${dragging ? "dragging" : ""}`} onSubmit={submit}
    onDragOver={(e) => { if (!editing && e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
    {(replyTo || editing) && <div className="chat-replying">
      {editing ? <><Pencil size={12} /> Editing your message</> : <><CornerUpLeft size={12} /> Replying to <strong>{replyTo!.author?.displayName ?? "someone"}</strong></>}
      <button type="button" className="icon-button small" aria-label="Cancel" onClick={onCancel}><X size={12} /></button>
    </div>}
    {suggest && options.length > 0 && <ul className="chat-suggest" role="listbox" aria-label={suggest.sigil === "@" ? "People" : "Devices, customers and alarms"}>
      {options.map((o, i) => <li key={o.key} role="option" aria-selected={i === highlight}>
        <button type="button" className={i === highlight ? "active" : ""} onMouseDown={(e) => { e.preventDefault(); choose(o); }}>{suggest.sigil === "@" ? <AtSign size={12} /> : <Hash size={12} />}<span>{o.label}</span><small>{o.detail}</small></button>
      </li>)}
    </ul>}
    {files.length > 0 && <ul className="chat-pending" aria-label="Files to send">{files.map((f) => <li key={f.key} className={f.status}>
      {/* eslint-disable-next-line @next/next/no-img-element -- local preview of the chosen photo */}
      {f.preview ? <img src={f.preview} alt="" /> : <FileText size={18} aria-hidden />}
      <span className="chat-file-name" title={f.name}>{f.name}</span>
      <small>{f.status === "uploading" ? <><LoaderCircle size={11} className="spin" aria-hidden /> uploading…</> : f.status === "failed" ? f.error : fileSize(f.size)}</small>
      <button type="button" className="icon-button small" aria-label={`Remove ${f.name}`} onClick={() => dropFile(f)}><X size={12} /></button>
    </li>)}</ul>}
    <div className="chat-input-row">
      {!editing && <>
        <input ref={fileInput} type="file" multiple hidden accept={ACCEPT} onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
        <button type="button" className="icon-button chat-attach" title="Attach a photo or file (or paste / drop it here)" aria-label="Attach a photo or file" disabled={files.length >= MAX_FILES} onClick={() => fileInput.current?.click()}><Paperclip size={16} /></button>
      </>}
      <textarea ref={area} className="text-input" rows={1} value={text} maxLength={4000} placeholder={`Message ${label} — @ to mention, # for a device or customer`} aria-label={`Message ${label}`}
        onChange={(e) => { setText(e.target.value); detect(e.target.value, e.target.selectionStart); }} onKeyDown={onKeyDown} onPaste={onPaste}
        onClick={(e) => detect(e.currentTarget.value, e.currentTarget.selectionStart)} onBlur={() => setTimeout(() => setSuggest(null), 150)} />
      <button type="submit" className="primary-button" disabled={busy || uploading || (!text.trim() && !ready.length)} aria-label={editing ? "Save" : "Send"}>{busy ? <LoaderCircle size={15} className="spin" /> : <Send size={15} />}</button>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
  </form>;
}

function MembersPanel({ detail, people, onClose, onSaved }: { detail: ChannelDetail; people: Person[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [chosen, setChosen] = useState(new Set(detail.members.map((m) => m.id)));
  const [name, setName] = useState(detail.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    setBusy(true); setError("");
    try {
      if (name !== detail.name) await api(`/api/chat/channels/${detail.id}`, { method: "PATCH", body: JSON.stringify({ name }) });
      await api(`/api/chat/channels/${detail.id}/members`, { method: "PUT", body: JSON.stringify({ userIds: [...chosen] }) });
      setEditing(false);
      await onSaved();
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to save."); } finally { setBusy(false); }
  };
  return <div className="chat-members">
    <div className="chat-members-head"><strong>{detail.kind === "DEPARTMENT" ? `Everyone in ${detail.roles.map((r) => ROLE_LABEL[r] ?? r).join(" and ")}, and administrators` : detail.kind === "TEAM" ? "Everyone in the organization" : "Group members"}</strong>
      {detail.canManage && !editing && <button type="button" className="text-action" onClick={() => setEditing(true)}><Settings2 size={12} /> Change</button>}
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={12} /></button></div>
    {!editing ? <ul>{detail.members.map((m) => <li key={m.id}><span className="chat-avatar small">{initials(m.displayName)}</span>{m.displayName}<small>{ROLE_LABEL[m.role] ?? m.role}{m.owner ? " · owner" : ""}</small></li>)}</ul>
      : <div className="chat-members-edit">
        <label><span className="field-label">Group name</span><input className="text-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} /></label>
        <div className="chat-pick">{people.map((p) => <label key={p.id} className="nms-check"><input type="checkbox" checked={chosen.has(p.id)} disabled={p.me || detail.members.some((m) => m.id === p.id && m.owner)} onChange={(e) => { const next = new Set(chosen); if (e.target.checked) next.add(p.id); else next.delete(p.id); setChosen(next); }} /> {p.displayName} <small className="nms-sub">{ROLE_LABEL[p.role] ?? p.role}</small></label>)}</div>
        {error && <div className="form-error" role="alert">{error}</div>}
        <div className="nms-form-actions"><button type="button" className="primary-button" disabled={busy} onClick={() => void save()}>Save</button><button type="button" className="soft-button" onClick={() => setEditing(false)}>Cancel</button></div>
      </div>}
  </div>;
}

function GroupDialog({ people, onClose, onCreated }: { people: Person[]; onClose: () => void; onCreated: (id: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [chosen, setChosen] = useState(new Set<string>());
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try { const created = await api<{ id: string }>("/api/chat/channels", { method: "POST", body: JSON.stringify({ name, description: description || undefined, memberIds: [...chosen] }) }); await onCreated(created.id); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to create the group."); } finally { setBusy(false); }
  };
  return <div className="chat-dialog-backdrop" role="presentation" onClick={onClose}>
    <form className="chat-dialog panel" role="dialog" aria-modal="true" aria-label="New group" onSubmit={submit} onClick={(e) => e.stopPropagation()}>
      <div className="ops-panel-heading"><div><span className="eyebrow">NEW GROUP</span><h2>A group for a purpose</h2></div><button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button></div>
      <label><span className="field-label">Name</span><input className="text-input" autoFocus required minLength={2} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. akute-rollout, ikorodu-outage" /></label>
      <label><span className="field-label">What is it for? (optional)</span><input className="text-input" maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
      <label><span className="field-label">People</span><input className="text-input" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter by name" /></label>
      <div className="chat-pick">{people.filter((p) => p.displayName.toLowerCase().includes(filter.toLowerCase())).map((p) => <label key={p.id} className="nms-check"><input type="checkbox" checked={chosen.has(p.id)} onChange={(e) => { const next = new Set(chosen); if (e.target.checked) next.add(p.id); else next.delete(p.id); setChosen(next); }} /> {p.displayName} <small className="nms-sub">{ROLE_LABEL[p.role] ?? p.role}</small></label>)}</div>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="nms-form-actions"><button type="submit" className="primary-button" disabled={busy}>{busy && <LoaderCircle size={14} className="spin" />} Create group</button><button type="button" className="soft-button" onClick={onClose}>Cancel</button></div>
    </form>
  </div>;
}

function DirectDialog({ people, onClose, onOpened }: { people: Person[]; onClose: () => void; onOpened: (id: string) => Promise<void> }) {
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  const start = async (userId: string) => {
    try { const channel = await api<{ id: string }>("/api/chat/direct", { method: "POST", body: JSON.stringify({ userId }) }); await onOpened(channel.id); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to start the conversation."); }
  };
  return <div className="chat-dialog-backdrop" role="presentation" onClick={onClose}>
    <div className="chat-dialog panel" role="dialog" aria-modal="true" aria-label="New direct message" onClick={(e) => e.stopPropagation()}>
      <div className="ops-panel-heading"><div><span className="eyebrow">DIRECT MESSAGE</span><h2>Message a colleague</h2></div><button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button></div>
      <input className="text-input" autoFocus value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a person" aria-label="Find a person" />
      <ul className="chat-people">{people.filter((p) => p.displayName.toLowerCase().includes(filter.toLowerCase())).map((p) => <li key={p.id}>
        <button type="button" onClick={() => void start(p.id)}><span className="chat-avatar small">{initials(p.displayName)}</span>{p.displayName}<small>{ROLE_LABEL[p.role] ?? p.role}</small></button>
      </li>)}</ul>
      {error && <div className="form-error" role="alert">{error}</div>}
    </div>
  </div>;
}

/**
 * Shell companion: keeps the unread / mention counts for the navigation badge
 * and shows a toast when someone mentions me (unless I am already looking at
 * that conversation).
 */
export function ChatWatcher({ activeChannelId, onCounts, onOpenChannel }: { activeChannelId: string | null; onCounts: (counts: { unread: number; mentions: number }) => void; onOpenChannel: (id: string) => void }) {
  const [toasts, setToasts] = useState<Array<{ key: string; channelId: string; title: string }>>([]);
  const previous = useRef<Map<string, number> | null>(null);
  const activeRef = useRef(activeChannelId);
  useEffect(() => { activeRef.current = activeChannelId; }, [activeChannelId]);
  const check = useCallback(async () => {
    const data = await api<{ channels: ChannelItem[]; unread: number; mentions: number }>("/api/chat/channels").catch(() => null);
    if (!data) return;
    onCounts({ unread: data.unread, mentions: data.mentions });
    const now = new Map(data.channels.map((c) => [c.id, c.mentions]));
    if (previous.current) {
      const fresh = data.channels.filter((c) => c.mentions > (previous.current!.get(c.id) ?? 0) && c.id !== activeRef.current);
      if (fresh.length) {
        const add = fresh.map((c) => ({ key: `${c.id}:${c.mentions}`, channelId: c.id, title: c.kind === "DIRECT" ? `New message from ${c.title}` : `You were mentioned in #${c.name}` }));
        setToasts((list) => [...add, ...list].slice(0, 4));
        for (const t of add) setTimeout(() => setToasts((list) => list.filter((x) => x.key !== t.key)), 10_000);
      }
    }
    previous.current = now;
  }, [onCounts]);
  useEffect(() => { void check(); const timer = setInterval(() => void check(), 60_000); const off = onLive((k) => { if (k === "chat" || k === "chat-read" || k === "visible") void check(); }); return () => { clearInterval(timer); off(); }; }, [check]);
  if (!toasts.length) return null;
  return <div className="nms-toasts chat-toasts" aria-live="polite">{toasts.map((t) => <div key={t.key} className="nms-toast nms-toast-chat" role="status">
    <AtSign size={16} aria-hidden />
    <button type="button" className="nms-toast-body" onClick={() => { onOpenChannel(t.channelId); setToasts((list) => list.filter((x) => x.key !== t.key)); }}><strong>{t.title}</strong><span>Open the conversation</span></button>
    <button type="button" className="icon-button small" aria-label="Dismiss" onClick={() => setToasts((list) => list.filter((x) => x.key !== t.key))}><X size={13} /></button>
  </div>)}</div>;
}
