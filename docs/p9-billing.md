# P9 — Subscriber management: RADIUS, prepaid billing, automatic suspension

**Status:** B1–B6 built (2026-11-24): see §12–19.
**Decided:** PPPoE for home and small-business customers, static IP for enterprise links;
FreeRADIUS reading this app's database; Paystack; prepaid monthly.
**Goal:** a customer pays → service is on within seconds; their paid-up date passes (plus
grace) → service is suspended; they pay → it comes back. No staff action in the normal path.

## 1. How it fits together

```
 Customer ONT/router ──PPPoE──► MikroTik (NAS) ──RADIUS 1812/1813──► FreeRADIUS (container)
                                     ▲                                   │ SQL (read views, write accounting)
                     Disconnect/CoA  │ 3799 (RFC 5176)                    ▼
                                     └──────────── billing-worker ◄── PostgreSQL (this app)
                                                    ▲                    ▲
 Paystack ──webhook (signed)──► app /api/billing/paystack ──────────────┘
 Customer ──► /my (self-service: balance, pay, usage, receipts)
 Enterprise static IP: suspension by RouterOS REST (address list), no PPPoE.
```

- **FreeRADIUS 3.2** runs as a new Compose service (`radius`). It reads subscribers from
  **views** in a separate `radius` schema (`radcheck`, `radreply`, `radusergroup`,
  `radgroupreply`, `nas`) and writes `radacct` / `radpostauth`, using its own database role
  that can do nothing else. The app never depends on FreeRADIUS internals; FreeRADIUS never
  sees billing tables.
- **billing-worker** (plain script, like `nms-poller`; no Redis): renewals, grace, suspension,
  reconnection, reminders, Paystack reconciliation, accounting roll-up.
- **Why not a RADIUS server inside the app:** FreeRADIUS is the proven choice for live
  subscribers (MS-CHAPv2, accounting, NAS quirks, thousands of logins after a power cut).

## 2. Subscribers and plans

- **Plan:** name, download / upload speed (sent as `Mikrotik-Rate-Limit`, with optional burst),
  monthly price in kobo, VAT (7.5 % by default, included or added), optional data cap
  (fair use; later), visible on the customer page or not.
- **Subscription** (one per service; a customer may have several): customer, plan, access
  type (PPPoE / STATIC), PPPoE username, password hash, static IP / framed route for
  enterprise, NAS, status, `paidUntil`, grace days, **never suspend** flag (VIPs, staff,
  government links), notes.
- **Status:** `PENDING` (created, not paid) → `ACTIVE` → `GRACE` (past `paidUntil`, still
  connected) → `SUSPENDED` → `TERMINATED`. Every change is an event (who/what, why) and audited.
- **PPPoE passwords:** stored as an **NT hash** for MS-CHAPv2 (set the MikroTik PPP profile to
  `mschap2`); PAP is refused, so no clear-text password is kept. Staff can reset a password and
  read it once.

## 3. What RADIUS answers

| Subscription | Answer | Effect on the router |
|---|---|---|
| ACTIVE / GRACE | Accept, plan rate limit, static IP or pool | Full service |
| SUSPENDED | Accept into the **walled garden**: address list `fo-suspended`, low rate | Only DNS, the payment page and Paystack reachable; web requests redirected to `/my` ("your service is paused — pay to continue") |
| PENDING / TERMINATED / unknown / wrong password | Reject | No session |

The walled garden is kinder than a hard reject: the customer sees why and pays from the
same connection. (A hard reject is a setting.)

**Changing a live session:** on any status or plan change the worker sends a RADIUS
**Disconnect-Request** to the NAS for the subscriber's open sessions (found in accounting);
the router drops them and the customer's router re-dials within seconds and gets the new
answer. CoA (change rate without dropping) is used for plan changes when the NAS accepts it.
**Static IP:** the worker adds/removes the address in the `fo-suspended` address list over
the RouterOS v7 REST API (a dedicated read/write API user limited to that list).

## 4. Prepaid billing

- **Wallet per customer** (ledger in kobo: payments in, renewals out; never edited, only
  appended; balance = sum). Receipts and statements are printable (save as PDF).
- **Renewal:** on `paidUntil`, if the wallet covers the plan price, it is charged and
  `paidUntil` moves on one month (calendar month, same day; 31st → last day). Otherwise →
  `GRACE` until `paidUntil + grace days` (default 2) → `SUSPENDED`.
- **Payment arrives** → wallet credited → any due renewals run → if the subscription is now
  paid up it becomes `ACTIVE` and is reconnected at once. Paying several months ahead is
  simply a larger balance.
- **Pro-rata, plan changes:** upgrade now (difference charged pro-rata), downgrade at the next
  renewal.
- **Reminders:** 5 days and 1 day before `paidUntil`, on entering grace, on suspension, on
  reconnection (email and Telegram now; SMS through a Nigerian SMS gateway such as Termii
  once chosen; WhatsApp-ready).

## 5. Paystack

- **Pay from the customer page** (Paystack checkout with the subscription in the metadata),
  and a **dedicated virtual account** per customer (bank transfer at any time, matched
  automatically — no reference to type).
- **Webhook** `/api/billing/paystack`: signature checked (HMAC-SHA512 with the secret key),
  source IPs checked, idempotent on the Paystack reference (a repeat is ignored), amount and
  currency checked against Paystack's verify API before crediting.
- **Reconciliation** every 15 minutes: pending and recent transactions verified with
  Paystack, so a missed webhook still credits the wallet. Daily settlement report.
- Keys: entered in the app per organization (stored encrypted), not in `.env` — see §16.

## 6. Safeguards (what "zero human effort" must not break)

