# P12 — Network monitoring as a NOC platform

Status: **audit done** (2026-11-25). **N1–N5 built** (2026-11-25).

## 1. What exists today (audit)

### Collection (scripts/nms-poller.ts → lib/nms/poller.ts)
| Source | What is read | Stored as history (`NmsSample`, raw 48 h → `NmsSampleRollup` hourly 90 d, daily 2 y) |
|---|---|---|
| ICMP | **one** echo per poll: reachable yes/no, RTT | `rttMs` |
| SNMP system / HOST-RESOURCES-MIB | sysName, sysDescr, uptime, CPU (average and busiest core), memory, disk | `cpuPct`, `memoryPct`, `diskPct` (cpuMax, uptime: latest only) |
| Vendor sensors (MikroTik) | temperature, fan, voltage, PSU | `temperatureC` (hottest); others latest only |
| IF-MIB | every interface: admin/oper status, speed, last change; traffic and error counters | monitored ports: `inBps`, `outBps`, `inErrorsPerMin`, `outErrorsPerMin` |
| SFP DOM | rx/tx light, module temperature | `rxDbm`, `txDbm`, `sfpTemperatureC` |
| OLT (Huawei, VSOL) | ONT status, light, last down cause | `NmsOnt`, `NmsOntEvent` |
| Device state machine | UP / DEGRADED / DOWN (two failed polls) | `NmsAlarm` + `NmsAlarmEvent` (timeline), availability from outage intervals |

Polling every device's own interval (default 60 s), 16 at once; live updates over server-sent events.

### Screens (app/nms-*.tsx, about 3,400 lines)
Overview tiles (state counts, alarms, availability this month), 24-hour network traffic, busiest-port
meters; device list (search, type and state filters); device dashboard (CPU/memory/disk meters,
sparklines, CPU, memory, response-time and temperature graphs, 1 h to 1 year); interface page
(traffic, errors, light, 95th percentile); bandwidth (per port, network total, CSV); alarms
(acknowledge, clear, notes, fibre impact, open incident); maintenance windows; alerts (e-mail,
Telegram, rules); availability reports; customer usage; ONTs and matching; NOC wall. Light and dark
theme throughout. Charts are the app's own SVG components (no chart library).

## 2. Gaps against the request

| Area | Gap | Kind |
|---|---|---|
| Performance | **No packet loss or jitter**: one echo per poll can only say up/down. | needs collection |
| Performance | No device response-time comparison; no availability trend by day | new views on existing data |
| Time ranges | Graphs start at 1 hour; **5 and 15 minutes** missing | API + UI |
| Data integrity | No "stale" marking when a device has not been polled for several intervals; unavailable vs zero not always distinguished in lists | UI + API |
| Overview | No monitored-interface count, no degraded-performance count, no fleet health table (CPU, memory, temperature, uptime, last poll across all devices) | new view |
| Bandwidth | Top **devices** (not only ports), top inbound vs top outbound separately | new view on existing data |
| Interfaces | No network-wide list of ports with errors or that changed state recently | new view |
| Alerts | Events feed exists for the watcher only; no "recent events" history widget | new view |
| Filters | Device list filters: name, type, state; **no vendor or location (site)** | UI |
| Navigation | Device ↔ port ↔ alarm links exist; fleet widgets must link the same way | UI |
| Scale | Overview recomputes bandwidth from samples; fine for tens of devices, needs care for hundreds | API |

## 3. Grafana: assessment

**Compatible with the data:** all history is in PostgreSQL (`NmsSample`, `NmsSampleRollup`), which
Grafana reads natively. No change to the poller would be needed.

**Against embedding it in FiberOps as the main dashboard:**
1. **Multi-tenancy.** FiberOps is sold per organization (P11). Grafana would see every
   organization's rows unless each query filters by organization and the filter cannot be changed by
   the viewer; a dashboard variable is not a security boundary. Safe options (one Grafana org per
   FiberOps organization, or row-level security in PostgreSQL) are sizeable work.
