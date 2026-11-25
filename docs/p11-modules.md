# P11 — Modules per organization

Status: **design agreed** (2026-11-24). **M1, M2 and M3 built** (2026-11-25); **M4 built** (M4a–M4d, 2026-11-25).

## 1. Why

FiberOps is sold as a SaaS, but today its features are switched on for the **whole server** in `.env`
(`NMS_ENABLED`, `BILLING_ENABLED`, `CHAT_ENABLED`, `KPI_ENABLED`, `P5_*`). Every organization on a
server gets the same set. An ISP that already runs its own RADIUS and billing and only wants maps,
project plans and equipment would need a server of its own.

Data is already kept per organization and roles already decide who sees what. What is missing:

1. **Modules per organization**: the platform turns each module on or off for each organization.
2. **A platform console**: today nobody can create an organization or its first administrator after
   installation (the `PLATFORM_ADMIN` role only acts inside its own organization).
3. **Modules that stand on their own**: a few hard links between features must become optional.

Pricing is not decided yet. Modules are the building blocks; tiers, add-ons or usage-based prices can
be built from them later without code changes (§9).

## 2. The modules

| Key | Module | What it switches on (menus · areas) | Background work |
|---|---|---|---|
| `core` | **Core** (always on) | Operations overview (its module cards), staff management, audit history, account, sign-in, customers list | backups |
| `network` | **Network records & planning** | Network map, projects & plans, connections, box records, closure tracking, POP management, surveys & fieldwork, imports/exports, port reservations | reservation expiry |
| `inventory` | **Inventory & equipment** | Inventory, stock movements, reservations for jobs | — |
| `incidents` | **Incidents & SLA** | Incidents & maintenance, incident SLA targets, incident reports, department portal | SLA notification worker |
| `monitoring` | **Network monitoring (NOC)** | Network monitoring (devices, alarms, maintenance, bandwidth, customer usage, OLTs and ONTs, alerts and rules) | nms-poller, nms-notifier (alarm part) |
| `subscribers` | **Subscribers & billing** | Subscribers (RADIUS, plans, wallets, billing cycle, reports, Paystack, Telegram/WhatsApp to customers, import), connection requests, customer page `/my`, sign-up page `/join`, "service paused" page | billing-worker, FreeRADIUS |
| `chat` | **Team chat** | Team chat | nms-notifier (mention part) |
| `kpi` | **Staff KPIs** | Performance | — |
| `insights` | **Forecasting & analysis** (today "P5") | Network health (predictive), fault localization (OTDR), sales forecast (ROI) | p5 nightly jobs |
| `integrations` | **Webhooks & API** | Webhooks | webhook worker |