- **Dry run first:** the first billing cycle runs in report-only mode — it lists who *would*
  be suspended or renewed and sends nothing to routers — until an administrator switches it on.
- **Circuit breaker:** if one run would suspend more than a set share of subscribers (default
  5 %), it stops, suspends nobody and alerts the admins (a gateway outage or a bug must never
  cut off the whole network).
- **Suspension hours:** suspensions only between set hours (default 09:00–19:00 Lagos time,
  not on Sundays/public holidays if chosen), so customers can pay and someone can answer.
  Reconnection happens at any hour.
- **Never-suspend** flag; **promise-to-pay** extension (staff give N days, audited).
- **Payment always wins:** a payment that lands while a suspension is being sent is applied
  after it and reconnects.
- Everything audited; staff can see every automatic action and its reason.

## 7. Staff screens

Billing workspace: subscribers (search, status, paid-until, balance, online now / last seen,
data used), plans, payments, arrears and upcoming renewals, suspensions today, collections,
MRR and churn, CSV exports, manual payment (cash / transfer received at the office, with a
second person to approve above a set amount), adjustments with a reason. The customer page
in Box records gains a **Service** tab. NMS customer usage (§23) uses the RADIUS accounting
for PPPoE customers automatically.

## 8. Customer page `/my`

Sign in with account number + one-time code (SMS/email). Shows plan, status, paid until,
balance, Pay now, bank details of their virtual account, receipts, data usage, and the
"service paused" page for the walled garden. Mobile first.

## 9. Slices

| Slice | Delivers | Needs from you |
|---|---|---|
| B1 | Plans, subscriptions, PPPoE accounts (NT hash), NAS list; FreeRADIUS container on the app's database (views, own role); accounting stored; online-now; staff screens to add/edit; lab test with one test PPPoE user on a MikroTik | A MikroTik to test on (RADIUS client set up — I'll give the exact commands); your plans and prices |
| B2 | Disconnect / CoA to MikroTik, walled garden (address list + redirect), static-IP suspension via RouterOS REST | `/radius incoming` enabled on the NAS; a RouterOS API user for static-IP routers |
| B3 | Wallet ledger, renewals, grace, suspension engine with dry run, circuit breaker and suspension hours; reminders | Grace days, suspension hours, reminder channels |
| B4 | Paystack: checkout, dedicated virtual accounts, webhook, reconciliation, receipts → automatic reconnection | Paystack **test** keys (you add them to `.env`), then live keys |
| B5 | Customer page `/my`, staff billing dashboards and exports | SMS gateway account (e.g. Termii) for one-time codes and reminders |
| B6 | Import existing subscribers (CSV: account, PPPoE username, plan, paid-until), parallel run beside the current system, cut-over checklist | Export from the current system / MikroTik `/ppp secret` list |

## 10. Hosting dependency

RADIUS must be reachable by every NAS (UDP 1812/1813) and the worker must reach every NAS
(UDP 3799, and HTTPS for static IP). If the app runs on a VPS outside your network, the NAS
talk to it over a WireGuard tunnel (MikroTik v7 supports it natively). This is the N7
hosting decision; B1–B3 can be built and tested on the local setup before it is made.

## 11. Before go-live

Parallel run for one billing cycle in dry-run mode against real subscribers; compare with the
current system's list; test power-cut recovery (every router re-dialling at once); test a
Paystack webhook outage (reconciliation must catch up); back-ups of the ledger; a written
runbook for "RADIUS is down" (MikroTik can fall back to local PPP secrets for a short time).

## 12. B1 as built (2026-11-24)

**Behind `BILLING_ENABLED`.** Navigation: **Subscribers** (administrators, Customer Support, NOC).

- **Data** (migration `20261124120000_billing_radius`): `BillingPlan`, `RadiusNas`, `Subscription`,
  `SubscriptionEvent`; schema `radius` with the views `radcheck`, `radreply`, `nas` (and empty
  group views) and FreeRADIUS's own `radacct`, `radpostauth`, `nasreload`. The views must be
  dropped and recreated if a later migration changes the columns they read.
- **What RADIUS answers** (views): ACTIVE / GRACE → `NT-Password` (as `0x…`), `Simultaneous-Use := 1`,
  `Mikrotik-Rate-Limit := "<up>k/<down>k"`, `Framed-IP-Address` if fixed, `Acct-Interim-Interval := 300`.
  SUSPENDED → same login, plus `Mikrotik-Address-List := fo-suspended` and `512k/512k`.
  PENDING / TERMINATED / no password → `Auth-Type := Reject`.
