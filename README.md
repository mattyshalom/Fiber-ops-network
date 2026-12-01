# ThinkNet FiberOps

> Copyright (c) 2025–2026 ThinkNet. All rights reserved. Proprietary and confidential: no copying,
> distribution, modification or reverse engineering without a signed agreement. See [LICENSE](LICENSE).

ThinkNet FiberOps is a private, synthetic-data-first fiber network operations workspace. The current runnable slice provides organization-scoped sign-in, a persistent GIS asset map, asset editing and export, and an explicit strand-to-strand connectivity foundation.

## Current implementation

### Working

- Next.js 15 / React 19 / TypeScript modular-monolith app with REST route handlers.
- PostgreSQL 16 + PostGIS 3.5 schema, migration, geometry trigger and spatial index.
- Local demo authentication with bcrypt password hashes and eight-hour HTTP-only signed sessions.
- Organization-scoped asset/project/strand reads, topology edit role checks, optimistic asset versions and append-only audit records.
- MapLibre map fit to the loaded network geometry (with a Lagos–Ogun fallback when empty); point placement and cable route creation persist to PostgreSQL.
- Switchable OpenStreetMap street and Esri World Imagery satellite basemaps, with map attribution.
- Opt-in browser geolocation tracking, live position and accuracy display, and GPS-based asset placement.
- Cable routes show a live preview line from the start point to the cursor (and stay visible while saving), support multiple bend points, and snap route points to existing infrastructure nodes or cable endpoints. The map warns when either route end is disconnected; users can snap it to connect or explicitly finish anyway. Cable colours are stored in the asset's `properties.color` (`#rrggbb`).
- **Box records** workspace: pick a PoP/FDT/FAT/closure and record strand ends, splice locations and FAT customer ports. FAT ports can link a customer to a network strand and a distinct drop-cable strand. Explicit 1:N splitters map a box input endpoint to output endpoints; they must be commissioned before a service trace uses them. Each splitter output also records the customer its strand serves, so the 1:8 or 1:16 legs of a FAT keep a per-customer record from the splitter towards the drop.
- **Splice termination detail**: when proposing a splice, each strand end shows its cable, buffer tube, core number and end, and records the equipment it connects to — dome closure, FAT, ODF, FDT, OLT or customer end device. The equipment choices are saved on the strand ends with the proposal, shown in the review queue, and can be corrected later per endpoint. Buffer tubes are assigned in consecutive-core blocks from the cable's tube count at creation. The splice panel includes a visual planner where users can drag from a core on cable A to a core on cable B; strand dots and the legend follow the standard 12-color core cycle (Blue, Orange, Green, Brown, Slate, White, Red, Black, Yellow, Violet, Rose, Aqua).
- **Customer map placement**: the network map includes a Customer tool in the "Add to map" panel. Click the map to place a customer location, then fill in account reference, name, phone, and address. Customers appear on the map with their documented path status (connected, incomplete, ambiguous, unassigned) and can be linked to FAT ports in Box records.
- **Surveys & fieldwork** workspace: assign organization users an asset check, capture condition, observations and optional high-accuracy browser GPS, submit for review, and verify or return the survey. Survey changes are recorded in organization audit history; only the assigned user can update field observations, and reviewers are administrators, network planners and NOC engineers.
- **Projects & plans (Phase 3)**: create org-scoped projects (with initial v1 draft revision, pending approval gate, and empty BOQ), submit new revisions with server-derived versions and paired approval gates, approve or reject revisions (admin/network planner) with recorded decisions, and manage per-version BOQs with structured line items (cables, splitters, closures, materials) plus labor and server-calculated material/labor/total costs.
- **Incidents & maintenance** workspace: Customer Support opens a ticket, hands it to NOC, NOC dispatches an Engineer whose region or PoP coverage matches, and the Engineer acknowledges, starts and resolves the work. Support records contact attempts and each affected customer's confirmation in an append-only timeline; all customers must confirm service is working to close the ticket, while a "still down" result automatically reopens it to the previous Engineer or NOC. Administrators configure team roles and Engineer coverage, and all handoffs and customer outcomes are audited.
- **Operations overview** dashboard: role-scoped incident counts, oldest active incidents, assigned/review-pending surveys, recent operational changes, and configured overdue-SLA warnings, with shortcuts to the relevant workspaces.
- **Incident reports**: role-scoped date, status and severity filters; incident volumes, active/closed/reopened counts, average resolution time, customer follow-up totals and CSV export.
- **Account security**: administrators create staff accounts with an initial password. On first sign-in the user sees a banner to change it or keep it, and can change it any time from the key icon in the top bar. Changing or resetting a password signs out the account's other sessions; account deactivation also revokes every session, blocks future sign-ins, and is audited. Administrators can reset a colleague's password, and repeated failed sign-ins (5 per email and address within 15 minutes) are temporarily blocked. The failed-sign-in limiter is in memory, so use a shared store if you run more than one app instance.
- **Staff management**: administrators use the standalone Staff management item in the main menu to create accounts, manage department roles and Engineer region/PoP coverage, configure WhatsApp alert contacts, and reset staff passwords. Staff accounts can be deactivated or reactivated; deactivation is blocked until their open incident handoffs and unfinished assigned surveys are reassigned or resolved. Inactive staff are excluded from incident/survey assignment and SLA notifications. Incident workflow actions remain in the Incidents & maintenance workspace.
- **Department portal**: Support, NOC and Engineering each see "My work" and "Waiting for pick-up" for tickets currently with their department. Staff pick up a ticket (assigning it to themselves), then open it in the incident workspace to acknowledge, work, forward or resolve until Support closes it.
- **Inventory & materials management**: maintain an organization-scoped catalog for bulk supplies and serialized equipment, define warehouses/field stores/PoP stock locations, receive and transfer stock, issue and return materials, make one-sided adjustments, and reserve or release quantities for incidents, surveys, and projects. Serialized items require an individual serial number and quantity of one; optional lot codes are enforced for configured items. Version-checked balances, immutable movement records, reservation workflows, low-stock indicators, and audit events keep stock changes traceable. Inventory managers (administrators, Network Planners, NOC Engineers, and Field Supervisors) manage the catalog and all stock movements; Engineers can view stock and reserve, issue, or return items, with incident and survey links limited to their assigned work. Customer Support has no inventory access.
- **Incident SLA targets**: administrators can map end-to-end targets to incident severities, set the organization's time zone and weekly work schedule, and enable dashboard warnings. Supplied target presets are 24 working hours for total downtime, 9 for minor, and 6 for basic support. The policy starts disabled, and target profiles are not mapped to severities until an administrator chooses the mapping.
- **SLA notification pipeline**: a Compose worker polls every minute, queues email alerts until an email provider is selected, and sends opted-in internal WhatsApp alerts through Twilio when fully configured. WhatsApp repeats every 60 minutes until ticket closure, with retry backoff for delivery failures.
- **Customer-to-PoP trace**: trace a customer assigned to a FAT port through the recorded drop cable, commissioned splices and commissioned splitter mappings. Incomplete paths show reached boxes; paths to multiple PoPs are flagged as ambiguous. A trace represents saved topology, not physical verification or OLT validation.
- **Estimated optical budget**: every customer-to-PoP trace includes downstream and upstream loss estimates built from the documented path — cable length (measured optical length, then installed length, then map geometry, with the basis shown), splice count, splitter ratios, a configurable connector-pair assumption, and engineering margin. Attenuation per wavelength, per-component losses, margins, and per-direction transmitter power, receiver sensitivity and overload limits are configurable per organization (`Organization.settings.opticalBudget`, merged over documented defaults; invalid values are rejected). Results show the full component breakdown, predicted receive level, margin to sensitivity, and missing or uncertain inputs, assessed as PASS, WARNING, FAIL or INCOMPLETE. These are estimates from recorded topology — never measured optical power — and no universal GPON/XGS-PON thresholds are hard-coded.
- Hovering any map item shows a tooltip with its name, type (PoP, FDT, FAT, Closure, Cable, Terminal…) and coordinates (start/end for cables). Right-clicking an asset opens a context menu with details, edit, re-route/move and delete actions (edit actions follow the same role and status rules as the drawer).
- A toggleable customer layer shows located customers coloured by documented path status (connected, incomplete, ambiguous, unassigned) with a dashed line through the recorded chain of boxes to the serving PoP.
- Asset status and ownership, project association, cable strand count, and GeoJSON/CSV export.
- Legacy backup import for coordinate-backed sites, FDT/FATs, domes, estate regions and basic project schedules. Imported ownership is marked unverified, inferred deployment status is labelled, and records without coordinates are reported rather than placed approximately.
- Explicit strand endpoints, proposed and commissioned splice records, duplicate endpoint constraints, review, and commissioned-component trace.
- Seeded fictional PoP, closure, terminal, access cable, project, region, and cable strands.
- Docker Compose database and app services.

