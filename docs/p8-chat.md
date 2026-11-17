# P8 — Team chat

Status: built (2026-11-16). Calls (voice/video) are deferred; decide after chat is in use.

Switch: `CHAT_ENABLED=true` (default off). With it off, every `/api/chat/*` route
answers 404, the nav item is hidden and the notifier skips chat.

## 1. Conversations

| Kind | Who sees it | Who posts | Created by |
|---|---|---|---|
| `#general` (TEAM) | everyone in the organization | everyone | automatically |
| `#noc`, `#field`, `#planning`, `#support` (DEPARTMENT) | the roles below, and administrators | the same | automatically |
| Groups (GROUP) | members; administrators can open any group to moderate | members only | anyone |
| Direct messages (DIRECT) | the two people only — not administrators | the two people | either person |

Department channels follow roles, so nobody has to add or remove people when
staff change roles:

| Channel | Roles |
|---|---|
| `#noc` | NOC_ENGINEER |
| `#field` | ENGINEER, FIELD_SUPERVISOR |
| `#planning` | NETWORK_PLANNER |
| `#support` | CUSTOMER_SUPPORT |

The default channels are created the first time anyone in the organization opens
chat (`ensureDefaultChannels`, `lib/chat/access.ts`). Department channels cannot
be left; they can be muted. Groups: the creator is the owner; owners and
administrators change members and the name; owners stay unless they leave; when
the owner leaves, the longest-standing member becomes owner; when the last member
leaves, the group is archived. Group names are lower-case with dashes and unique
among channels and active groups.

Every route answers 404 (not 403) for a conversation the person cannot see, so
its existence is not revealed. All queries are scoped to the session's organization.

## 2. Messages

- Plain text, at most 4,000 characters, never rendered as HTML. Control characters
  are removed; links (`http`/`https`) are shown as links with
  `rel="noopener noreferrer nofollow"`.
- Replies quote the original (author and the first 200 characters).
- Editing: own messages, within 15 minutes; shown as "(edited)".
- Deleting: own messages at any time; administrators can delete anyone's, which
  is recorded in the audit log as `CHAT_MESSAGE_REMOVED`. Deleted text is removed
  from the API ("Message deleted" is shown) and pending notifications for it are dropped.
- Rate limits: 30 messages a minute per person; 20 new groups per 10 minutes.
- Message ids are increasing numbers (BigInt), used both for paging
  (`?before=` / `?after=`) and as each person's read position.

### Tokens

Mentions and references are stored inside the text:

```
@[Ade Bello](user:<uuid>)
#[core-1](device:<uuid>)      #[TN-0042 · Akute Hotel](customer:<uuid>)      #[core-1 is down](alarm:<uuid>)
```

The composer shows plain `@Ade Bello` / `#core-1`; the ones picked from the
suggestion lists become tokens when sent (`composerToBody`, `lib/chat/tokens.ts`).
On the server (`resolveTokens`, `lib/chat/service.ts`):

- Labels are re-read from the database, so a sender cannot make a mention or chip
  show a misleading name.
- Only people who can see the conversation can be mentioned; any other mention
  becomes plain text. References to devices, customers or alarms of another
  organization (or that do not exist) become plain text.

## 3. Live chips

`#device`, `#customer` and `#alarm` references are shown as chips with their
status now, not when the message was sent (`POST /api/chat/refs/resolve`, at most
100 per request):

- Device: up / degraded / down / not polled, with a coloured dot. Clicking opens
  it in Network monitoring.
- Alarm: severity or "cleared". The card links to the device.
- Customer: account status, SLA risk, FAT ports and open incidents. ONT (router)
  status will be added when OLT monitoring (P7 N4) is connected.

Devices and alarms appear only when `NMS_ENABLED=true`. Chips refresh on every
monitoring event, so a "down" chip turns "up" in front of the reader.

## 4. Unread, mentions and notifications

- **Unread**: messages by others after my read position. The first time someone
  sees `#general` or a department channel, their read position starts at the
  latest message, so new staff are not greeted by the whole history as unread.
  Muted conversations keep their count but are left out of the total on the nav
  badge.
