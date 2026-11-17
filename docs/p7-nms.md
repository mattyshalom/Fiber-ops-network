# P7 — Network Monitoring (NMS) for active equipment

**Status:** N1–N3 built 2026-11-16/17 (§13, §16, §17); N6 reports, long-term history and
load test built 2026-11-17 (§18; the VSOL profile waits on its walk); N4, N5, N7 not started.
**Scope:** Live monitoring of core routers, switches, OLTs and customer ONTs, with
alarms, notifications, and a link from every alarm to the fibre records the app
already holds.
**Follows:** P6 speed fixes (must be verified first, see §11).
**Later phases:** team chat (P8), staff KPIs (P9). Both reuse the live-update
and notification parts built here.

## 1. Goal

Tell the NOC within about a minute when something in the active network fails,
tell the right people through the right channel, and say **what probably broke
and who is affected**, not only which device stopped answering.

General-purpose monitors (IP Monitor, PRTG, Zabbix) report "47 ONTs down". This
app also knows the fibre behind each ONT: which splitter, FAT, closure and
feeder strand it hangs off. So it can report "fibre fault likely between
CL-0142 and FAT-0310, 47 customers affected" as **one** alarm, open an incident
with the customers already attached, and suggest the OTDR launch point. That is
the reason to build this inside the app rather than run a separate tool.

## 2. What will be monitored

| Equipment | Count | Vendors | How |
|---|---|---|---|
| Core routers | 5 | MikroTik CCR2004, CCR2116 (RouterOS v7) | Ping + SNMP |
| Switches | 20 | to confirm (§12) | Ping + SNMP |
| OLTs | 6 | Huawei, ZTE, VSOL | Ping + SNMP (ONT tables) + SNMP traps |
| ONTs | ~1,000 | behind the OLTs | Read from the OLT; not polled directly |

ONTs are read **through the OLT**: the OLT knows each ONT's state, last-down
cause and received light level. Polling 1,000 customer devices directly is
neither needed nor usually possible (they sit behind NAT/PPPoE).

## 3. What is collected

| Item | From | Every | Used for |
|---|---|---|---|
| Reachable / round-trip time / loss | ping (`fping`) | 30 s | device up/down |
| Uptime | SNMP `sysUpTime` | 60 s | reboot detection |
| Interface state | SNMP IF-MIB `ifOperStatus`, `ifAdminStatus` | 60 s | port/uplink down |
| Traffic, errors | SNMP IF-MIB `ifHCIn/OutOctets`, `ifIn/OutErrors` | 60 s (monitored ports only) | graphs, utilisation, error alarms |
| CPU, memory, temperature | vendor MIBs / HOST-RESOURCES | 5 min | health alarms |
| ONT state + last down cause | OLT vendor MIB table walk | 60 s | ONT LOS / dying gasp / offline |
| ONT received power (and OLT-side) | OLT vendor MIB | 5 min | low-light warnings, trends |
| Events pushed by devices | SNMP traps (UDP) | immediate | faster detection |

**Last down cause matters most.** "Dying gasp" means the customer's ONT lost
power (house power, unplugged): not a fibre fault, and no truck needed. "LOS"
means loss of light: a fibre problem. Treating the two differently is what
keeps a power cut in one estate from looking like a fibre cut.

Only ports marked **monitored** (uplinks, OLT PON ports, core links) store
traffic history; all ports still report up/down. This keeps the data volume
small enough for the existing PostgreSQL (§7.3).

## 4. Vendor support (needs real data from your OLTs)

Each vendor reports ONT data through its own SNMP tables, and the exact layout
changes between models and firmware. The poller therefore uses a **vendor
profile**: a small file listing which tables to read and how to decode them.
Profiles are written and tested against real output from your OLTs, the same
way OTDR `.sor` support waits on real `.sor` files.

| Vendor | Typical models | Expected method | Risk |
|---|---|---|---|
| Huawei | MA5600T / MA5800 | SNMP, Huawei GPON MIBs (ONT run state, last down cause, optical DDM) | Low: well documented |
| ZTE | C300 / C320 / C600 | SNMP, ZTE GPON MIBs (ONU phase state, optical power) | Low–medium: table layout differs between C300 and C600 |
| VSOL | V1600 series | SNMP where the firmware supports it; otherwise read-only CLI over SSH/Telnet | **Medium–high**: SNMP coverage varies by firmware |