### Not implemented yet

The broad product brief is intentionally phased; the current slice is not a production-ready ISP operations system. In particular, there is no MFA, session revocation UI, distributed rate limiting, OLT model, offline PWA, survey photo evidence, monitoring, object storage, or complete permissions administration. The one-time legacy JSON importer is not a general staged CSV/KML/KMZ importer. The project and connections pages identify current boundaries. Do not use this preview to operate live infrastructure.

The connection trace follows commissioned strand-to-strand edges only and reports open ends. It does not infer continuity from geography and does not claim a customer-to-PON service path. Proposals remain excluded from traces until explicitly commissioned.

## Local development

Requirements: Node.js 22+, npm, Docker Desktop with Compose.

1. Copy `.env.example` to `.env`. Set `SESSION_SECRET` to a unique random value of at least 32 characters and `DEMO_PASSWORD` to a unique password of at least 12 characters. The sample values in `.env.example` are placeholders, not production credentials.
2. Start PostGIS:

   ```powershell
   docker compose up -d database
   ```

   The container uses host port `55433` to avoid colliding with other local PostgreSQL containers.

3. Install dependencies and generate the database client:

   ```powershell
   npm install
   npm run db:generate
   ```

4. Apply the migration and seed synthetic data:

   ```powershell
   npm run db:deploy
   npm run db:seed
   ```