2. **Sign-in.** Embedding needs anonymous access or an auth proxy tied to FiberOps sessions,
   modules, roles and suspension. Anonymous embedding would expose the data to anyone with the URL.
3. **Another service** to run, upgrade and secure at the PoP, with its own users.
4. **Duplication.** Everything requested (time ranges, drill-down, comparisons, top-N, trends) can be
   built on the existing APIs and charts, with FiberOps permissions, modules and live updates intact.

**Where it does add value:** ad-hoc exploration by an engineer (custom queries, overlaying any
metrics, very long ranges) for **one** organization — the operator's own network.

**Decision (recommended):** build the NOC experience natively (N1–N4). Offer Grafana as an
**optional operator add-on** (N5): a docker-compose profile, a read-only PostgreSQL role that can
read only the monitoring tables through views filtered to one organization, provisioned dashboards
(device health, interfaces, bandwidth, latency/loss, availability) with the requested time ranges,
and an "Open in Grafana" link for the platform operator. Not embedded for customers' organizations.

## 4. Plan (slices)

| Slice | What | Data |
|---|---|---|
| **N1** | **Collection and integrity**: ping bursts (several echoes per poll) → packet loss and jitter stored as history; 5 and 15 minute ranges; freshness ("stale" after 3 missed polls) on devices and in APIs | new samples `lossPct`, `jitterMs` |
| N2 | **NOC dashboard**: fleet overview (devices, online/offline/degraded, monitored interfaces, availability), fleet health table (CPU, memory, temperature, uptime, latency, loss, last poll; sortable, colour-coded, stale marked), filters by state, type, vendor, site; every row opens the device | existing |
| N3 | **Performance and bandwidth analytics**: response-time and loss comparison across devices, availability trend by day, top devices and top ports by in / out, ports with errors, recent state changes, recent events feed | existing + N1 |
| N4 | **Drill-down polish**: expand any graph full-screen, range picker shared across a page, alarm → device → port navigation everywhere, history links | — |
| N5 | **Grafana add-on (optional)**: as in §3 | read-only views |

Every number comes from collected data; missing values show as "—" with the reason (not polled yet,
not reported by the device, stale), never as zero.

## 5. N1 as built (2026-11-25)

- **Ping bursts** (lib/nms/ping.ts): each poll sends `NMS_PING_COUNT` echoes (default 4, 1–10; 1 is the
  old single echo), one second apart, using only count and timeout options so Windows, Linux and the
  Alpine (busybox) image behave the same. From the replies: reachable, average round trip, **packet
  loss** (echoes without a reply) and **jitter** (average change between consecutive replies).
- Stored on the device (`lastLossPct`, `lastJitterMs`; migration `20261129090000_nms_ping_quality`) and
  as history (`lossPct` every burst, including 100 %; `jitterMs` when two or more replies). Rolled up
  hourly and daily like every other metric.
- **Alarms** `PACKET_LOSS` (default 10 %, clears at 2 %; MAJOR from 50 %) and `HIGH_LATENCY` (default
  150 ms, clears at 100 ms), after the usual hold time, only while some echoes come back (no replies is
  "device down"). Limits under Monitoring → Settings; recoveries notified like the others.
- **Device dashboard**: packet loss and jitter tiles with sparklines and status, and loss / jitter
  graphs.
- **5 and 15 minute ranges** on the device dashboard and interface page (`?minutes=` on the samples and
  interface-summary APIs); raw samples in 10-second buckets for an hour or less, so each poll is its own
  point.
- **Freshness**: devices and device details carry `stale` and `dataAgeSec`. Stale = enabled and not
  polled for three intervals plus a minute (or never). The device list shows STALE; the dashboard says
  how old the figures are and that they are the last known.

## 6. N2 as built (2026-11-25): fleet overview and health table