- **FreeRADIUS** (`docker/freeradius/`): image `fiberops-radius:local` built from
  `freeradius/freeradius-server:3.2.3`; the config is copied in (FreeRADIUS refuses
  world-writable config); site allows **MS-CHAPv2, and PAP checked against the same hash** (§19); routers come only from the `nas` view
  (the image's default localhost client with secret `testing123` is removed). Compose profile
  `billing`: `radius-setup` (creates the role) then `radius` (UDP 1812/1813).
- **Database role** `radius` (`npm run radius-db-role`, needs `RADIUS_DB_PASSWORD`): search path
  `radius`; SELECT on the views; SELECT/INSERT/UPDATE on `radacct`, `nasreload`; INSERT on
  `radpostauth`; no access to `public` tables (checked: reading `Subscription` is refused).
- **Passwords:** generated (10 characters, no look-alikes) or given; shown once; only the NT hash
  (MD4 of UTF-16LE, `lib/billing/nt-hash.ts`, RFC 1320 test vectors) is stored.
- **Staff screen:** subscribers with status tiles, search, online now (open accounting session)
  and data this month; add subscriber (pick or create the customer, plan, PPPoE or static IP,
  router, start active or awaiting payment, paid-until, never-suspend); subscriber page with
  activate / suspend / plan / paid-until / new password / terminate (with reason), sessions,
  login attempts, history. Plans (administrators). RADIUS routers (administrators) with the
  MikroTik commands shown with the secret once.
- **API:** `/api/billing/plans[/:id]`, `/api/billing/nas[/:id]`, `/api/billing/customers`,
  `/api/billing/subscriptions[/:id]`, `/api/billing/subscriptions/:id/password`. Audited
  (`BILLING_PLAN_SAVED`, `RADIUS_NAS_SAVED`, `SUBSCRIPTION_CREATED/CHANGED/PASSWORD_RESET`).
- **Superseded by B2 (§13):** changes now reach the router at once; previously at the next login.

**Tested:** unit (MD4/NT hash), integration (`tests/integration/billing-b1.test.ts`: permissions,
uniqueness, hash only, what the views tell RADIUS per status, sessions and usage, isolation),
and a lab with the real FreeRADIUS image against a fresh database: MS-CHAPv2 accept with rate
limit and fixed IP; wrong password, pending, unknown user and PAP rejected; suspended accepted
into `fo-suspended`; wrong router secret ignored; accounting start / interim / stop recorded;
a second login during an open session refused; login allowed again after stop.

### Connecting a MikroTik (lab or live)

1. Settings: `BILLING_ENABLED=true`, `RADIUS_DB_PASSWORD=<16+ random characters>` in `.env`.
2. `docker compose --profile billing up -d --build radius` (runs `radius-setup` first).
3. In the app: **Subscribers → RADIUS routers → Add router** (the address the MikroTik sends
   from, a generated secret). Restart the `radius` service so it loads the router.
4. On the MikroTik (shown in the app with the secret):
   ```
   /radius add service=ppp address=<RADIUS server IP> secret=<secret> src-address=<router IP> timeout=3s
   /radius incoming set accept=yes port=3799
   /ppp aaa set use-radius=yes accounting=yes interim-update=5m
   /interface pppoe-server server print     # check only: authentication must include mschap2 (default does)
   ```
   **Do not change the PPPoE server settings on a live router** (e.g. `authentication=mschap2`):
   it can restart the server and drop every active session, and PAP/CHAP-only CPEs would no
   longer connect. Existing local `/ppp secret` entries keep working alongside RADIUS (MikroTik
   checks local secrets first), so existing customers are not affected while you test with one
   RADIUS user. See §15 for the safe rollout on a router with live customers.
5. **Plans → Add plan**, then **Subscribers → Add subscriber** for a test account; put its user
   name and password into a test ONT/router and connect. It appears as online within seconds.

## 13. B2 as built (2026-11-24): telling the routers

- **Queue** `RadiusAction` (migration `20261124160000_billing_radius_actions`): written in the same
  transaction as the change, tried at once by the request (≈3 s at most), then by
  **billing-worker** (`npm run billing-worker`, Compose profile `billing`) at 10 s, 30 s, 1 min,
  5 min, 15 min; then `FAILED`. A newer change replaces older pending actions of the same kind.
  Each outcome is shown on the subscriber page and kept in its history ("Router: …").
- **What is sent** (`lib/billing/enforce.ts` `actionsFor`, unit-tested):
  - PPPoE, answer changes (live ↔ suspended ↔ pending/terminated, or the fixed IP) → **Disconnect-Request**
    for each open session (User-Name, Acct-Session-Id, Framed-IP-Address); the router re-dials and
    RADIUS gives the new answer. ACTIVE ↔ GRACE sends nothing (same answer).
  - PPPoE, plan change on a live session → **CoA-Request** with the new `Mikrotik-Rate-Limit`; if the
    router refuses, a disconnect instead. A plan's speed change queues this for its online subscribers.
  - Router answers "session not found" (Error-Cause 503) → our accounting record is closed (so
    online status and the one-session rule stay right).
  - Static IP → the address is added to / removed from `fo-suspended` over the **RouterOS v7 REST
    API** (per-router API address, user, encrypted password, optional self-signed certificate).
  - Offline subscriber → nothing to send; the new answer applies at the next login.
- **Packets** (`lib/billing/radius-packet.ts`, `coa.ts`): RFC 5176 request authenticator, response
  authenticator checked, MikroTik vendor attribute 14988/8, Error-Cause decoded. Cross-checked against
  FreeRADIUS acting as the router: Disconnect-ACK, CoA-ACK with `Mikrotik-Rate-Limit = "15000k/15000k"`
  decoded, Disconnect-NAK with Error-Cause 503 read, wrong secret silently dropped.
- **Walled garden**: the per-router **Setup** in the app gives the MikroTik script — DNS and the app
  allowed for `fo-suspended`, everything else dropped, plain-HTTP web redirected through the
  router's proxy to **`/paused/<organization>`** (public, no personal data, says payment restores
  service automatically; support phone / e-mail set under Billing cycle → **Support contact**,
  stored as organization settings `supportPhone`, `supportEmail`). HTTPS cannot be redirected (it simply fails). Rules are placed at the top:
  review them against the existing firewall before pasting.
- **Staff**: subscriber page shows what the router was told and answered; **Disconnect now**
  (support, administrators, NOC); routers have API login + **Test** (identity and RouterOS version).
- **Plans entered** (dev database, 2026-11-24): Net Starter 15M ₦13,750 · Net Plus 25M ₦22,800 ·
  Net Power 35M ₦27,900 · Net Power Plus 50M ₦33,900 · Net Elite 100M ₦56,400 · Net Max 155M
  ₦75,000 · Net Pro 200M ₦86,000 · Net Turbo 300M ₦98,400 — symmetric, VAT included (to confirm).
  Speeds use MikroTik units (1 Mb/s = 1000 kb/s).