5. Start the app:

   ```powershell
   npm run dev
   ```

Open `http://localhost:3000` and sign in with the `DEMO_EMAIL` and `DEMO_PASSWORD` values from `.env`. The local seed also creates synthetic team accounts, all using the same configured `DEMO_PASSWORD`: `support@thinknet-demo.local`, `noc@thinknet-demo.local`, `engineer@thinknet-demo.local`, and `admin@thinknet-demo.local`. The Engineer is seeded for the synthetic demo region and PoP, and a synthetic customer is available for workflow testing. These shared-password accounts are for local development only; replace this setup with individually managed credentials before any deployment.

### Importing the legacy JSON backup

The one-time importer reads `old-backup/thinknet-tracker-backup-2026-10-21.json` by default and requires an explicit target organization UUID. It is a dry run unless `--apply` is supplied:

```powershell
npm run db:import-legacy -- --organization-id <organization-uuid>
npm run db:import-legacy -- --organization-id <organization-uuid> --apply
```

It imports estate names as regions, project name/status/date metadata, and network assets with valid coordinates. FDT/FAT parent and splitter/port-capacity metadata is retained without customer-service references. It does not import customer PII, payments, finance, inventory, free-text notes, device IP/port configuration, or assets without valid coordinates. Re-running is idempotent for records created by this importer. Review the dry-run report and verify the target organization before applying.

For the containerized stack, see [docs/operations.md](docs/operations.md) and deploy with `scripts/deploy.sh`. A one-shot `migrate` service applies migrations, creates the first administrator from `BOOTSTRAP_*` settings, and loads demo data only when `SEED_DEMO_DATA="true"`; the app and workers start after it succeeds. Ports bind to `127.0.0.1`; put a TLS reverse proxy in front of the app. `GET /api/health` reports whether the app can reach the database.

## Map basemaps and live location

The map can switch between OpenStreetMap standard raster tiles and Esri World Imagery satellite tiles. Attribution is displayed on the map. Respect the OpenStreetMap tile policy, attribution, and usage limits at https://operations.osmfoundation.org/policies/tiles/; neither public tile service is an SLA-backed production provider. Use appropriately licensed providers before production deployment. Offline tile caching is not bundled.

Select **Use live location** to grant the browser permission and show the device's current position and estimated accuracy (rated Good ≤15 m, Fair ≤30 m, otherwise Poor). Tracking continues only while enabled, and stops when disabled or when the map is closed. When placing a point asset, **Place … here** is offered only when the fix is within ±30 m; coarse Wi‑Fi/IP-based desktop fixes are not accepted for placement, so use a phone with GPS outdoors, or place precisely with search or a map click. Coordinates are saved only if the user submits the review form. The browser location API requires a secure context (localhost is allowed).

The map search box accepts coordinates (`6.6918, 3.5912`, `6.69N 3.59E`, or degrees/minutes/seconds) and street addresses. Addresses are geocoded server-side through `GET /api/geocode?q=` (signed-in users only, throttled to one request per second) using the public OpenStreetMap Nominatim service by default; set `GEOCODER_URL` to a Nominatim-compatible endpoint for production use, and respect https://operations.osmfoundation.org/policies/nominatim/. A found point can be used to place a new point asset.

In **Layers & filters**, toggle PoP, cable, FDT, FAT, closure, and terminal layers independently. Hidden types are removed from the visible count and are not used as cable-route snap targets; the reset button restores all layer visibility and clears the search/status filters.

Selecting an asset on the map provides shortcuts to its Box Records (for PoPs, FDTs, FATs, closures, and terminals), Connections, asset surveys, and incident reporting. Box Records opens on that asset; Connections preselects the asset as the splice location or selects its first available cable strand endpoint; survey and incident actions open their workspaces with that asset selected.