- **Overview, second row** (app/nms-overview.tsx): registered devices (answering / down), interfaces
  up of present ones and how many keep traffic history (`totals` from `GET /api/nms/devices`), and three
  clickable counts that filter the table: **needs attention** (down, alarming, stale or any figure over
  its limit), **performance issues** (answering but loss, latency, CPU, memory or temperature over the
  limit) and **stale data**. Every tile has a coloured top bar by status.
- **Fleet health table** (app/nms-fleet.tsx, replaces the device list): state (with STALE), device
  (type, vendor, model, address, alarm and maintenance badges, last error), site, response time, packet
  loss, jitter, CPU and memory as bars, hottest temperature, ports up, uptime, last poll. Each figure is
  coloured against the organization's alarm limits (green / amber near the limit / red over it); jitter
  uses 30 and 100 ms as guides. Devices that do not answer show "—" for CPU, memory and temperature
  instead of their last values. Every column sorts; figures that are missing always sort last.
- **Filters**: search (also vendor), type, state, **vendor**, **site**, **health** (needs attention,
  performance issues, stale), and "Clear filters". Rows open the device as before.

## 7. N3 as built (2026-11-25): analytics

"Analytics" in the Network monitoring header opens a panel (app/nms-analytics.tsx) fed by
`GET /api/nms/analytics?hours=1|6|24|168|720` (lib/nms/analytics.ts). Raw samples up to 6 hours, hourly
summaries up to 90 days, daily beyond; all grouping is done in the database. Refreshes every minute.
- **Response time by device**: average round trip as a bar coloured against the latency limit, a tick
  at the 95th percentile and a dashed line at the limit; average and 95th figures, loss and jitter.
  Worst first; devices without replies in the range say so.
- **Network availability, last 30 days**: one column per local day, devices weighted by monitored time,
  planned maintenance excluded, target line; hover for outages, minutes down and the worst device;
  click a day to open that device.
- **Top inbound ports** and **top outbound ports** separately (average with peak, share of port speed),
  and **top devices** by traffic over their monitored ports (inbound and outbound split).
- **Ports with errors** (average and peak per minute, and now), **port state changes** (came up, went
  down, disabled) and **recent events** (alarm timeline with who acknowledged or noted).
- Every row opens the device, and port rows open the port.

Also fixed: after reading an OLT, ONTs not seen were marked REMOVED by comparing their database-stamped
`seenAt` with the app's clock; with the database clock slightly behind (Docker on Windows) ONTs just
seen could be removed and "went offline" missed. The cut-off now comes from the database clock.

## 8. N4 as built (2026-11-25): drill-down

- **Expand any graph** (app/nms-charts.tsx): every monitoring graph has "Expand", which opens it large
  (with its statistics panel, table view and zoom) and its own time range, 5 minutes to 1 year. Escape or
  a click outside closes it.
- **One range per device page, remembered**: the device dashboard and its port views share one time
  range; it is now kept in the browser when moving between devices (it used to reset to 1 hour).
- **Device availability** on the device dashboard (`GET /api/nms/devices/:id/availability`,
  lib/nms/device-availability.ts): last 24 hours, 7 and 30 days with outages, time down and longest
  outage, counted exactly like the availability report; and the recent outages, an open one "so far".
- **Links everywhere**: the in-app NOC wall now opens the device (and port) from its alarms, devices not
  up and busiest ports; wall TV links stay read-only. Together with N2 and N3, every fleet row, analytics
  row, alarm, event and port change leads to the device or port it is about.

## 9. N5 as built (2026-11-25): optional Grafana add-on

For the platform operator's own network; not embedded in FiberOps and not offered to customers'
organizations (§3). Off unless started.

**What it is**
- `npm run grafana-db-role` (scripts/grafana-db-role.ts) creates the database role `fiberops_grafana`
  and the schema `grafana` with four views **filtered to one organization** (GRAFANA_ORG_ID, default the
  platform operator's): `devices`, `interfaces`, `alarms`, and `series` (raw samples for about 48 hours,
  hourly summaries to 90 days, daily before that — one series for any range). The role can read only
  those views: no customers, billing, credentials or other organizations; read-only transactions; 30 s
  statement timeout. Tested: reading the real tables is refused ("permission denied"), writing is refused.
  `-- --drop` removes the views and the role's access (run it before a migration that changes a column
  these views use, then run the script again).