What I need is in §12: an `snmpwalk` of one OLT of each vendor (and the model
and firmware version). With those, the profiles and their tests are built from
real responses. No OID is trusted until it is checked against a walk.

## 5. Alarms

### 5.1 Alarm types

| Alarm | Raised when | Default severity |
|---|---|---|
| Device down | no ping reply and no SNMP reply for 2 consecutive cycles (~60–90 s) | Critical (router, OLT), Major (switch) |
| Device rebooted | uptime went backwards | Warning |
| Interface down | monitored port oper-down while admin-up | Major (uplink/core), Minor (other) |
| High utilisation | monitored port > 85 % for 10 min | Warning |
| Interface errors | error rate above limit for 10 min | Warning |
| High CPU / temperature | above limit for 10 min | Warning / Major |
| ONT loss of light (LOS) | OLT reports LOS / offline with LOS cause | Minor per ONT; grouped (§6) |
| ONT dying gasp | OLT reports power-off cause | Info per ONT; grouped as possible power outage |
| ONT low light | received power below warning limit (default −25 dBm, critical −27 dBm, taken from the organization's optical budget settings) | Warning / Major |

Every alarm has a lifecycle **Open → Acknowledged → Cleared**. It records who
acknowledged it and when, so response times can later feed the staff KPIs
(P9). An alarm clears by itself when the condition goes away; a short
"flapping" guard stops a port that bounces every minute from paging anyone 30
times.

### 5.2 Noise control

- **Dependencies:** each device can have a parent (switch → router, ONT → OLT
  PON port). When a parent is down, its children's alarms are attached to the
  parent's alarm instead of being sent separately.
- **Maintenance windows:** planned work on a device, PoP or OLT port
  suppresses notifications for its duration (alarms are still recorded).
- **Grouping:** see §6.

## 6. Fibre correlation (the part other tools cannot do)

1. **Link ONTs to customers.** When an OLT is added, its ONTs are discovered.
   Each ONT is matched to a customer by the description configured on the OLT
   (usually the account number) or by serial number. Unmatched ONTs are listed
   for someone to match once.
2. **Link OLT PON ports to fibre.** Each PON port is linked to the feeder
   strand it lights at the PoP (a strand end the app already records).
3. **Group LOS events.** ONT LOS events arriving within a short window (default
   2 minutes) are grouped. For each affected customer the app already knows
   the route to the PoP (the service tracer from P6 fix 1). The app finds the
   furthest-upstream point that **all** the affected ONTs share and below which
   **every** ONT is down:
   - all ONTs behind one splitter down, others on the PON fine → fault between
     that splitter and the next upstream point;
   - all ONTs on the PON port down → fault on the feeder, or the PON port itself
     (checked against the OLT port state);
   - scattered single ONTs → individual drop faults, no grouping.
4. **Dying gasps grouped the same way** become one "possible power outage in
   area X" alarm, not a fibre alarm.
5. **One root-cause alarm** carries the affected customers, the suspected
   segment drawn on the map, and a button to open an **incident** (the existing
   incident module), with customers attached and the suggested OTDR launch
   strand filled in.

Results depend on the fibre records being complete. Where a customer's route is
incomplete, the alarm says so instead of guessing.

## 7. How it is built

### 7.1 Parts

```
 OLTs / routers / switches
   │  ping, SNMP polls          │ SNMP traps (UDP)
   ▼                            ▼
 nms-poller (new plain-script worker, like the P5 workers)
   │ writes device state, samples, alarms
   │ NOTIFY on every state change
   ▼
 PostgreSQL ── LISTEN ──► app: /api/live/stream (server-sent events) ──► browsers (live)
   │
   └── alarm outbox ──► nms-notifier worker ──► Telegram / email / WhatsApp
```

- **No Redis**, in line with the plain-scripts decision. Live updates use
  PostgreSQL `LISTEN/NOTIFY` and server-sent events from the app. The same
  channel will carry chat messages in P8.
- **Poller:** Node.js, `net-snmp` (SNMP v1/v2c/v3 and traps), `fping` for
  ping sweeps. Runs as a new `nms-poller` service in `docker-compose.yml`.
- **Read-only.** The NMS never changes device configuration (no SNMP SET, no
  CLI configuration). SNMPv3 (authenticated, encrypted) is preferred; v2c
  community strings are accepted. All credentials are encrypted at rest with
  the existing webhook secret encryption (`lib/webhooks/crypto.ts`).
- **Allowed networks:** the poller only contacts addresses inside management
  networks an administrator has listed (e.g. `10.20.0.0/16`). This stops the
  device list being used to probe other networks.

### 7.2 Hosting

Where the app will run is not decided, so the poller is built with two output
modes:

- **Local** (first): the poller writes straight to the database. Use when the
  app server can reach the management network.
- **Remote agent** (later slice, if the app runs in the cloud): the same poller
  runs on a small machine at a PoP, inside the management network, and sends
  results to the app over HTTPS with an agent token. Devices never need to be
  reachable from the internet.

### 7.3 Data and retention

New tables (all organization-scoped like the rest of the app):

| Table | Holds |
|---|---|
| `NetworkDevice` | name, kind (router/switch/OLT/ONT), vendor, model, management address, encrypted SNMP credentials, poll interval, parent device, linked PoP/FAT asset, linked customer (ONTs), OLT port and ONT id, current state |
| `DeviceInterface` | interface index, name, description, speed, state, monitored flag, linked fibre strand end (PON ports, core links) |
| `DeviceSample` | time-series values (traffic, errors, CPU, temperature, light levels), partitioned by day |
| `NmsAlarm` | type, severity, state, device/interface, opened/acknowledged/cleared times and users, parent (root-cause) alarm, linked incident |
| `MaintenanceWindow` | target (device, PoP, OLT port), start, end, reason |
| `AlertRoute` | which severities go to which people or groups, through which channels, escalation delay |
| `AlertDelivery` | notification outbox with retry, like the webhook delivery queue |

Volume estimate at your size: about 200 monitored ports and 31 devices sampled
each minute, plus 1,000 ONT light readings every 5 minutes, comes to roughly
1.5 million rows per day. Raw samples are kept 2 days, 5-minute averages 30
days, hourly averages 1 year; old daily partitions are dropped, not deleted row
by row. That fits the current PostgreSQL without TimescaleDB.

### 7.4 Notifications

| Channel | How | Status |
|---|---|---|
| **Telegram** | Telegram Bot API. Each user links their account by sending a one-time code to the bot; a NOC group chat can also be added. | Can be built now; free; needs a bot created with @BotFather |
| **Email** | SMTP (any provider: Google Workspace, Zoho, Microsoft 365, your mail server) | Needs SMTP details. This also completes the SLA emails, which today stop at "provider not selected". |
| **WhatsApp** | Reuses the Twilio and Meta WhatsApp senders already in the app (SLA alerts). Business-initiated WhatsApp messages need a pre-approved template. | Waits for a WhatsApp provider. Built as a pluggable channel. |
| In-app | live alarm banner and sound on the NMS screen | Built with the dashboard |

**Escalation:** an alarm goes to the on-duty group for its severity. If no one
acknowledges it within the set time (default 10 minutes for Critical), it goes
to the next level (e.g. NOC supervisor). Clears are sent too, so people know
when to stand down. Each person chooses their channels and quiet hours; Critical
alarms ignore quiet hours.

### 7.5 Screens

- **NMS dashboard:** up/down/warning counts, open alarms (acknowledge, assign,
  comment, open incident), recent changes, live without refresh.
- **Device list and detail:** state, uptime, interfaces, traffic and error
  graphs, CPU/temperature, alarm history, availability %.
- **OLT view:** PON ports with ONT counts online/offline/low-light, a light-level
  spread per port, ONT list with last down cause.
- **Map overlay:** PoPs and FATs coloured by the state of the ONTs they serve;
  suspected fault segments drawn on the cable.
- **Customer drawer:** the customer's ONT state, light level, last down cause
  and recent history. This is the answer a field engineer currently has to ask
  the NOC for; in P8 the same card appears in chat.
- **Availability report:** uptime per device and per customer for a period,
  exportable (CSV), for SLA reporting.

## 8. Permissions

| Role | Can |
|---|---|
| Admin | add devices and credentials, allowed networks, alert routes |
| NOC | view all, acknowledge/clear alarms, maintenance windows, match ONTs to customers |
| Field engineer | view devices, alarms and customer ONT state; acknowledge alarms assigned to them |
| Others | view dashboard (read-only), if enabled for the organization |

A feature flag `NMS_ENABLED` turns the module on per deployment, like the P5 flags.

## 9. Testing without your hardware

- **Device simulator:** a script that acts as an OLT with 1,000 ONTs (and as
  routers/switches) over SNMP, replaying the walks you provide, and lets a test
  pull the plug on chosen ONTs, splitters or ports. Used for automated tests of
  polling, alarms, grouping and notifications, and for load testing at 2× your
  size.
- **Correlation tests:** generated fault scenarios on the synthetic networks
  from the P6 performance tests (cut a feeder, a distribution cable, a drop;
  power cut over an area), checked for the right root cause and affected list.
- **Pilot:** one real OLT and its routers/switches first, watched side by side
  with your current monitor for a week, before the rest.

## 10. Delivery in slices

| Slice | Delivers | Needs from you |
|---|---|---|
| N1 ✅ | Devices (add, CSV import), ping + SNMP polling of routers, switches, OLTs; device list/detail with graphs; simulator | Router/switch vendors; SNMP enabled on one test device (for the pilot) |
| N2 ✅ | Alarms, live dashboard, acknowledge/clear, maintenance windows, dependency suppression | — |
| N3 ✅ | Notifications: Telegram, email, WhatsApp-ready; escalation; user preferences | Telegram bot; SMTP account |
| N4 | OLT/ONT: Huawei and ZTE profiles, ONT discovery and customer matching, light levels, LOS/dying gasp, trap receiver | `snmpwalk` output per vendor (§12) |
| N5 | Fibre correlation: PON-port-to-fibre links, grouped root-cause alarms, incident creation, map overlay, customer drawer | — |
| N6 (partly ✅) | VSOL profile (SNMP or CLI) — waiting; availability reports ✅, retention/roll-ups ✅, load test at 2× size ✅ (§18) | VSOL walk / CLI output |
| N7 | Remote poller agent (only if the app is hosted outside the management network) | Hosting decision |

Each slice ships behind `NMS_ENABLED`, with tests, like P5.

## 11. Before starting

1. **Verify the P6 speed fixes** (indexes, trace endpoint, strand list, OTDR):
   integration tests and re-measurement on the large test organization. Needs
   Docker working. Live dashboards need the web server responsive, and today
   one heavy request blocks all others.
2. Add the new dependencies: `net-snmp`, `pg` (for `LISTEN`), `nodemailer`,
   and `fping` in the worker image.

## 12. What I need from you

1. **An `snmpwalk` from one OLT of each vendor**, with model and firmware
   version. For example, from a machine on the management network:
   ```sh
   snmpwalk -v2c -c <community> -On <olt-ip> .1.3.6.1.2.1     > huawei-std.txt
   snmpwalk -v2c -c <community> -On <olt-ip> .1.3.6.1.4.1     > huawei-vendor.txt
   ```
   Then replace the community string, public IPs and customer names in the
   files (or tell me which fields to ignore) before sending. Include at least
   one PON port with an online, an offline (LOS) and a powered-off ONT.
2. **Router and switch vendors/models** (e.g. MikroTik, Cisco, Juniper, Huawei)
   and whether SNMP is enabled on them (v2c or v3).
3. **What the ONT description on your OLTs contains**: is it the customer
   account number? This decides how ONTs are matched to customers.
4. **Do customers' ONTs/routers report to a TR-069/ACS server** (e.g. GenieACS)
   today? If so, it can add data (Wi-Fi state, firmware) later.
5. **For notifications:** who is on NOC duty and when, who the escalation goes
   to, a Telegram bot (I'll give the steps), and SMTP details when ready.

## 13. N1 as built (2026-11-16)

- **Data:** `NmsDevice`, `NmsInterface`, `NmsSample` (migration
  `20261116120000_nms_devices`). Allowed networks live in
  `Organization.settings.nms`.
- **Poller:** `scripts/nms-poller.ts` → `lib/nms/poller.ts`. Reads the SNMPv2-MIB
  system group and IF-MIB ifTable/ifXTable (64-bit counters when present).
  Rates handle counter wraps and reboots. Devices are claimed before polling,
  so two poller copies never poll the same device.
- **API:** `/api/nms/devices` (list, add), `/api/nms/devices/:id` (detail,
  edit, delete), `…/poll`, `…/samples`, `/api/nms/devices/import`,
  `/api/nms/interfaces/:id` (history on/off), `/api/nms/settings`.
  Administrators manage; NOC engineers poll on demand and choose history;
  every role can view. Everything is organization-scoped and audited.
- **Screen:** `app/nms-workspace.tsx`: state tiles, filterable list, device
  detail with interfaces, and response-time and traffic graphs.
- **Simulator:** `lib/nms/simulator.ts` (used by the integration tests) and
  `npm run nms-simulator`.
- **Tests:** `tests/unit/nms/nms.test.ts` (addresses, state rules, counter
  rates, value decoding, ping output, credentials, CSV);
  `tests/integration/nms.test.ts` (API rules and the poller against the
  simulator: up, port down, down after two silent polls, degraded on wrong
  credentials, allowed-network skip, import, delete).

Deliberate differences from the design above:

- **Ping uses the system `ping` command, one address at a time**, not
  `fping`. This is enough for about 30 devices; switch to `fping` if ping
  becomes the bottleneck.
- **The screen refreshes every 15 seconds.** Push updates (`LISTEN/NOTIFY` and
  server-sent events) come with alarms in N2.
- **Raw samples are kept 48 hours;** there are no roll-ups or partitions yet
  (N6). With 200 ports keeping history, polled every minute, that is about
  2.3 million rows (four values per port per poll). PostgreSQL handles this,
  but roll-ups should come before history is turned on much more widely.
- **CPU and memory come from the standard HOST-RESOURCES-MIB** (average
  processor load; RAM used ÷ size), which RouterOS and most switches support.
  Devices without it simply show none. **Temperature, voltage, fans and power
  supplies are not read yet**: on MikroTik they come from MIKROTIK-MIB's health
  table, added once a walk from one of the CCRs is available (§14).
- **IPv4 management addresses only.**

## 14. MikroTik CCR2004 / CCR2116 (core routers)

Monitored through standard MIBs: reachability, uptime and reboots, every
interface (state, speed, traffic, errors), CPU, memory and storage (flash).

**Built from a real CCR2004-16G-2S+ walk (RouterOS 7.25.1, 2026-11-17)**
(`lib/nms/mikrotik.ts`, read only when sysObjectID is under 14988):

| What | Where (MIKROTIK-MIB) | Checked against the walk |
|---|---|---|
| Health sensors | gauge table `.14988.1.1.3.100.1`: name, value, unit | `cpu-temperature` 44 °C = the older `.1.1.3.11.0` 440 (tenths) |
| SFP diagnostics | optical table `.14988.1.1.19.1.1`, per port | sfp-sfpplus1-OLT: rx -6.04 dBm, tx -6.13 dBm, 39 °C, 3.27 V, 17 mA, 1310 nm, HG GENUINE MXPD-243S |
| Loss of signal | optical column 3 = 1 | sfp-sfpplus2 reports rx loss with rx power 0: shown as "no light", never as 0 dBm |
| Storage | HOST-RESOURCES-MIB "system disk" | 30 MiB of 128 MiB used = the 98 MiB free in `/system resource` |

Shown on the device screen: temperature and storage in the facts, a
**Light (rx / tx)** column for every SFP with the module details on hover, and a
light graph for any SFP (kept for every port with diagnostics, monitored or not).
Alarms, with limits under Settings: **High temperature** (device 75 °C, SFP
70 °C), **Low light** (received light at or below -18 dBm on a port that is up)
and **Storage nearly full** (90 %). A port that goes down while its SFP reports
loss of signal says "No light received" in its alarm.

Not yet confirmed: the CCR2004 in the walk reports no fans or power supplies.
Gauge units other than °C (rpm, volts, amps, watts, status) are read and shown
as "unconfirmed", and no alarm uses them, until a walk from a CCR2116 (which has
fans and two power supplies) confirms the units and the status codes.

**Turning on read-only SNMP** (RouterOS v7; try it on one router first):

```
/snmp community add name=<read-only-community> addresses=<NMS server IP>/32 read-access=yes write-access=no
/snmp set enabled=yes
```

- Restrict or disable the built-in `public` community; it answers any address
  by default.
- For SNMPv3 instead, add the community with `security=private`,
  `authentication-protocol=SHA1`, `encryption-protocol=AES` and both
  passwords (8+ characters). In the NMS choose v3, user = the community name,
  SHA / AES-128.
- If the router's input firewall drops by default, allow UDP 161 from the NMS
  server only.

**Walk needed** (from a machine allowed by the community; replace the
community and address in the files before sending):

```sh
snmpwalk -v2c -c <community> -On <router-ip> .1.3.6.1.2.1.1          > ccr-system.txt
snmpwalk -v2c -c <community> -On <router-ip> .1.3.6.1.2.1.25         > ccr-host-resources.txt
snmpwalk -v2c -c <community> -On <router-ip> .1.3.6.1.4.1.14988.1.1.3 > ccr-health.txt
```

Received: CCR2004 (2026-11-17). Still needed: the same files plus the optical
table (`.1.3.6.1.4.1.14988.1.1.19`) from a CCR2116, with `/system resource print`,
ideally with a fan or power supply state visible in `/system health print`.

## 15. Port types, richer graphs and browser alerts (2026-11-16)

**Port type detection** (`lib/nms/media.ts`). Every interface is classified as
optical, electrical, virtual or not identified, from the best evidence available:

1. **Transceiver**: MAU-MIB `ifMauType` names the PHY (e.g. 10GBASE-LR,
   1000BASE-T). Only the well-established RFC 3636 values are used; types that
   name the coding rather than the medium (1000BASE-X, 10GBASE-R) decide nothing.
   Most routers, MikroTik included, do not implement MAU-MIB.
2. **Interface type**: GPON (250) and 100BASE-FX (69) are optical; VLAN, bridge,
   loopback, tunnel, LAG and PPP are virtual; DSL is electrical.
3. **Port name**: `sfp…`, `qsfp…`, `xfp` and PON names are optical; MikroTik
   `ether…` is copper; `vlan…`, `bridge…`, `bond…`, `pppoe…` are virtual.

Plain Ethernet names such as `GigabitEthernet0/0/1` or `xe-0/0/0` are left
"not identified" rather than guessed. An SFP slot holding a copper module looks
optical by name; NOC staff can correct any port (`mediaOverride`), and the
correction survives later polls. On MikroTik, module type and optical levels can
be read from MIKROTIK-MIB's optical table once a real walk is available (§14).

**Graphs** (`app/nms-charts.tsx`):
- Traffic is drawn mirrored: in above the baseline, out below, one shared scale.
- Every graph has a statistics strip (now, average, peak, 95th percentile from
  raw samples, and utilisation of port speed for traffic), a crosshair tooltip,
  keyboard reading, a table view, and drag-to-zoom with reset (mouse and pen).
- One time-range control scopes all graphs of a device.
- New screen elements: utilisation bars per port, a **busiest ports** panel
  across all devices, port-type filter chips, and port counts by type.

**Browser alerts** (`app/nms-alert-watcher.tsx`):
- While FiberOps is open, on any screen, device state changes are announced as
  toasts: "core-1 is down", "core-1 is degraded", "core-1 is up again (down for
  12 min)". Clicking a toast opens the device.
- **Desktop alerts** (opt-in per browser, *Turn on desktop alerts*): the same as
  operating-system notifications. "Down" notifications stay until dismissed;
  more than three changes at once become one summary notification.
- Changes are found by comparing state snapshots (`GET /api/nms/states`) every
  15 s. Browsers slow background tabs to about one check a minute, and nothing is
  shown when no FiberOps tab is open; Telegram, e-mail and WhatsApp (N3) cover that.
- Notifications need a secure page (https, or localhost in development).

## 16. N2 as built: alarms, maintenance, live updates (2026-11-16)

**Alarm rules** (`lib/nms/alarm-rules.ts`, pure and unit-tested), evaluated after every poll:

| Alarm | Opens when | Clears when | Severity |
|---|---|---|---|
| Device down | DOWN confirmed (two silent polls) | it answers | Critical (router, OLT) / Major (switch, other) |
| Device degraded | answers ping, not SNMP | SNMP answers | Minor |
| Device restarted | uptime went backwards | 60 min later | Warning |
| Port down | an enabled physical port that was up goes down | port up, or disabled on purpose | Major if it keeps history, else Minor |
| High utilisation | port with history ≥ 85 % for the hold time | below 80 % | Warning |
| Port errors | port with history ≥ 10 errors/min for the hold time | below half that | Warning |
| High CPU | average ≥ 85 % **or busiest processor ≥ 95 %** for the hold time | average < 75 % and busiest < 85 % | Warning (Major at ≥ 95 % average) |
| High memory | ≥ 90 % for the hold time | below 85 % | Warning |

The hold time defaults to 10 minutes. All limits can be changed under Network
monitoring → Settings (stored in `Organization.settings.nms.thresholds`).

**Alarm life cycle** (`lib/nms/alarms.ts`): Open → Acknowledged → Cleared.
- A condition that returns within 15 minutes reopens its alarm instead of
  creating a new one; the occurrence count marks flapping (×3 and above is shown).
- NOC engineers and administrators acknowledge, add notes and clear (a cleared
  alarm whose condition is still present opens again on the next poll).
- Every step is in the alarm's timeline (`NmsAlarmEvent`, with who and when)
  and in the audit log. Response times for staff KPIs (P9) come from here.

**Noise control:**
- **Upstream down:** when a device is down, alarms of devices behind it (by
  "upstream device") and of the device's own ports and load are filed under the
  furthest-upstream down device's alarm: recorded, counted as "held back", not announced.
- **Maintenance windows:** for a device (optionally with everything behind it)
  or a whole site, starting now or later, 30 minutes to 7 days. Alarms inside
  are held back; when the window ends, anything still wrong is announced.

**Live updates without Redis** (`lib/nms/live.ts`):
- The poller and API actions send PostgreSQL `NOTIFY nms_events` with
  `{ organization, kind }` only.
- Each app process keeps one `LISTEN` connection and streams a wake-up to the
  organization's browsers (`GET /api/nms/stream`, server-sent events, heartbeat
  every 25 s). Browsers then read `GET /api/nms/events?after=<cursor>`, the alarm
  timeline in order, so nothing is missed if the stream drops (fallback check
  every 30 s).