In **Surveys & fieldwork**, topology editors can assign a survey to any user in their organization. The assignee starts the survey, records an asset condition and observations, and can capture a GPS fix using the browser's high-accuracy geolocation option. GPS is optional; browser permission errors and capture failures are shown explicitly. Submissions require a condition and observations for any condition other than Good. Administrators, network planners and NOC engineers can verify a submission or return it with a required note. The survey and its status transitions appear in Audit History.

In **Incidents & maintenance**, Customer Support or an administrator opens an incident against an asset and selects the service region, optional serving PoP, and affected customers. Support hands the incident to an organization NOC user. NOC may resolve the issue with notes or dispatch an Engineer with matching region or PoP coverage. The assigned Engineer must acknowledge receipt, start the work, and resolve with notes before the ticket returns to Support. Support can record inbound or outbound customer contacts by channel, outcome, affected customer and notes; each saved customer confirmation is also recorded automatically. These append-only timeline entries are grouped by confirmation round. The ticket closes only when every affected customer confirms service is working; any still-down result reopens it to the previous Engineer, or NOC when no Engineer was assigned. No-response keeps the ticket awaiting follow-up. Customer contact notes are visible to Customer Support and administrators, but hidden from NOC and Engineer roles. Administrators configure user team roles and Engineer region/PoP coverage in the workspace. Handoffs, status changes, coverage changes, and customer confirmations are recorded in Audit History. Updates use revision checks so concurrent edits must be refreshed before retrying.

The **Operations overview** is the starting workspace and shows the oldest active incidents visible to the signed-in role, team queue totals, field surveys needing attention, recent changes, and—when enabled—active incidents that have exceeded their mapped end-to-end target. Incident details follow incident-team permissions; customer contact details are not shown on the dashboard. Survey visibility follows survey permissions: reviewers see the organization queue, while other users see their assigned surveys.

**Incident reports** use the same role and organization boundaries as the incident queue: Customer Support and administrators can report on the organization, NOC sees NOC-owned incidents, and Engineers see incidents assigned to them. The report filters on opened date (UTC), status and severity, and provides resolution, reopen and customer-contact metrics. CSV export applies the same filters and is protected against spreadsheet formula injection.

Administrators configure **Incident SLA targets** from the navigation. The clock starts at ticket creation and ends when Support confirms service and closes the ticket; a reopened incident continues against its original opening time. Target hours count only within the configured weekly work schedule and IANA time zone. Public holidays are not excluded. With no policy enabled, timers remain inactive and incident aging is informational. Dashboard warnings and overdue labels remain available even when outbound delivery is not configured.

When an SLA policy is enabled, alert delivery runs in the `sla-notification-worker` Compose service. It sends the first WhatsApp alert once a target is overdue, then repeats hourly until the incident closes. Temporary delivery failures retry with a 1, 5, 15, 30, then 60-minute delay. Customer accounts are never recipients. Administrators manage staff E.164 numbers and explicit WhatsApp opt-in from **Incidents & maintenance**; changing a number clears the opt-in and requires it to be confirmed again.

WhatsApp provider is selected with `WHATSAPP_PROVIDER` (`twilio`, the default, or `meta`). For Meta's WhatsApp Cloud API set `WHATSAPP_PROVIDER=meta`, `META_WHATSAPP_ACCESS_TOKEN` (a System User permanent token), `META_WHATSAPP_PHONE_NUMBER_ID`, and `META_WHATSAPP_TEMPLATE_NAME` (an approved template whose body uses four text variables in the same order as below); optionally `META_WHATSAPP_TEMPLATE_LANGUAGE` (default `en`) and `META_WHATSAPP_API_VERSION` (default `v21.0`). For Twilio, delivery requires `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_FROM`, and an approved `TWILIO_WHATSAPP_CONTENT_SID` in local environment configuration. The approved Twilio Content template must use `{{1}}` for asset code, `{{2}}` for incident title, `{{3}}` for severity, and `{{4}}` for overdue working time. Do not put these credentials in source control or chat. The admin SLA page shows worker heartbeat, provider readiness, and recent queue status without exposing secrets or phone numbers. Email notices are stored as waiting for configuration and are not sent until an email provider is selected and implemented.

`scripts/deploy.sh` (or `docker compose up -d`) starts the worker with the app. For local `npm run dev`, start the worker separately with `npm run sla-notification-worker`; it requires the database to be available.

## P5 predictive health jobs