- docker-compose profile `grafana`: `grafana-setup` (runs the script) and `grafana`
  (grafana/grafana-oss 11.3.0) on **127.0.0.1:GRAFANA_PORT** (default 3003) with its own admin sign-in,
  no anonymous access, no sign-up, no embedding. Grafana starts only after the setup succeeds, and the
  setup refuses a missing or weak GRAFANA_ADMIN_PASSWORD, so Grafana never runs with admin / admin.
  Deployments without the profile need none of the Grafana variables.
- Provisioned (docker/grafana): the "FiberOps" PostgreSQL data source and three dashboards in a FiberOps
  folder, refreshing every minute, any Grafana time range (5 minutes to 30 days and beyond):
  - **Network overview** (home): devices up / down / degraded / stale, critical and major alarms,
    interfaces up; device health table coloured like FiberOps (click a device); response time, packet
    loss and jitter by device; network traffic over the counted ports; busiest ports now (click a port);
    open alarms.
  - **Device** (pick a device): state, uptime, response time, loss, CPU, memory; CPU and memory,
    response time and jitter, loss, temperature and storage graphs; interfaces (click one); alarms in the
    range.
  - **Interface** (pick device and interface): status, speed, traffic now, errors; traffic in above / out
    below, errors, SFP light.
- FiberOps shows a **Grafana** button in Network monitoring to the platform operator only, when
  `GRAFANA_URL` is set.

**Turning it on (server)**: set GRAFANA_DB_PASSWORD (16+), GRAFANA_ADMIN_PASSWORD (12+) and GRAFANA_URL
in `.env`, then `docker compose --profile grafana up -d`. Open Grafana through an SSH tunnel
(`ssh -L 3003:127.0.0.1:3003 server`) or your reverse proxy with its own sign-in.