`core` cannot be switched off. The Telegram bot runs whenever any module that uses it is on
(monitoring alerts, chat mentions, subscribers' customer messages).

## 3. How modules work together (and alone)

Each module must work alone; together they do more. The links, and what happens when the other module
is off:

| Module | Uses, when present | When absent |
|---|---|---|
| `monitoring` | `network` to trace a port's fibre and name boxes (§25 of p7) | Alarms, ONTs and customers still work; no fibre trace |
| `monitoring` | `incidents` for "Open incident" from an alarm | The button is hidden |
| `monitoring` | `subscribers` for ONT details on the subscriber page | ONTs still matched to customers (core) |
| `subscribers` | `monitoring` for the connection check's ONT part | Check uses the PPPoE session only |
| `subscribers` | `incidents` for outage notices | Outage notices are off |
| `subscribers` | `network` for coverage on the sign-up page | Sign-up asks for the address; staff check coverage |
| `incidents` | `network` for the incident's location (asset) | **Change needed**: the asset becomes optional; an incident can point at a customer, an address or a monitored device instead (§6) |
| `kpi` | `incidents`, `network` (surveys) for its measures | Only the measures whose module is on are shown |
| `insights` | `network` (projects, closures, OTDR traces) | Not offered without `network` |
| `inventory` | `network` / `incidents` to reserve stock for a job | Stock is managed on its own |

**Customers belong to core**: every module that needs them (incidents, monitoring, subscribers, network
connections) shares one customer list. An ISP that keeps its own billing can bring customers in by CSV
or the API (`integrations`) so incidents, maps and monitoring know who is affected.

## 4. Where the switch lives

- **Data**: `Organization.modules` (a list of module keys), plus `modulesChangedAt`. Default for existing
  organizations: everything their server has switched on today (no change on upgrade).
- **Server switch stays as the master**: a module is on for an organization only if it is on for the
  server **and** for that organization. `.env` keeps working as the operator's kill switch
  (e.g. a server without access to customer routers can keep `BILLING_ENABLED=false`).
- **One helper** replaces the scattered `flags.x` checks: `hasModule(organizationId, "monitoring")`
  (cached per request). Today about 20 files read the flags; each moves to the helper.

## 5. Enforcement (so a switched-off module is really off)

| Where | What happens when the module is off |
|---|---|
| Menu and home screen | Not shown; its cards leave the overview |
| Pages and API routes | 404 "Not available on your plan" (not 403: nothing to request) |
| Background workers | Skip that organization (poller, notifier, billing worker, nightly jobs, webhook worker) |
| Public pages (`/my`, `/join`, `/paused`) | "Not available" |
| Telegram bot | Ignores that organization's customers / groups for that purpose |
| Data | **Kept**: switching a module off hides it; switching it on again brings everything back |

## 6. Changes needed for modules to stand alone

1. **Incidents without the map**: `Incident.assetId` becomes optional; an incident needs at least one
   of: asset (map), customer(s), or monitored device / port. SLA, queues and reports unchanged.
2. **Overview** shows only the cards of the organization's modules.
3. **KPI** shows only measures whose module is on.
4. **Monitoring's "Open incident"** and **subscribers' outage notices** hide when `incidents` is off.
5. **Sign-up coverage check** falls back to "we will check your address" without `network`.

## 7. Platform console (new)

For the platform operator (role `PLATFORM_ADMIN`), separate from any organization's administration:

- **Organizations**: list with modules, users, devices, ONTs, subscribers (the counts any pricing needs);
  **Add organization** (name, first administrator's e-mail, modules) — the administrator gets a sign-in
  link; **Edit modules**; **Suspend** an organization (sign-in blocked, data kept, workers skip it).
- **Audit**: every module change and organization change is recorded (who, when, from → to).
- Organization administrators see their modules (read-only) under Administration, with "ask us to add".

## 8. Team workspaces (after the modules)

Each module gets a home that makes it feel like a product of its own, and each role lands on its home:

| Role | Lands on | Module |
|---|---|---|
| NOC engineer | **NOC wall** (full-screen display mode: alarm board, device / PON health, live bandwidth, sound on critical, display-only sign-in, shift handover notes) | monitoring |
| Customer support | **Support desk** (queue + one-screen customer view: account, connection check, ONT, payments, tickets) | subscribers |
| Accounts (new role) | **Accounts desk** (today's takings, Paystack reconciliation, unmatched payments, debtors by age, daily close, export for the accounting package, refunds) | subscribers |
| Planner / field | Network map / jobs | network |
| Administrator | Operations overview | core |

The menu for each role shows its module's tools first and hides what the role never uses.

## 9. Pricing later (not decided)

Whatever is chosen can be built from modules plus counts the platform console already shows:
- **Tiers** — e.g. Starter = network + inventory; NOC = + monitoring + incidents; Full = all.
- **Base + add-ons** — core plus chosen modules.
- **Usage** — per monitored device, per ONT, or per active subscriber.
Prices and limits would be one more table; enforcement stays "module on or off" (plus optional limits).

## 10. Building it, in slices

| Slice | What | Notes |
|---|---|---|
| M1 | `Organization.modules`, `hasModule`, defaults from today's switches; move all `flags.x` checks to it; menus, routes, public pages, workers | No visible change for existing organizations |
| M2 | Platform console: organizations, add (with first administrator), modules, suspend, counts; audit | New `PLATFORM_ADMIN` screens |
| M3 | Stand-alone fixes (§6): optional incident asset, overview cards, KPI measures, hidden cross-module buttons | Migration for the incident change |
| M4 | Role homes and focused menus; NOC wall; support desk; accounts desk (new role) | One by one |

Each slice is tested with organizations that have different module sets on the same server.

## 11. Decisions (2026-11-24)

1. **Module boundaries as in §2** (inventory separate from network records; incidents separate from
   monitoring; connection requests inside subscribers).
2. **Only the platform operator switches modules on.** Later an organization can **request** a module
   from its Administration page; payment is asked for where the module is paid, and the operator (or,
   once payments are wired, the payment itself) switches it on. Until then: request → operator.
3. **New role: Accounts** — payments, wallets, billing reports, refunds and the accounts desk; no RADIUS,
   router, plan-speed or network settings. Added in M1 with its permissions; its desk in M4.

## 12. M1 as built (2026-11-25)

- `Organization.modules` (all ten by default) and `modulesChangedAt`; migration `20261127150000_org_modules`.
- `lib/modules.ts`: `hasModule` (server switch AND organization, cached 30 s; `clearModuleCache` after a change),
  `orgModules`, `orgsWithModule`, `moduleForApiPath`.
- `middleware.ts` stamps `x-fo-path` on every `/api` request (a client's own value is overwritten);
  `requireSession()` answers 404 "not part of your organization's plan" when the path's module is off.
  The billing, monitoring, chat, KPI, request and webhook guards also check their module directly.
- Public pages: `/join`, `/my` and their APIs, the Paystack webhook, the usage link (monitoring) and the
  "Pay" button on `/paused` need the module. The Telegram bot only links and answers customers of
  organizations with subscribers.
- Menus and screens follow the organization's modules; without `network` the map data is not loaded.
- Workers skip organizations without the module: billing cycle, RADIUS actions, notices, digests, Paystack
  reconciliation, paid requests, outage notices (subscribers + incidents), poller and ONT cycle, alert
  planning, chat mentions, SLA notifications (incidents), P5 jobs (insights + network), webhooks.
- **Accounts role** (`ACCOUNTS`): sees subscribers; records payments, assigns unmatched Paystack payments,
  gives a customer a Paystack account or link; wallet adjustments and refunds; revenue reports. Cannot add
  or change subscribers, plans, RADIUS routers or billing settings. Customer Support keeps payments but not
  adjustments or reports (unchanged).

## 13. M2 as built (2026-11-25)

- **Platform operator**: role `PLATFORM_ADMIN`, given only from the server: `npm run platform-admin -- <email>`
  (no argument lists them). The account stays in its own organization and keeps administrator rights there.
- **Platform console** (menu "Platform console", operator only; `/api/platform/organizations`):
  organizations with modules, administrators and counts (active staff, monitored devices, ONTs,
  subscribers not terminated, customers); recent platform changes.
- **Add organization**: name, first administrator's name and e-mail, modules. The administrator gets a
  16-character one-time password, shown once to the operator (no e-mail needed); they choose their own at
  first sign-in. E-mails are unique across the server.
- **Edit**: rename, switch modules (confirmation when switching off).
- **Suspend / resume** (`Organization.suspendedAt`, `suspendedReason`): sign-in refused after the password
  check ("access is paused"), open sessions end, every module is off (APIs, public pages, Paystack
  webhook, Telegram) and workers skip it (`moduleWhere()` adds `suspendedAt: null`). Data is kept. The
  operator cannot suspend their own organization.
- **Audit**: `PLATFORM_ORGANIZATION_CREATED`, `PLATFORM_MODULES_CHANGED`, `PLATFORM_ORGANIZATION_RENAMED`,
  `PLATFORM_ORGANIZATION_SUSPENDED`, `PLATFORM_ORGANIZATION_RESUMED`, `PLATFORM_OPERATOR_PROMOTED`, recorded in
  the target organization's history with the operator as actor.
- **Your plan**: organization administrators see their modules on Staff management (read-only, "ask your
  FiberOps provider"). Requesting and paying for a module comes later (§11.2).

## 14. M3 as built (2026-11-25)

- **Incidents without the map**: `Incident.assetId` is optional and a new optional `deviceId` points at a
  monitored device (migration `20261128120000_incident_without_asset`). Opening an incident needs at
  least one of asset, device or affected customer(s); the region is asked for only when regions exist.
  Lists and labels use `lib/incident-ref.ts` (asset code, else device name, else customer account).
  The incident form offers monitored devices when the organization has monitoring.
- **From an alarm**: "Open incident" now attaches the device itself, so it works without a site or fibre
  records; it is hidden when the organization has no incidents module.
- **Overview**: incident cards need `incidents`; fieldwork cards and the map/survey shortcuts need
  `network`.
- **KPIs**: each measure belongs to a module (`metricModule`: alarms → monitoring; surveys, reviews,
  inspections, project punch items and stages → network; the rest → incidents); only measures of the
  organization's modules are shown and scored.
- **Outage notices** (settings and sending) need `incidents` as well as `subscribers`.
- **Connection check**: the ONT part needs `monitoring`, the "known fault in your area" part `incidents`;
  otherwise it uses the PPPoE session only.
- **Sign-up page without network records**: no coverage figure; the customer is told staff will check
  the address, and the request is saved with coverage unknown.
- **Forecasting screens** (health, OTDR faults, ROI) need `network` as well as `insights`.

## 15. M4a as built (2026-11-25): role homes and the NOC wall

- **Role homes** (`roleHome` in app/map-workspace.tsx): NOC engineer → NOC wall; Customer Support and
  Accounts → Subscribers (Support falls back to Incidents); Engineer → Department portal (their jobs);
  Planner, Field supervisor (and Engineer without incidents) → Network map; administrators → overview.
  Each falls back to the overview when the module is off.
- **Accounts menu**: overview, Subscribers, team chat, performance and audit history only.
- **NOC wall** (menu "NOC wall", monitoring module; `GET /api/nms/wall`): counts (critical, major,
  minor/warning, devices down, ONTs offline, weak light ≤ −27 dBm), alarm board (suppressed alarms left
  out), devices not up, PON health per OLT port, busiest ports now (latest rate against port speed),
  handover notes. Refreshes every 15 s; full-screen button; "Sound" beeps when a new critical alarm
  appears (setting kept in the browser).
- **Shift handover notes** (`NmsHandoverNote`, migration `20261128150000_nms_handover`;
  `/api/nms/handover`): NOC engineers and administrators write, everyone with monitoring reads; audited.
- **Still to do in M4**: support desk (M4c), accounts desk (M4d).

## 16. M4b as built (2026-11-25): wall displays

Display-only access for a TV is a **link**, not an account (`NmsWallDisplay`, migration
`20261128180000_nms_wall_display`):
- Administrators create one under NOC wall → Wall displays (name, e.g. "NOC room TV"); the link
  `/wall/<secret>` is shown once. Only the SHA-256 of the secret is stored. At most 20 per organization.
- The TV opens the link: it shows the NOC wall read-only (no handover writing, no management panel),
  refreshing every 15 s, with full screen and sound. There is no session, so no other screen or API is
  reachable from it; `GET /api/wall-display/<secret>` is rate-limited (30 a minute).
- It stops when withdrawn, when the organization loses `monitoring`, or when it is suspended.
- "Last seen" shows whether the TV is still showing it. Creating and withdrawing are audited.

## 17. M4c as built (2026-11-25): support desk

- Menu "Support desk" (subscribers module; Customer Support and administrators) and Customer
  Support's home.
- **Left**: find a customer by name, account, phone or PPPoE user name (the customer search now also
  matches user names); the open requests, those needing a reply first (refreshed every 30 s).
- **Right, one customer** (`GET /api/billing/desk/customers/:id`): the connection check exactly as the
  customer sees it ("Check again"); services with plan, status, paid-until and whether online now (IP,
  since); the ONT (monitoring module); open incidents they are attached to (incidents module); the wallet
  with record payment / adjust / Paystack / contact / view as customer (same rights as Subscribers);
  their requests, opening the reply thread in place.
- Nothing new is stored; it reads what Subscribers, tickets, monitoring and incidents already keep.

## 18. M4d as built (2026-11-25): accounts desk

Menu "Accounts desk" (subscribers module; Accounts and administrators) and the Accounts role's home.
- **Takings** for a local day (default today; `GET /api/billing/accounts?day=`): total and by method, each
  payment with customer, reference and who recorded it ("Paystack / automatic" when nobody did); the
  day's refunds.
- **Daily close** (`BillingDayClose`, migration `20261128210000_billing_day_close`;
  `POST /api/billing/accounts/close`): confirms a day's totals by method, with a note (e.g. where the cash
  was banked). Today or earlier; closing again replaces the earlier close. If payments for a closed day
  change afterwards, the desk says so. Audited.
- **Paystack**: the existing panel (status, unmatched payments to assign to a customer).
- **Debtors by age**: customers whose service is in grace or suspended and who owe for it after their
  wallet (same rule as the monthly report), by days since their paid period ended: 0–30, 31–60, 61–90,
  90+.
- **Export** (`GET /api/billing/accounts/export?from=&to=`, at most a year): every ledger entry as CSV
  (entry, local date and time, account, customer, type, method, reference, amount in naira,
  description) for Excel, QuickBooks, Sage and the like. Cells cannot start a spreadsheet formula.
- **Customer wallet**: find a customer and record a payment, adjustment or **refund** (new "Refund…" on
  every wallet for Accounts and administrators: money paid back leaves the wallet, kind REFUND).