Two jobs compute P5 predictions for every organization. The `p5-nightly-worker` Compose service runs the enabled ones daily at `P5_NIGHTLY_AT` (HH:MM, default `02:00`) in `P5_TIME_ZONE` (default `Africa/Lagos`); on start-up it also runs any job whose last completion is missing or more than 26 hours old, so a restart or a machine that was off overnight catches up. For local `npm run dev`, start it separately with `npm run p5:nightly-worker` (it uses the machine's time zone). Each run is idempotent and writes one audit summary per organization; the Network health page shows when each job last ran. The jobs can also be run once by hand:

- `npm run p5:degradation` — recomputes `degradationPct` and band (OK < 70, WARNING < 90, CRITICAL < 98, FAIL) for each non-retired closure, stored on `properties.closure`. Install date comes from the closure profile, falling back to when the asset was created; splices are its non-retired connections. Requires `P5_DEGRADATION_JOB_ENABLED=true`.
- `npm run p5:sla-forecast` — traces each active customer's FAT drop to the PoP, applies the same optical budget as the connection-trace screen (organization optical settings), subtracts horizon drift (`P5_SLA_HORIZON_DAYS` = 30, 60 or 90; 0, 0.5 or 1.2 dB) and stores `Customer.slaRiskScore`: CRITICAL below receiver sensitivity, HIGH under the warning margin, MEDIUM within 2 dB above it, otherwise LOW. Customers without a complete traced path or configured optics are UNKNOWN. Requires `P5_SLA_FORECAST_ENABLED=true`.

`GET /api/p5/health` and `GET /api/p5/sla` return the stored results for the signed-in user's organization along with the last run time.

## Sales forecast (ROI)

With `P5_ROI_REPORTS_ENABLED=true`, **Sales forecast** in the navigation (topology editors and admins) forecasts a project's return. Assumptions are saved per project: homes passed (default: the port capacity of the project's FATs — FAT assets, plus TERMINAL assets that are not POP equipment — falling back to their recorded ports; a planner can enter a surveyed figure instead), take-up % (35), ramp months (12, linear; 0 = immediate), ARPU per month (₦8,500), horizon (60 months), contingency % (10) and cost per km (₦12,000,000, used only without a BOQ).

- **Revenue** = subscribers × ARPU summed month by month over the horizon.
- **Cost** = the latest BOQ version's cables, equipment (splitters, closures, other materials), labour and **permits & rights-of-way** (a BOQ category), plus contingency. With no BOQ, or an empty latest version, cable length × cost per km is used and labelled as an estimate.
- **Payback** = the first month whose cumulative revenue covers the total cost.
- Operating costs, churn, price changes, demand growth and discounting are not modelled, so no NPV/IRR is given. These correct `docs/p5-sales-reports.md`, whose revenue and payback formulas divide by 12 where they should not.

`GET /api/p5/reports/roi/:projectId?format=json|csv|kmz` returns the report as JSON, a CSV of metric and waterfall rows, or a KMZ of the project's network for Google Earth with the forecast in its description. `PUT` the same path with the assumptions to save them (audited).

## Webhooks

With `P5_WEBHOOKS_ENABLED=true`, administrators manage outbound webhooks under **Webhooks** in the navigation. Each webhook has an https URL, a set of events and its own signing secret, shown **once** when it is created or rotated.

| Event | Sent when |
|---|---|
| `degradation.thresholdCrossed` | the nightly job moves a closure into a worse band (Warning, Critical or Fail) |
| `sla.riskElevated` | the nightly forecast raises a customer's risk between known levels (Low → Medium → High → Critical) |
| `otdr.faultDetected` | an uploaded OTDR trace finds faults (with locations and affected accounts) |
| `project.closeoutReady` | a gate, waiver or sign-off update makes a project closeout ready (all gates resolved, all required sign-offs) |
| `webhook.test` | an administrator presses **Send test** |

Events are queued in the same database transaction as the change that caused them. The `webhook-worker` Compose service (locally: `npm run webhook-worker`) sends them every 5 seconds (`WEBHOOK_POLL_MS`).

**Delivery format.** An HTTPS `POST` of JSON `{ id, event, organizationId, createdAt, data }` with headers `X-FiberOps-Event`, `X-FiberOps-Event-Id`, `X-FiberOps-Delivery` and `X-FiberOps-Signature: t=<unix seconds>,v1=<hex>`. To verify, compute HMAC-SHA256 of `<t>.<raw body>` with the secret, compare it with `v1` in constant time, and reject timestamps more than 5 minutes old:

```js
const crypto = require("crypto");
function verify(secret, rawBody, header) {
  const { t, v1 } = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  return expected.length === v1.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}
```