**Tested:** unit (packets, the action rules), integration against a fake MikroTik (UDP listener
checking our authenticators, REST API): disconnect on suspension, nothing when offline, CoA on plan
change with fallback to disconnect, plan speed change via the worker, stale session closed on 503,
silent router retried then FAILED after 6 tries, static IP blocked/unblocked, API password never
returned and stored encrypted. **Still to do on real hardware:** one MikroTik with
`/radius incoming set accept=yes` (disconnect and CoA), and the walled-garden script.

## 14. B3 as built (2026-11-24): wallet, renewals, grace, suspension

**Settings** (Subscribers → Billing cycle; administrators; stored in organization settings `billing`):
mode **DRY_RUN** (default) or **LIVE** (switching to live must be confirmed by typing LIVE; audited
`BILLING_MODE_CHANGED`), grace days **2**, suspension hours **09:00–19:00** Lagos time
(`P5_TIME_ZONE`), suspension days (all by default; untick Sunday to skip it), circuit breaker
**> 5 % and > 10** suspensions in one run, reminders **5 and 1** days before.

- **Wallet** (`LedgerEntry`, migration `20261124200000_billing_ledger`): append-only, in kobo;
  payments +, renewals −, adjustments ±; balance = sum. One entry per payment reference: the same
  reference, customer and amount again is ignored (resent webhook, double click); different → refused.
  Changes for a customer are serialized with a row lock on the customer.
- **Cycle** (`lib/billing/cycle.ts`, pure, unit-tested; `lib/billing/run.ts` carries it out):
  - due + wallet covers the monthly charge → **renew** one calendar month (local time; the 31st →
    last day of the month). Live or in grace → continues from the paid-up date (no gap, no double
    charge); suspended or never active → starts now (no charge for days without service). Several
    months if several are due; services share the wallet, oldest due first.
  - due + not covered → **grace** until paid-up + grace days → **suspend**, only inside suspension
    hours (outside: stays in grace, "waiting for hours"), never for never-suspend services.
  - paid-up date moved forward by staff → reactivated.
  - each status change queues the router actions of B2 (disconnect / static IP).
- **Runs** (`BillingRun`): billing-worker every `BILLING_RUN_MINUTES` (5) in live mode, hourly in dry
  run; empty scheduled runs are not kept; **Run now** for administrators; after every payment or
  credit for that customer at once (and the reconnection is sent at once). Dry run records the report
  and changes nothing. Live runs are planned for all customers, then carried out customer by customer
  inside the lock, re-planned there so a payment arriving meanwhile is never missed or counted twice.
- **Circuit breaker**: a run that would suspend more than both limits suspends **nobody** (renewals and
  reactivations still happen), is flagged in the report and audited (`BILLING_BREAKER_TRIPPED`):
  a payment outage or a mistake must never cut off a large part of the network.
- **Payments at the office** (Customer Support, administrators): cash / transfer / POS / other, with a
  reference (generated if left out); above **₦100,000** only administrators. **Adjustments** (credit,
  debit, opening balance, refund) with a reason: administrators. Audited.
- **Notices** (`BillingNotice`): due in 5 days / tomorrow (only when the wallet will not cover the
  renewal), grace, suspended, back on, receipt — once per service, kind and paid-up date. E-mailed
  by billing-worker to customers with an e-mail address (new field) when SMTP is set; otherwise kept
  as "not sent" with the reason, visible on the subscriber page. SMS: B5.
- **Screens**: Billing cycle tab (mode, settings, Run now, run reports with each item — "would be" in
  dry run); wallet on the subscriber page (balance, record payment, adjust, statement, messages);
  wallet column in the subscriber list; e-mail on new customers.

**Tested:** unit (`cycle.test.ts`: months and the 31st, suspension hours and days, VAT, renew / grace /
suspend / wait / never-suspend, reactivation from now, shared wallet, several months, reminders,
breaker limits) and integration (`billing-b3.test.ts`: dry run changes nothing; live needs confirmation
by an administrator; grace with notice; payment renews continuously, once per reference; ₦100,000
limit; suspension only inside hours, router told; credit reconnects from now; never-suspend; breaker
stops 12 suspensions and is audited; notices e-mailed or marked not reachable; organizations apart).

## 15. Adding a live MikroTik safely (2026-11-24)

For a router that already serves PPPoE customers from local `/ppp secret` entries:

1. **Back up first**: `/export file=before-radius` and `/system backup save name=before-radius`;
   note `/ppp active print count-only` (sessions now). Prefer a quiet hour anyway.
2. **Check, do not change** `/interface pppoe-server server print`: `authentication` must include
   `mschap2` (the default list does). Changing the server can drop every session.
3. Add RADIUS (`/radius add service=ppp …`), `/radius incoming set accept=yes`, and
   `/ppp aaa set use-radius=yes`. None of these disconnects anyone. Local secrets are still checked
   first, so every existing customer logs in exactly as before; RADIUS is asked only for user
   names that are not local.
4. **Test with a new account that is not in `/ppp secret`** (Subscribers → Add subscriber) on a
   spare ONT: it should connect, show online in the app, and Suspend / Activate / Disconnect now
   should act within seconds. Compare `/ppp active print count-only` with step 1.
5. Walled garden (Setup → 2): its rules only match addresses in `fo-suspended`, which holds only
   suspended RADIUS subscribers; review the rules against your firewall before pasting.
6. **Undo** at any time: `/ppp aaa set use-radius=no` (RADIUS accounts stop; local customers are
   unaffected), or `/import before-radius.rsc` / restore the backup.