- **Mentions**: an @mention, or any message in a direct conversation, creates a
  mention row for the person. It counts as seen when they read up to that message.
  The nav badge shows `@n` while there are unseen mentions, else the unread count.
  While the app is open, a new mention shows a toast (not for the conversation
  being read).
- **Outside the app**: a mention not seen after 2 minutes is sent by the
  `nms-notifier` service (`lib/chat/notify-mentions.ts`): by Telegram if the person
  connected it under Network monitoring → Alerts, otherwise by e-mail. Quiet hours
  and the per-person channel switches from the same settings apply; held mentions
  are not sent later. Several mentions for one person become one message. The link
  opens the conversation (`APP_URL/?chat=<id>`). Mentions older than 24 hours are
  never sent. No WhatsApp for chat (it would need its own approved template).

## 5. Live updates

One server-sent-events connection per browser tab serves every live feature:
`GET /api/live/stream` (`lib/live-stream.ts`), driven by PostgreSQL
LISTEN/NOTIFY on channel `nms_events` with payload `{ o: organizationId, k: kind }`.
Kinds: `alarm`, `state`, `maintenance` (monitoring) and `chat`. The stream only
says "something changed"; browsers then fetch through the normal routes and their
access checks, so nothing private travels on the stream. In the browser,
`app/live-stream.tsx` re-broadcasts each wake-up as a window `fo-live` event; if
the stream drops, it sends a `poll` event every 30 s until it is back.
`/api/nms/stream` remains for older tabs.

## 6. API

| Route | |
|---|---|
| `GET /api/chat/channels` | my conversations with `unread` and `mentions`, plus totals |
| `POST /api/chat/channels` | new group `{ name, description?, memberIds }` |
| `GET /api/chat/channels/:id` | conversation, members, my read position, `canManage`, `canLeave` |
| `PATCH /api/chat/channels/:id` | `{ muted }` for me; `{ name, description }` for a group's owner or an administrator |
| `GET /api/chat/channels/:id/messages` | `?before=` / `?after=` / `?limit=` (≤ 100), oldest first, with `hasMore` |
| `POST /api/chat/channels/:id/messages` | `{ body, replyToId? }` |
| `POST /api/chat/channels/:id/read` | `{ upToId }` (never past the newest message, never backwards) |
| `PUT /api/chat/channels/:id/members` | `{ userIds }` (groups) |
| `DELETE /api/chat/channels/:id/members` | leave a group |
| `PATCH` / `DELETE /api/chat/messages/:id` | edit / delete |
| `POST /api/chat/direct` | `{ userId }` → the direct conversation (created once per pair) |
| `GET /api/chat/people` | active colleagues |
| `GET /api/chat/refs?q=` | devices, customers and alarms to insert with `#` |
| `POST /api/chat/refs/resolve` | live status for chips |
| `GET /api/live/stream` | server-sent events |

## 7. Data

Migration `20261117120000_team_chat`: `ChatChannel`, `ChatMember` (role, read
position, muted), `ChatMessage` (BigInt id, reply, edited / deleted times),
`ChatMention` (seen, notified, notify status). Messages are kept until the
organization is deleted; no retention job yet.

## 8. Tests

- Unit: `tests/unit/chat/tokens.test.ts` (parsing, safe tokens, composer round trip).
- Integration: `tests/integration/chat.test.ts`: channel visibility by role and
  organization; mention resolution and server-side labels; unread, read position
  and muting; paging and replies; edit window; delete and audit; direct messages;
  groups, ownership and archiving; administrators looking into a group are not
  made members; chips across organizations; mention notifications (delay, Telegram
  before e-mail, batching, once only, quiet hours, failures); the live stream.

## 9. Not yet

- Calls (deferred by decision).
- File and photo attachments (would need storage and scanning).
- Search across messages; reactions; threads beyond single-message replies.
- Typing indicators and "seen by".
- Message retention / export policy.