Reply with a 2xx within 5 seconds. Anything else, including a redirect (redirects are not followed), is retried after 5 s, 15 s, 45 s and 2 min, then marked failed with an audit entry; failed and delivered deliveries can be sent again from the delivery log. Retries keep the same event `id`, so receivers should ignore ids they have already processed.

**Security.**
- Secrets are stored encrypted with AES-256-GCM, never in plain text, and are only returned at creation or rotation. Set `WEBHOOK_SECRET_KEY` (32 random bytes, base64) in production. If it is empty, the key is derived from `SESSION_SECRET`, and changing `SESSION_SECRET` then makes existing webhook secrets unreadable (rotate them afterwards).
- To stop the server being used to reach internal systems, webhook URLs must be https, contain no credentials, and resolve only to public addresses. Loopback, private, link-local (including cloud metadata `169.254.169.254`), CGNAT, multicast and IPv4-in-IPv6 forms are refused when the URL is saved and again when each connection is made, so a host re-pointed after registration is still blocked. `WEBHOOK_ALLOW_PRIVATE_TARGETS=true` lifts this for local testing only.

The spec's "pull" wording, stored secret hash and `/register` · `/list/:orgId` · `/unregister` paths were replaced by push delivery, an encrypted secret and REST paths under `/api/p5/webhooks`. Inbound API keys, rate limits and `/api/v5` versioning from `docs/p5-api-ecosystem.md` are not built.

## Network monitoring (P7)

With `NMS_ENABLED=true`, **Network monitoring** shows routers, switches and OLTs with their state (up, degraded, down), uptime, interfaces, traffic rates and traffic graphs. Devices are checked by ping and read-only SNMP (v2c or v3) using standard MIBs. A device is reported down after two missed polls in a row. The `nms-poller` Compose service does the polling (locally: `npm run nms-poller`).

Administrators list the allowed management networks first: devices outside them are refused and never contacted. SNMP credentials are encrypted and never shown again. Devices can be added one by one or imported from CSV, and each can have an upstream device and a site (PoP or box). NOC engineers can poll a device on demand and choose which ports keep traffic history.

Ports are classified as optical, electrical or virtual (from the transceiver, the interface type or the port name), with utilisation bars and a busiest-ports list. Traffic graphs are mirrored (in above, out below) with now / average / peak / 95th-percentile figures and drag-to-zoom. MikroTik routers also report temperature, storage and, for each SFP, the light received and sent with the module's details; low light, high temperature and nearly full storage raise alarms. While the app is open, device changes are announced as toasts and, if turned on, as desktop notifications ("core-1 is down").

Alarms (P7 N2) open and clear automatically: device down / degraded / restarted, port down, high utilisation, port errors, high CPU (average or busiest processor) and high memory, with limits under Settings. NOC staff acknowledge, comment and clear; every step is in the alarm's timeline. Alarms behind a down upstream device are filed under it, and maintenance windows hold alarms back while work is done. Screens and alerts update live (server-sent events driven by PostgreSQL LISTEN/NOTIFY, no Redis).

Alerts outside the app (P7 N3) go by Telegram (with an Acknowledge button and `/alarms`), e-mail and WhatsApp. Administrators set who is told about which severities, with escalation if nobody acknowledges. Each person chooses their channels and quiet hours, and recoveries are announced to the same people. The `nms-notifier` service (locally: `npm run nms-notifier`) sends them. Set-up: `docs/operations.md`.

Graphs go back up to a year (hourly and daily averages beyond 48 hours), and the **Availability** report gives each device and uplink its monthly availability, downtime and outages, with planned maintenance counted separately, plus a CSV download (P7 N6).

Putting real equipment on monitoring: `docs/pilot.md` (a one-week pilot plan; **Test connection** on the device form checks each device before it is added).

Link a port to a customer to report their bandwidth use: a staff view, a monthly statement to print or save as PDF, CSV, and share links the customer can open without an account (`docs/p7-nms.md` §23).

Try it without equipment: `npm run nms-simulator` starts simulated devices on 127.0.0.1 and writes an import file. Design and later slices (alarms, notifications, OLT/ONT data, fibre correlation): `docs/p7-nms.md`. Server requirements: `docs/operations.md`.

## Team chat (P8)

With `CHAT_ENABLED=true`, **Team chat** gives everyone `#general`, department channels that follow roles (`#noc`, `#field`, `#planning`, `#support`), groups for a project or an outage, and direct messages. Type `@` to mention a colleague and `#` to drop in a device, customer or alarm as a live chip that shows its status now (a down router turns green when it recovers). Messages, unread counts and mentions update live. A mention that is not seen within 2 minutes is sent by Telegram or e-mail through the `nms-notifier` service. Calls are not included yet. Details: `docs/p8-chat.md`.