Verified on the test database with Grafana 11.3.0: data source connects as the restricted role, the three
dashboards load, unauthenticated requests are refused, and all 44 dashboard queries run (also through
Grafana's own query API).

## 10. Fixes after first use (2026-11-25)

- **NOC wall layout**: fixed regions instead of a free 3-column flow — alarm board (two thirds, left);
  devices not up and shift handover (right); PON health and busiest ports along the bottom. Rows share a
  height, long lists scroll inside their panel, panel headings carry counts, and in full screen and on TV
  links the wall fits exactly one screen. "Wall displays" moved into a closed "Manage wall displays"
  section. Checked by screenshots at 1920×1080 and 1366×768.
- **Implausible port speeds**: some OLTs report port speeds of a few bits per second (VSOL GPON0/1 as
  5 b/s), which made utilisation billions of percent and raised a false HIGH_UTILIZATION alarm. Speeds
  under 1 Mb/s are now treated as unknown (`plausibleSpeed` in lib/nms/snmp.ts).
- **Port names flipping**: when a busy OLT did not answer the ifXTable walk, every port was renamed to its
  long ifDescr ("Huawei-MA5800-…-GPON_UNI 0/3/2") and port descriptions were wiped for that poll. The
  poller now keeps the known name and description when ifXTable did not answer.

## 11. Live counters, handover workflow, heartbeat (2026-11-25)

- **Live counters** (app/live-number.tsx): every live count on the NOC wall and the Network monitoring
  overview rolls to its new value and shows a floating +N / −N chip — green when the change is good,
  red when bad (e.g. ONTs online −1 is red, critical alarms +1 is red), grey for totals. No animation on
  the first value; "reduce motion" respected. In the app the wall also refreshes on every live event
  (within a second) instead of only every 15 seconds; TV links refresh on the timer.
- **Wall tiles**: Critical alarms · Major alarms (+ minor / warning) · **Devices up / total** (and how
  many down) · **ONTs online / total** (and % online) · ONTs offline · Weak light (≤ −27 dBm).
- **Shift handover** (lib/nms/handover.ts, migration `20261129120000_handover_resolve`):
  - **Done** takes a note off the wall and records who and when; it stays in the day's history and can
    be reopened. "N done today" under the list.
  - **Important** (star): pinned at the top in red.
  - **Delete** only for a note written by mistake: its author within an hour, or an administrator;
    otherwise "mark it done instead". Every action is audited.
  - **History** (every day kept): previous / next day or a date, each note with who wrote it, whether it
    was done and by whom; **CSV** per day (`/api/nms/handover/export?day=`).
- **Poller heartbeat**: when no enabled device has been polled for 3 minutes the wall shows a pulsing red
  banner "Monitoring is not updating … the figures below are the last known".
- **Latest events** strip under the tiles: the last 8 alarm events (opened, reopened, acknowledged,
  cleared, notes) with time; in the app each opens its device.

## 12. Ping watch and voice alerts (2026-11-25)

- **Ping watch** (lib/nms/ping-watch.ts, app/nms-ping-watch.tsx; tables `NmsPingTarget`,
  `NmsPingTargetEvent`, migration `20261129150000_ping_watch`): IP addresses the NOC wants on the wall —
  customers' addresses and special services or devices that are not monitored devices. Each has a name,
  an **icon** (16: home, business, server, router, switch, OLT, Wi-Fi, tower, radio link, CCTV, VoIP,
  firewall, upstream, power/UPS, storage, display), an optional group and an optional customer.
- Checked by the poller in its own 5-second loop: each address every 30 s with a 3-echo burst. **DOWN
  after two failed checks in a row**, UP on the first reply; every change kept as an event (90 days) and
  pushed to open walls at once. Only organizations with the monitoring module (not suspended). At most 300
  addresses; IPv4 only, not loopback, multicast or broadcast.
- **On the wall**: a band of cards under the tiles — green with latency (and loss) when up, red and pulsing
  with "down for …" when down (down first), grey while the first checks run; up / down counts are live.
  "Manage" (NOC engineers and administrators, in the app): add, edit, pause / resume, remove, icon picker,
  group suggestions, customer search. API: `/api/nms/ping-targets` (GET, POST), `/api/nms/ping-targets/:id`
  (PATCH, DELETE); all changes audited.
- **Also on the Network monitoring screen**, under the overview tiles (same cards, counts and Manage), not only
  on the NOC wall.
- **Voice alerts**: "Voice on" on the wall says "Alert: <name> is down." and "<name> is back up." for
  devices and ping-watch addresses (the browser's own speech, en-GB; at most six lines at a time, then
  "and N more changes"). Works on TV links too; the setting is kept per browser.

## 13. Ping watch records and report (2026-11-25)

- **Exact times**: a DOWN is recorded at the **first failed check** (when it really stopped answering),
  not at the second check that confirms it; UP at the first reply (`NmsPingTarget.firstFailAt`).
  Pausing and resuming are recorded (PAUSED / RESUMED) and paused time is not counted as down.
- **Hourly statistics** per address (`NmsPingTargetHour`, migration `20261129180000_ping_watch_report`,
  kept 90 days like the changes): checks, failed checks, response-time sum / count / worst, loss.
- **Report** (`GET /api/nms/ping-targets/:id/report?days=1|7|30`, lib/nms/ping-report.ts; click a card on
  the wall or Network monitoring, or "Report" in Manage): status now and since when (with last check);
  availability for 24 h, 7 and 30 days with outages, time down, longest outage and average time back;
  an hourly chart of average and worst response time with failed-check bars; every outage in 30 days —
  stopped responding, came back (or "still down"), down for — and the paused periods; **CSV** of the
  outages (`&format=csv`).
- **Cards**: 24-hour availability under the address, and a **FLAPPING** badge when an address went down
  three or more times in 24 hours (an unstable link, power or radio rather than one fault).