Moving existing customers to RADIUS (B6) happens one at a time: create the subscriber in the app
with the same user name and password, then remove that local secret; a user name that exists in
both places keeps using the local one until the local secret is removed.

## 16. B4 as built (2026-11-25): Paystack

- **Set-up** (Subscribers → Billing cycle → Paystack; administrators): paste the secret key
  (`sk_test_…` first, `sk_live_…` at go-live). It is checked with Paystack before it is saved,
  stored **encrypted** in organization settings (one Paystack account per organization — each ISP
  on the platform has its own), and never shown again (only `sk_test_…ABCD`). Choose the bank for
  customer accounts (Wema, Titan; "test bank" with a test key). Paste the **webhook URL** shown
  (`/api/billing/paystack/<organization>`) into Paystack → Settings → API Keys & Webhooks; it must be
  reachable from the internet (hosting, N7). Optional: accept notices only from Paystack's addresses.
- **Customers pay** (customer's wallet; needs their e-mail, as Paystack does):
  - **Create bank account**: a dedicated account number at Paystack; any transfer to it is credited
    to that customer automatically (matched by their Paystack customer code).
  - **Payment link**: Paystack checkout for what they owe (one renewal minus the wallet), to send by
    WhatsApp, SMS or e-mail; the customer id travels in the payment's metadata.
- **Crediting** (`lib/billing/paystack-credit.ts`, one path for webhook and reconciliation):
  signature checked (HMAC-SHA512 with the secret key) → payment **confirmed with Paystack's verify
  API** (its amount and status decide, never the webhook body) → NGN, success → matched (metadata,
  else dedicated account) → credited **once** (ledger reference `PSTK-<paystack reference>`) → the
  billing cycle runs for the customer at once: due services renew and suspended ones reconnect.
  Failed payments are not credited; unknown payers are kept as **unmatched** for staff to assign
  (once). Temporary failures answer 500 so Paystack retries.
- **Reconciliation**: billing-worker every 15 minutes lists Paystack's successful payments of the
  last 2 days and credits any not yet credited (missed or late webhooks).
- **Dedicated account assigned later** (some banks): the `dedicatedaccount.assign.success` webhook
  fills the account number in.

**Tested** (`billing-b4.test.ts`, fake Paystack API): key permissions, format, refused key, stored
encrypted and never returned; dedicated account; payment link for the amount owed; unsigned
webhook refused; signed webhook confirmed with Paystack (inflated body amount ignored), credited
once, suspended service renewed from now and reconnected; failed payment not credited; transfer
to the dedicated account credited to its customer; unknown payer kept and assigned once; missed
webhook credited by reconciliation, not twice; other organization's address refuses.

**Needs from you:** a Paystack **test** secret key (enter it in the app), and — for dedicated bank
accounts — Paystack must enable "Dedicated Virtual Accounts" on your business. Webhooks need the
app reachable from the internet (hosting).

## 17. B5 as built (2026-11-25): WhatsApp and the customer page

SMS was replaced by **WhatsApp** (your choice). E-mail remains the fallback.

- **WhatsApp set-up** (Subscribers → Billing cycle → WhatsApp; administrators): your own WhatsApp
  Business number through **Meta's Cloud API** (phone number ID + permanent token) or **Twilio**
  (account SID, auth token, WhatsApp number). Tokens stored encrypted, never shown again. Business
  messages must use templates approved by WhatsApp; create these four and enter their names
  (Meta) or content SIDs (Twilio):

  | Template | Used for | Variables |
  |---|---|---|
  | reminder | due in 5 days, due tomorrow, grace | {{1}} first name · {{2}} plan · {{3}} paid-up date · {{4}} amount to pay · {{5}} how to pay |
  | suspended | service paused | {{1}} first name · {{2}} plan · {{3}} amount · {{4}} how to pay |
  | receipt | renewed, back on | {{1}} first name · {{2}} amount · {{3}} plan · {{4}} paid up to · {{5}} wallet balance |
  | code | sign-in code | {{1}} code — Meta: an **authentication** template (copy-code button) |

  "How to pay" = the customer's own Paystack account number and their page (`APP_URL/my/<org>`).
  **Save and test** sends a sample receipt to a number you give.
- **Consent**: WhatsApp's rules require it. `Customer.whatsappOptIn` (default **no**): staff tick
  "Agreed to WhatsApp messages" when signing a customer up or under **Edit contact** on the wallet
  (with how they agreed; audited); customers change it themselves on their page (audited).
  Notices go by WhatsApp only to customers who agreed, else e-mail; otherwise "not sent" with the
  reasons (e.g. "no WhatsApp consent; no e-mail address").
- **Customer page** `/my/<organization>` (public, not indexed): sign in with the **account number** and
  a **6-digit code** sent by WhatsApp (code template; the customer asked for it) or e-mail. Codes last
  10 minutes, 5 tries, only the hash is kept; at most 3 codes per account per 15 minutes; the answer
  is the same whether or not the account exists; rate-limited per address. Session: separate cookie
  `fo_customer` signed with its own key derived from `SESSION_SECRET`, 14 days, valid for that
  organization only; **Sign out on every device** ends all sessions.
  Shows: wallet and what to pay for next month; **Pay online** (Paystack checkout for any amount,
  needs their e-mail); **their own bank account number** (or a button to get one); each service with
  plan, speed, price, status, paid-up date, online now and login; data used per month (6 months);
  payments and renewals with **printable receipts** (VAT shown for renewals); e-mail and WhatsApp
  preferences.
- The **"service paused"** page has a **Sign in to pay** button to the customer page.
- billing-worker needs `APP_URL` for the link in messages.

**Tested:** unit (Nigerian numbers → +234…, template variables, how-to-pay, readiness) and integration
(`billing-b5.test.ts`, Meta API intercepted): set-up permissions, token encrypted and hidden, test
message; same answer for unknown accounts; code by WhatsApp with the copy-code button, only its hash
stored; wrong code refused, right code signs in once, for that organization only; 5 tries per code,
3 codes per 15 minutes; the customer's own figures; online payment refused when Paystack is not set
up; preferences saved and audited; sign out everywhere invalidates old cookies; reminder sent by
WhatsApp to the consenting customer, the other marked with the reasons.

## 18. Customer page, part 2 (2026-11-24): self-service

The customer page now has four tabs — **Overview**, **Usage & speed**, **Support**, **Payments** —
and staff can open any customer's page read-only (**View as customer**).

- **Staff preview**: on a subscriber's wallet (and on a support request), *View as customer* opens
  the customer page as that customer sees it, for 1 hour, in the staff member's own browser
  (support, NOC, administrators; audited `CUSTOMER_PAGE_PREVIEWED`). Paying, changing settings,
  changing plan and opening or answering requests are refused in a preview.
- **Subscription progress** (Overview): "Day X of 30", days left and the renewal date; green, amber
  in the last 5 days, red at 2 days or less. The period starts at the last renewal ending on the
  paid-up date (otherwise one calendar month before it).
- **Outage notice**: an open incident with the customer attached (e.g. opened from a port-down
  alarm's fibre impact, P7 §25) shows "We know about a problem affecting your service" with its
  status, so the customer does not need to report it.
- **Change plan** (Overview): pick a plan, see what it does, confirm (`lib/billing/plan-change.ts`):
  - upgrade of a live, paid-up service → **now**; the wallet pays the price difference for the
    days left in the month (pro rata, recorded as a renewal "Upgrade A → B for N days"); the router
    gets the new speed in place (CoA). If the wallet is short, the customer is told how much to pay.
  - downgrade → **at the next renewal** (`Subscription.pendingPlanId`); the billing cycle switches
    the plan and charges the new price then (and changes the speed in place if still live).
    Choosing the current plan again cancels it.
  - a service that is not live → changes now, free; the next renewal charges the new price.
- **Live traffic** (Usage): the open session (since, address, data so far) every 5 seconds; the
  current speed from the router's `<pppoe-user>` queue when the router has a RouterOS API login
  (RADIUS routers → Setup → 3), otherwise the session's average; bars against the plan speed.
- **Speed test** (Usage): latency (5 pings), download (10 MB, 25 MB on plans ≥ 100 Mb/s) and upload
  (4–10 MB) **between the customer and this server** — meaningful when the server sits on the
  network (PoP). Signed-in customers only, 12 test requests per 10 minutes per address.
- **Usage log** (Usage): the last 30 sessions (connected, duration, data, how it ended, address)
  and data per month.
- **Support** (Support tab): requests by category (no internet, slow, billing, **password change**,
  plan, other), title and details; conversation; at most 5 open per customer; a reply re-opens a
  request waiting for the customer. Password changes are requests handled by staff (a PPPoE change
  disconnects the customer until their router is updated; Wi-Fi needs the ONT).
  **Staff**: Subscribers → **Support**: queue (open / resolved / all; "needs reply" when the customer
  wrote last), request with the customer's services, reply and status (support, NOC,
  administrators). The customer is told by WhatsApp (optional 5th template **ticket**: {{1}} name,
  {{2}} request number, {{3}} status, {{4}} link) or e-mail, and sees a badge on the Support tab.
- **Payments** tab: pay online, own bank account number, statement with receipts, e-mail and
  WhatsApp preferences, sign out.

**Tested:** unit (`plan-change.test.ts`: pro-rata upgrade, downgrade at renewal, not live, cancel)
and integration (`billing-portal-plus.test.ts`: upgrade refused when the wallet is short then made
with the pro-rata charge and a speed change; downgrade booked and applied at renewal with the new
price; request opened → staff queue "needs reply" → staff reply → customer sees it (first name only)
→ customer reply re-opens; requests private; 5 open at most; previews cannot open requests; live
traffic offline then online with average speed; speed test only for signed-in customers; outage
notice; progress period).

## 19. B6 as built (2026-11-24): bringing existing customers over

**Customers keep the user names and passwords already on their devices.** Nothing changes for
them at import, and the switch to RADIUS is per customer with a one-line undo.

- **Login methods**: RADIUS now accepts **MS-CHAPv2 and PAP**, both checked against the stored NT
  hash (FreeRADIUS `pap` hashes the password the router sends and compares) — older customer routers
  that only use PAP keep working. **CHAP-only** devices cannot be checked against a hash and are
  refused: the pilot below catches them (they stay on their local secret).
- **Import** (Subscribers → Import & switch-over; administrators; `lib/billing/import.ts`):
  - **MikroTik**: paste `/ppp secret export show-sensitive` from each router (passwords are only shown
    with `show-sensitive`). Wrapped lines, quotes and UTF-8 escapes are read; only `/ppp secret`
    `add` lines; comments become customer names; profiles are matched to plans by name (or chosen);
    `remote-address` becomes the fixed address; disabled secrets come in suspended (or are left out).
  - **CSV**: `username, password` plus optional `account, name, phone, email, plan, static_ip,
    paid_until, balance, status`. Balances become opening wallet entries.
  - **Preview first**: every row shows import / left out / needs fixing (bad user name, missing
    password, unknown plan, not PPPoE, already in the app, duplicate). Passwords never come back.
  - **Apply**: customers (matched by account number, else created) and subscriptions with the NT hash
    of the given password — the text is not stored. **Nothing is sent to any router** (no router
    actions are queued). Paid-until from the row, else the date chosen for the import. Importing the
    same text again skips what is already in.
  - Account number = CSV `account`, else the PPPoE user name.
- **Why existing connections are not affected**: the router checks its local `/ppp secret` list before
  RADIUS; every imported customer is still there, so the router never asks RADIUS about them.
- **Switching to RADIUS** (same screen): the list of imported subscribers shows who already logs in
  through RADIUS (an accepted RADIUS login) and the last attempt (a rejection is shown in red).
  Pick a pilot group (5), choose *at their next reconnect* (no interruption) or *now* (a few seconds'
  reconnect), copy the MikroTik commands — `/ppp secret disable [find name="…"]` (+ `/ppp active
  remove …` for now) — and the **undo** (`enable` + reconnect). Secrets are disabled, not deleted.

### Cut-over checklist

1. Plans and prices in the app; RADIUS routers added; RADIUS running and reachable (§12, §15).
2. Billing stays in **dry run** (§14). Import every router's secrets; fix rows that need it.
3. **Pilot**: move 5 subscribers (staff or friendly customers) *now*; within a minute each shows
   "On RADIUS: yes". A red "REJECTED" → run its undo line, check that device's password / login
   method (CHAP-only devices: change the device to PAP/MS-CHAP or keep it local).
4. Move the rest in groups (e.g. 50 a day, *at next reconnect*); watch the list and the Support queue.
5. Compare the **dry-run reports** with your current billing for one full cycle (paid-up dates,
   amounts). Correct paid-until dates where needed.
6. Set up Paystack (§16) and WhatsApp (§17); tick WhatsApp consent where customers agreed.
7. Switch billing to **live** (§14). From then on, renewals, suspensions and reconnections are automatic.
8. After a quiet month, delete the disabled local secrets if you like (keep a backup export).

**Tested:** unit (`import-parse.test.ts`: wrapped lines, quoting, UTF-8 escapes, only `/ppp secret`,
CSV quoting / columns / statuses / balances, plan matching) and integration (`billing-b6.test.ts`:
administrators only; preview matches profiles, reports problems, returns no passwords; apply keeps
each password (RADIUS sees its hash), disabled → suspended, no router actions, second run skips;
CSV with account, paid-until and balance; switch-over status and commands, only real user names).
FreeRADIUS lab: PAP accepted with the right password (also into the walled garden when suspended),
refused with a wrong one; CHAP refused; MS-CHAPv2 and the rest unchanged.

## 20. Daily billing summary on Telegram (2026-11-24)

**Subscribers → Billing cycle → Daily summary** (administrators): on/off, the time (organization
time zone, default 08:00), administrators who connected Telegram (Network monitoring → Alerts →
My alerts) and any linked Telegram groups. Settings in organization settings `billingDigest`;
audited `BILLING_DIGEST_SAVED`. **Send yesterday's summary now** sends it at once.

- **Content** (`lib/billing/digest.ts`, the local day before): payments (Paystack and office),
  renewals, suspended / reconnected / into grace; now: live, in grace, suspended, due in the next
  2 days; in dry run the latest run's "would renew / suspend"; **needs attention**: circuit breaker
  trips, failed router actions, unmatched Paystack payments, support requests waiting for a reply.
  Links to `APP_URL/?open=billing`.
- **Sending**: billing-worker checks once a minute and sends at or after the time, once a day
  (the day is claimed in `NmsWorkerState` `billing.digest.<organization>` first, so two workers
  never send twice). billing-worker needs `TELEGRAM_BOT_TOKEN` (added to its Compose environment).

**Tested:** unit (`digest.test.ts`: wording, amounts, escaping, Lagos day boundaries) and integration
(`billing-digest.test.ts`: yesterday only, administrators only, groups of the organization only,
not before its time, once a day, next day again). Sent once for real to a linked administrator.

## 21. Outage notices to customers (2026-11-24)

Customers attached to an outage incident are told that we know about the problem (so they do
not need to call), and told again when it is fixed. Migration `20261125200000_outage_notices`:
`OutageNotice` (one per incident, customer and kind OUTAGE / RESTORED) and
`Incident.customerNoticesOff`.

- **Settings** (Subscribers → Billing cycle → Outage notices; administrators; organization settings
  `outageNotices`, audited `OUTAGE_NOTICE_SETTINGS_SAVED`): off by default; incident types (cable
  damage, power failure, equipment failure, service outage); **still open after 15 minutes** (a
  short blip is not announced); **quiet hours 21:00–07:00** (held until morning, dropped if fixed
  by then); also tell them when it is fixed.
- **Fixed** = the incident is awaiting the customer's confirmation, resolved or closed. The "fixed"
  message goes only to customers who were told about the outage, within a day.
- **Channels**: WhatsApp to customers who agreed (optional templates **outage**: {{1}} name, {{2}}
  what happened, e.g. "a fibre cable fault", {{3}} link; **restored**: {{1}} name, {{2}} link), else
  e-mail, else "not sent" with the reason. Sent by billing-worker (incidents checked every minute).
- **On the incident** (Incidents → the incident → *Outage messages to customers*): who was told, how,
  and who could not be reached. Customer Support and administrators: **Notify now** (at once, any
  incident type, ignores the delay and quiet hours; audited `OUTAGE_NOTICE_SENT`) and **Turn off for
  this incident** (also cancels anything waiting; audited `OUTAGE_NOTICES_OFF` / `_ON`).
- Customers attached by the fibre impact of a port-down alarm (§25 of docs/p7-nms.md, "Open
  incident") are therefore told automatically; the customer page also shows the outage (§18).

**Tested:** unit (`outage.test.ts`: quiet hours across midnight, defaults, wording) and integration
(`billing-outage.test.ts`: administrators only for settings; not before the delay; other incident
types skipped; WhatsApp / e-mail / not reachable with reasons; once only; "fixed" only to those told;
quiet hours hold and drop; Notify now for support but not NOC; turning off cancels and blocks;
audited; what staff see).

## 22. Revenue and collections report (2026-11-24)

**Subscribers → Reports** (administrators; `GET /api/billing/reports?month=YYYY-MM[&format=csv]`,
`lib/billing/reports.ts`). Months follow the organization's time zone (`P5_TIME_ZONE`).

- **Tiles**: received (payments), billed (renewals charged to wallets), collected (received ÷ billed),
  average per service (billed ÷ services renewed), owed now (customers in grace or suspended:
  their monthly charges minus their wallet).
- **Billed and received, last 6 months** (paired bars, one money axis, hover for the month, table view).
- **Subscribers this month**: new, terminated, suspensions, reconnections; live, in grace and suspended now.
- **Payments by method**, **revenue by plan** (with live services now; a subscription's current plan),
  **revenue by router**, and **suspended longest** (since, days, what they owe).
- **CSV**: every section, amounts in naira; cells starting with = + - @ are neutralised for spreadsheets.
- **Monthly summary on Telegram**: on the 1st, after the daily summary's time, last month's figures to
  the same recipients (Daily summary → "On the 1st, also last month's revenue", on by default), once
  (`NmsWorkerState` `billing.monthly.<organization>`).
- In dry run, renewals are not charged, so "billed" only shows renewals made by hand or after payments.

**Tested:** integration (`billing-reports.test.ts`: Lagos month boundaries, billed / received / by
method / collection / average, by plan and router, 6-month trend, longest suspended and what they
owe, administrators only, bad month refused, CSV; monthly Telegram once on the 1st after the time).

## 23. Telegram for customers (2026-11-24)

WhatsApp is optional (paid, needs approved templates); **Telegram** is free and has no templates, so it
is the main customer channel for now, with e-mail as the fallback. Migration
`20261126150000_customer_telegram`: `Customer.telegramChatId`.

- **Connecting** (`lib/billing/customer-telegram.ts`, bot in `lib/nms/telegram-bot.ts`): the customer
  opens `t.me/<bot>?start=c` (link on the customer page's sign-in screen and preferences), the bot asks
  for **Share my phone number** (Telegram's contact button); only the sender's own contact is accepted
  (`contact.user_id` = sender). Every account on the platform whose phone matches (normalised to
  +234…) is linked to that chat; the bot lists them. Audited `CUSTOMER_TELEGRAM_LINKED`. No code is
  needed, so a customer who has never signed in can get their first code this way.
- **Disconnecting**: `/stop` in the bot (all accounts), or **Disconnect** on the customer page (that
  account); audited. A chat that blocked the bot is unlinked on the next failed send.
- **Order of channels**: WhatsApp (when set up and agreed) → **Telegram** → e-mail, for sign-in codes,
  billing notices (reminder, grace, suspended, back on, receipt), outage notices and support replies.
  Reasons for "not sent" now include "not on Telegram".
- The bot runs in `nms-notifier`, which now also starts when only `BILLING_ENABLED` is on
  (Compose passes it). The app and billing-worker need `TELEGRAM_BOT_TOKEN` (already in Compose).
- Staff see "Telegram connected / not connected" on the customer's wallet.

**Tested** (`billing-telegram.test.ts`): someone else's contact refused; own number links accounts at
two organizations, not others; unknown number links nothing; /stop; code by Telegram signs in;
notice and outage message sent by Telegram; disconnect from the page affects that account only.

## 24. "Is my internet down?" — connection check (2026-11-24)

The commonest support call, answered from what the network already knows: the account, the PPPoE
session (RADIUS), the customer's ONT (docs/p7-nms.md §26–29: status, why it went down, light) and any
open fault on their PON port, OLT or an incident they are attached to. `lib/billing/connection-check.ts`
(`diagnose` is pure and unit-tested); one answer, most useful first:

| State | When | Tells the customer |
|---|---|---|
| Paused / not active | no live service | pay to come back (automatic) / starts when the first month is paid |
| Fault in your area | PON alarm or OLT down, or an open incident with them | we know, no need to report, it comes back by itself and we will tell you |
| No power at the fibre box | ONT offline, dying gasp | check the box's power and adapter, NEPA / generator; give it two minutes |
| No signal at the fibre box | ONT offline, lost signal | check the fibre cable isn't unplugged or bent; red LOS light → report |
| Router not logged in | ONT online, no PPPoE session | restart the router; check the cable; PPPoE details may be wrong → report |
| Weak fibre signal | online, received light ≤ −27 dBm | report so an engineer checks before it fails |
| Everything fine | online | speed test and Wi-Fi tips |
| Cannot see your router | no ONT linked and no session | power and restart, then report |

- **Customer page** (Overview, top): the check with **Check again** (`GET /api/my/:org/status`,
  rate-limited) and, when useful, **Report this**, which opens a support request about the connection
  already filled in with the finding. Hidden in staff previews.
- **Telegram**: a connected customer sends **status** (or /status) to the bot and gets the same answer for
  each of their accounts; the "connected" message now mentions it.

**Tested:** unit (`connection-check.test.ts`: every state and the order between them) and integration
(`billing-connection-check.test.ts`: power off; a PON alarm on their port turns a lost signal into "known
fault", cleared → no signal; ONT up without a session; with a RADIUS session → fine with the light; the
route needs the customer signed in).