## Staff KPIs (P9)

With `KPI_ENABLED=true`, **Performance** gives each person a monthly scorecard measured from work already recorded in FiberOps: incident handling, surveys, alarms, inspections and punch items. Each role is scored only on what it controls (for example, first-time fix for field engineers, time to triage for support). Each metric is scored against a target the organization sets, and the scores combine into an advisory overall score. Staff see their own figures and their role's average. Administrators, and field supervisors for engineers, sign a monthly 1–5 appraisal that freezes the figures, and the person acknowledges it. Details: `docs/kpi.md`.

## OTDR fault localization

With `P5_OTDR_PARSER_ENABLED=true`, **Fault localization** in the navigation lets topology editors and field engineers upload an OTDR event table and see where faults are and who they affect. Choose the box and strand end the OTDR was connected to, then upload a `.txt` or `.csv` table with a header row, one event per line:

```
Type, Distance(m), Loss(dB), Reflectance(dB)
launch, 0, ,
splice, 1230.5, 0.08,
connector, 4570, 0.35, -45
end, 9015.2, , -14
```

Comma, tab or space separated; a leading `#` on the header is allowed; the distance unit (`m` or `km`) is required. A `# wavelength: 1550` comment sets the wavelength. Telcordia `.sor` files are not read yet.

Instead of a file, choose **Type or paste** and enter the event table from the OTDR screen. Instrument layouts such as ExpertOTDR's `SN  Type  Dis. km  Loss dB  Total dB  Slope dB/km  Return dB` are accepted as shown: units after a column name stay with it, `---` means no value, extra columns are ignored, and `Return dB` (return loss, positive) is stored as reflectance (negative). Write the type icons as `reflective`, `non-reflective` or `end`:

```
# wavelength: 1310
SN  Type            Dis. km  Loss dB  Return dB
3-1 reflective      0.0674   0.18     59.92
3-2 non-reflective  0.1376   0.46     ---
3-3 end             1.0069   ---      37.21
```

The analysis walks the documented fiber from the launch point through commissioned splices (and from a splitter output to its input), using each cable's measured, then installed, then map length. It stops at a splitter input, ambiguous splices or a cable with no length. Each event is placed on its cable and map position. A fault is an event marked fault/break, a loss above 1.0 dB, or the fiber ending more than max(50 m, 2%) before the documented end. Below fault level, losses above the TIA-568 limits are listed as **needs attention**: splices and bends over 0.3 dB, connectors and other reflective events over 0.75 dB. These are maintenance findings — they are not counted as affecting customers, not shown on the map and have no review workflow. Traces analysed before these limits existed say so; upload them again to check them. Customers whose service runs on the faulted strand are **affected**; those on other strands of the same cable are **at risk**. Faults appear on the map (**OTDR faults** layer) until resolved, and move through Pending → Reviewed → Resolved with an audit entry each time. The original file is stored with every trace.

## Theme and typography

The UI uses Poppins (loaded via `next/font/google`) and a navy-chrome palette defined by CSS variables in `app/globals.css`. The sun/moon button in the top bar toggles dark mode; the choice is saved in `localStorage` (`tn-theme`), defaults to the OS preference, and is applied before first paint. In dark mode the street basemap is darkened with MapLibre raster paint (satellite imagery is unchanged).

Status colours are semantic and shared between the map markers/legend and record pills: green means commissioned/connected/active, blue means installed, amber means proposed or ambiguous, red means damaged, and neutral means planned, open, retired, or otherwise unspecified. The same meanings are preserved in dark mode with contrast-adjusted shades.

## API slice

The API is documented inline by its route structure:

