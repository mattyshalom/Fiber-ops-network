# P10 — Connection requests: sign-up to installed subscriber

A new customer's path from "I want fibre" to a working, billed service, in one place.
Behind `BILLING_ENABLED` (the end of the path is a subscriber). Built 2026-11-24.

## 1. The path

```
NEW ──assign surveyor──▶ SURVEY ──feasible──▶ INSTALL ──installed──▶ DONE
 │                          │                    ▲
 └──assign installer────────┴────────────────────┘        any open stage ──▶ LOST (reason)
                            └──not feasible──▶ LOST                LOST ──reopen──▶ NEW
```

- **NEW**: from the public sign-up page (`/join/<organization>`) or entered by staff (phone call, walk-in).
- **SURVEY**: a field engineer is assigned (with a date). They record *feasible / not feasible*, the drop
  length, and the FAT and port to use (the port is held for 30 days).
- **INSTALL**: an installer is assigned. At the installation they press **Create account and PPPoE
  login**: the customer (next account number, e.g. `TN-00001`) and a PPPoE login (`tn-00001`, awaiting
  payment) are created and the password is shown **once** to put in the customer's router. A new
  password can be made if needed. **Installed** records the ONT serial, assigns the FAT port to the
  customer (the hold becomes the assignment) and closes the request.
- **DONE**: the service waits for the first payment. As soon as the wallet covers the first month
  (Paystack link, dedicated bank account, office payment), the billing cycle switches it on —
  nobody has to do anything (in live billing). Support, supervisors and administrators can instead
  start it at once with a paid-until date ("Paid already").
- **LOST**: not feasible, no response, too expensive, chose another provider, duplicate, other. The
  held port is released. Can be reopened.

## 2. The sign-up page

- Opened by an administrator: **Connection requests → Sign-up page** (organization settings
  `requests`: on/off, coverage distance 250 m, account-number prefix `TN`, Telegram groups). The
  link (`APP_URL/join/<organization>`) goes on the website, WhatsApp status, flyers.
- Name, phone (Nigerian numbers normalised to +234…), e-mail (optional), address, **"I am at the
  address: use my location"** (browser location → coverage check), plan (with prices), notes,
  WhatsApp consent (becomes the customer's consent).
- **Coverage check** answers only "covered / not covered" and a distance rounded up to 50 m: a FAT or
  terminal (installed or commissioned) within the coverage distance that is not known to be full
  (port capacity from the FAT's `portCapacity`, minus assigned ports and open holds). No FAT names
  or positions are revealed.
- One open request per phone number: a second form returns the first request's number.
- Spam: rate-limited per address (5 requests / 10 min, 30 coverage checks / 10 min) and a hidden
  field bots fill in (such submissions are dropped silently). Not indexed by search engines.
- **Told**: administrators, Customer Support and field supervisors who connected Telegram, plus the
  chosen Telegram groups, with a link to the request. The customer gets a thank-you e-mail with the
  request number if they gave an e-mail (and SMTP is set up).

## 3. Who does what

| | See | Assign, enter, lose, reopen, edit | Survey | Login, installed |
|---|---|---|---|---|
| Administrators, Customer Support, field supervisors | all | yes | yes | yes (and "paid already") |
| Field engineers | the jobs assigned to them | — | when they are the surveyor | when they are the installer |
| Network planners | all (demand) | — | — | — |
| NOC | — | — | — | — |

Everything is in the request's history (who, when, what); creating the subscription is also audited
(`SUBSCRIPTION_CREATED`), and the settings (`REQUEST_SETTINGS_SAVED`).

## 4. As built

- Data (migration `20261126090000_service_requests`): `ServiceRequest`, `ServiceRequestEvent`.
- Logic `lib/billing/requests.ts` (coverage with PostGIS `ST_DWithin` on the asset geometry, the
  actions, account numbers, login, installation); roles `lib/billing/request-roles.ts`.
- API: `GET/POST /api/requests`, `GET/POST /api/requests/:id` (actions `assign`, `survey`, `port`,
  `login`, `installed`, `lost`, `reopen`, `note`, `edit`), `GET/PUT /api/requests/settings`; public
  `GET /api/join/:org` (plans; `?lat=&lng=` coverage) and `POST /api/join/:org`.
- Screens: **Connection requests** in the menu (`app/requests-workspace.tsx`): stage filters with
  counts, search, "Mine", new request, sign-up page settings; the request with coverage (nearby FATs,
  free ports, hold a port), who does what, survey, installation, lost, notes, history. Public page
  `app/join/[orgId]/page.tsx` + `app/join-form.tsx`. Telegram alerts link to `/?open=requests`.

**Tested** (`tests/integration/requests.test.ts`): page closed until opened by an administrator;
coverage near / far without network details; one request per phone; bots ignored; NOC refused,
engineers see only their jobs; survey by the assigned engineer only, a port in use refused without
recording anything, port held; login only by the installer, password stored as its NT hash, new
password keeps the user name; installed needs the login, engineers cannot start it unpaid; port
assigned and hold converted; service stays awaiting payment; lost releases the port; reopen; next
account number; "paid already" starts it active.

## 5. Not yet

- No installation fee: charge it at the office or as a wallet adjustment for now.
- The welcome and thank-you messages go by e-mail only (no WhatsApp template yet).
- Field engineers use this screen; installations do not appear in the Department portal.