- Toasts and desktop notifications now come from alarms: critical and major
  alarms (and degraded devices) when they open, come back or stop being held
  back, and their recovery. Held-back alarms are not announced.

**Screens:** an alarm panel (counts by severity, acknowledge / note / clear,
timeline, held-back alarms under their root cause, 7-day history), alarm and
maintenance badges in the device list, the device's own alarms in its detail
view, a maintenance panel, alarm limits in Settings, and "busiest processor" for
multi-core routers.

**Tests:** `tests/unit/nms/alarm-rules.test.ts`, `tests/unit/nms/alerts.test.ts`,
and `tests/integration/nms-alarms.test.ts`, which runs every rule against
simulated devices: flapping, utilisation, a pinned processor, root-cause filing
and surfacing, restart, maintenance, NOC actions and permissions, the event feed,
and the live stream (including that one organization never receives another's signals).

## 17. N3 as built: notifications and escalation (2026-11-17)

**Routing rules** (Network monitoring → Alerts → *Who is told*, administrators):
each rule has a minimum severity, people and Telegram groups to tell at once
(level 1), and optionally people to tell if nobody acknowledges within N minutes
(level 2). Recovery ("core-1 is up again — lasted 46 min") goes to everyone who
was told about the problem, unless the rule turns it off; an alarm cleared by
hand sends no recovery. Alarms held back (maintenance, upstream down) are not
sent; when they surface they are sent like new ones. An alarm that comes back
(flapping) is sent again, as a new occurrence.

**Personal settings** (*My alerts*, everyone): e-mail, Telegram and WhatsApp on
or off, quiet hours with a time zone (non-critical alerts are held and shown as
"held" in the alarm; critical alarms always come through), connect or disconnect
Telegram, and a test message per channel.

**Channels** (`lib/nms/notify.ts`):

| Channel | How | Set up with |
|---|---|---|
| Telegram | Bot API; people link with `/start <code>` (or the t.me link FiberOps shows), groups with `/link <code>`; alerts carry an **Acknowledge** button (NOC and administrators); `/alarms` lists active alarms. The worker reads the bot's messages by long polling, so no public URL is needed. | `TELEGRAM_BOT_TOKEN` from @BotFather |
| E-mail | SMTP via nodemailer 10.3 (versions ≤ 10.1.3 have known advisories). STARTTLS required on 587, TLS on 465; message content cannot read files or fetch URLs. | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` |
| WhatsApp | The existing Twilio / Meta senders with a separate approved template: {{1}} severity, {{2}} what happened, {{3}} details. People need a phone number and WhatsApp consent on their profile. | provider settings + `NMS_WHATSAPP_CONTENT_SID` (Twilio) or `NMS_WHATSAPP_TEMPLATE_NAME` (Meta) |

`APP_URL` adds an "Open in FiberOps" link to each alert (opens the device).

**Delivery** (`scripts/nms-notifier.ts`, Compose service `nms-notifier`):
- Every 5 s it reads bot messages, plans what should be sent, and sends what is due.
- The `NmsNotification` outbox has one row per alarm occurrence, kind,
  channel and address, so nothing is sent twice even if planning runs again.
- Failed sends are retried after 1, 5 and 15 minutes, then marked failed.
- More than three alerts for one address at once become one combined message.
- A channel that is not set up marks its messages "channel not set up"; those
  from the last hour are sent once it is set up.
- Each alarm's timeline lists who was notified, on which channel, and whether
  it was sent, held (quiet hours), failed or waiting.

**Tests:**
- `tests/unit/nms/notify.test.ts`: wording, quiet hours, bot commands, channel settings.
- `tests/integration/nms-notify.test.ts`: routing, escalation, quiet hours,
  recovery, flapping, retries, waiting channels and batching; the Telegram bot
  against a fake Telegram API (linking people and groups, single-use codes,
  `/alarms`, Acknowledge with role checks); and the settings routes.
- Checked in the browser against a fake Telegram server: connect Telegram, add
  a rule, a device goes down, the alert arrives with the button, Acknowledge
  from Telegram updates the open screen live, and the alert's link opens the device.

## 18. N6 as built: long-term history, availability reports, load test (2026-11-17)

**Long-term history** (`lib/nms/rollups.ts`, table `NmsSampleRollup`, migration
`20261117210000_nms_rollups`). Every 5 minutes the poller summarises readings per
hour (average, lowest, highest, count) and hours per day (days in `P5_TIME_ZONE`,
average weighted by count). Each pass starts where the last one stopped and redoes
the previous hour and day, so late readings are not lost and days are always rebuilt
whole. Kept: every reading 48 hours, hourly 90 days, daily 2 years (environment
variables in operations.md).

Graphs offer 1 h to 1 year. Up to 48 hours they read every reading; up to 90 days
the hourly summaries; beyond that the daily ones. The graph says "hourly averages"
or "daily averages" and marks the 95th percentile as approximate there (it is taken
over the averages). Light graphs show the lowest value instead of the peak, since
dips are what matter for fibre.

**Availability report** (`lib/nms/availability.ts` pure, `lib/nms/availability-report.ts`,
`GET /api/nms/reports/availability?period=YYYY-MM | days=N [&format=csv]`, screen:
Network monitoring → Availability).

- Outages come from the timelines of device-down and port-down alarms: opened or
  reopened starts an outage, cleared ends it, so flapping counts every time.
- Time inside a maintenance window covering the device (on it, on an upstream device
  "with everything downstream", or on its site) is **planned** and kept apart.
  Availability excludes planned time; the figure including it is in the CSV.
- Per device and per port that keeps history: availability, unplanned downtime,
  outages, longest, average time to restore, planned downtime. A port also counts as
  down while its device is down. Network availability is weighted by monitored time.
- Devices count from when they were added. Devices below the target (Settings,
  default 99.9 %) are flagged.
- Limits: an outage starts when the device is reported down (two missed polls), about
  one poll interval after the real failure; maintenance coverage uses today's device
  tree; paused periods are not recorded, so a paused device counts as up.
- Customer (ONT) availability comes with N4.

**Load test** (`npm run perf:nms`, `scripts/perf/nms-load.ts`): the real poller
code against a simulated network at 2× today's size. Results in
docs/performance-baseline.md ("NMS at 2×").

**Tests:** `tests/unit/nms/availability.test.ts` (timelines, flapping, clipping,
maintenance overlap, coverage through the device tree, weighting, graph source);
`tests/integration/nms-reports.test.ts` (hourly and daily summaries at local
midnight, re-running, the poller's positions, long graphs, the report, ports, CSV,
bad periods, organization isolation).