- `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- `GET /api/projects`
- `GET /api/assets`, `POST /api/assets`, `PATCH /api/assets/{id}`
- `GET /api/exports/assets?format=geojson|csv|kml`
- `GET /api/strands`
- `POST /api/connections` (creates a proposal only; optional `terminationA`/`terminationB` record the equipment each strand end connects to — dome closure, FAT, ODF, FDT, OLT or customer end device)
- `PATCH /api/endpoints/{id}` (records a strand end's box location or termination equipment type)
- `PATCH /api/splitters/{id}` (commission/retire, edit proposed name/ratio, or record the customer served by each splitter output via `outputCustomers`)
- `GET /api/connections/list`
- `PATCH /api/connections/{id}` (commissions a proposal)
- `GET /api/connections/trace?endpointId=...`
- `GET /api/connections/trace?portId=...` (customer path trace; includes downstream/upstream estimated optical budgets from the documented path and the organization's configurable assumptions)
- `GET /api/surveys`, `POST /api/surveys`
- `PATCH /api/surveys/{id}` (start, save, submit, verify, or return for attention)
- `GET /api/operations/overview` (role-scoped queue totals, oldest active work, survey summary and recent activity)
- `GET /api/reports/incidents` (role-scoped incident report JSON or CSV using date, status and severity filters)
- `POST /api/incidents/routing` (admin-only staff account creation: name, unique email, initial password of 12+ characters, department role, and region/PoP coverage for Engineers; audited)
- `PATCH /api/incidents/routing` (admin-only staff routing/contact updates and account deactivation/reactivation; prevents deactivation when it would strand open incident assignments or unfinished surveys)
- `POST /api/account/password` (signed-in user changes their own password after verifying the current one; signs out other sessions). `DELETE /api/account/password` records that the user chose to keep an administrator-set password.
- `POST /api/admin/users/:id/password` (admin-only temporary password reset for non-admin users; signs the user out everywhere and is audited)
- `GET /api/portal/work` (department work queue; Engineers see only tickets assigned to them or open tickets in their region/PoP coverage). `PATCH /api/incidents/:id` accepts `CLAIM` to pick up a ticket: Support for Support-held tickets, NOC or covered Engineers for unstarted tickets in their department.
- `GET /api/incidents`, `POST /api/incidents`
- `PATCH /api/incidents/{id}` (team handoffs, Engineer work steps, customer links, contact attempts and customer confirmation outcomes)
- `GET /api/incidents/{id}/communications` (authorized, recent incident contact timeline)
- `GET /api/incidents/routing`, `PATCH /api/incidents/routing` (administrator-only team routing, staff WhatsApp number and opt-in)
- `GET /api/incident-sla`, `PUT /api/incident-sla` (administrator-only policy configuration and delivery status)
- `GET /api/incidents/routing`, `PATCH /api/incidents/routing` (administrator-only user role and Engineer coverage configuration)
- `GET /api/audit` (includes asset survey, incident workflow and routing events)
- `GET /api/inventory` (role-scoped catalog, location balances, movement history, reservations, and permitted incident/survey/project references)
- `POST /api/inventory` (manager-only item/location creation and receipt/transfer/adjustment; permitted stock issue/return/reserve/release actions; all operations are organization-scoped, transactionally validated, and audited)

All data routes require a valid signed session and scope lookups to that session's organization. Topology edits are restricted by role in the server handlers. Cable creation requires a strand count and creates two distinct endpoint records per strand. GeoJSON cable routes are stored separately from connectivity records.

## Backups

The Docker stack includes a `backup` service: a nightly `pg_dump` to `BACKUP_DIR` (default `./backups`) at `BACKUP_AT`, checked before it counts, keeping the newest `BACKUP_KEEP` (14), with an optional `BACKUP_COPY_COMMAND` to copy each dump off the server. `docker compose run --rm backup verify` restores the newest dump into a scratch database and reports row counts. See [docs/operations.md](docs/operations.md#backups) for copy-off setup and restoring.

For a one-off backup of the local development database:

```powershell
docker compose exec -T database pg_dump -U fiberops -Fc fiberops > fiberops.backup
```

The app stores no uploaded files outside the database. Keep `.env` safe separately: restoring without the original `SESSION_SECRET` signs everyone out, and without `WEBHOOK_SECRET_KEY` stored webhook secrets cannot be decrypted.

## Verification

```powershell
npm run lint
npm run build
npm test                  # unit tests, no database
npm run test:integration  # needs the database container running
```

`npm test` runs the unit tests (calculations, parsers, permissions, signing, address guards) without a database. `npm run test:integration` runs the integration suite against real PostgreSQL/PostGIS: it **drops and recreates** a separate `fiberops_test` database from the migrations on every run (it refuses any database whose name does not end in `_test`; point it elsewhere with `TEST_DATABASE_URL`) and calls the real route handlers with real sessions. It covers organization isolation on every list and by-id route, optimistic-concurrency 409s (including a simultaneous-edit race), one audit row per mutation and none on failure, nightly-job idempotency, closeout snapshot immutability and reopen history, webhooks end to end against a live receiver (signatures, retries, rotation, redirects, transaction rollback), feature switches and rate limits. Because it builds a database from scratch, it also proves the migration history works on a fresh server.

**Rate limits** (429 with `Retry-After`): OTDR analysis 20 per user per 10 minutes; webhook test sends 10 and redeliveries 30 per organization per minute; sign-in is throttled after 5 failures per email and address for 15 minutes. Limits are kept in memory per app process, which is correct for the single app container in `docker-compose.yml`; several app instances behind a load balancer would need a shared store.
