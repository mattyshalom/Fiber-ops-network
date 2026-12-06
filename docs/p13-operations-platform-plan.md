# P13 — FiberOps 2.0: from network records to a full operations platform (plan)

Status: **approved 2026-11-29; T1, T2, T3, T4 and T6 built; T5 built in preview (nothing sent to OLTs yet); T7, T8, T9, T10 and T11 built; T12 built in preview, unverified** (see §8). The rest is planned.

This plan checks the "Telecom Operations Management Platform" brief against what FiberOps
already does, keeps only what is missing and worth building, and orders it so that nothing
can touch a live router, OLT or customer before the safety controls exist.

---

## 1. Where FiberOps stands today

FiberOps is already well past a dashboard: 93 database tables, more than 800 automated tests,
and live use by one ISP. What exists, by area of the brief:

| Brief section | Already in FiberOps | Status |
|---|---|---|
| 2. OLT / ONU | Huawei and VSOL read over SNMP: ONT list, serial, status, last down cause (LOS / dying gasp), Rx/Tx light, temperature, ONT history (30 days), PON alarm bursts, matching ONTs to customers (serial, description, ONU name, account number), "Refresh now". ZTE is recognised as an OLT but has no ONT reader. **No writes to any OLT.** | Partial |
| 3. Subscribers | Customers on the map, subscriptions (PPPoE and static IP), plans, NAS list, FreeRADIUS on the app database, CoA disconnects, MikroTik REST for static-IP suspension, connection requests from sign-up to install, customer import. | Mostly done |
| 4. Billing | Prepaid wallet ledger, monthly plans with VAT, one-off fees (installation), Paystack, renewals, automatic suspend / restore, reminders by Telegram / WhatsApp, day close, reports, dry-run mode. | Mostly done |
| 5. Monitoring / NOC | SNMP + ping, interfaces and traffic, CPU / memory, uplinks, PPPoE session counts, alarms with rules, maintenance windows, alerts by Telegram / e-mail / WhatsApp, escalation, NOC wall, availability and ping reports, bandwidth analytics, optional Grafana. | Mostly done |
| 6. Fibre GIS | Map with PoPs, closures, FDT / FAT, cables, strands, splicing by joint, splitters and ports, core routing, core map, ODF ↔ PON ports, service trace and loss budget, OTDR traces, KML import, network assistant. | Done (small gaps) |
| 7. IPAM | Only a static IP field on the subscription. | **Missing** |
| 8. Field work | Projects with stages, BOQ, punch items, closeout, closure inspections (photos), surveys, incidents assigned to field teams, installation requests. No single technician job list, no customer sign-off, no material use per job. | Partial |
| 9. Tickets / incidents | Incidents with severity, SLA policies and forecasts, affected customers, customer communications, outage notices, reports; customer support tickets. **Alarms do not open incidents.** | Mostly done |
| 10. Inventory | Stores, items, serial-tracked stock, movements, reservations, restock, opening stock. No purchase / warranty / supplier data, no low-stock alert, ONT serials not linked to the OLT's ONTs. | Partial |
| 11. Customer portal | Balance, pay now, usage by month, sessions, plans, outages, tickets. No receipts download, contact update, relocation request or installation progress. | Mostly done |
| 12. Config management | Nothing. | **Missing** |
| 13. Security | Roles per module, organization isolation, platform boundary, encrypted stored credentials, login throttling, password policy, audit events, worker leases. **No MFA, no approval step for sensitive operations, no login history page.** | Partial |
| 14. Reports / BI | Billing, KPI, incident, SLA, sales forecast, ROI, usage and availability reports; CSV exports. No Excel or PDF export, no single management summary. | Partial |
| 15. Integration | Modules share one database and call each other directly; outbound webhooks exist. Several of the brief's eight links already work (payment → restore, ONT → customer, fault → affected customers). Missing: alarm → incident, ONU activation → inventory, ONU replacement flow. | Partial |

**The one big gap is writing to network equipment.** Everything FiberOps does to devices
today is read-only, except RADIUS disconnects and static-IP suspension, which go through
billing's safeguards. ONU provisioning, configuration push and VLAN changes all need a
safety layer that does not exist yet. That layer comes first.

## 2. What is worth adding (and what is not)

**Add (in the roadmap below):**
1. A safety layer for device operations: preview of the exact commands, approval for
   destructive ones, read-back verification, full audit, per-device write switch (off by default).
2. Two-factor sign-in (TOTP authenticator app) for administrators and NOC, and a login history.
3. ONU discovery: unregistered ONUs per OLT and PON port, alert on unknown ONUs, duplicate
   serials across OLTs.
4. OLT dashboard: totals, PON port use, weak-light list, chassis / cards / temperature.
5. ONU provisioning on VSOL first (IFB's real OLT), then Huawei and ZTE adapters.
6. Alarms that open incidents with the affected customers already attached.
7. IPAM: prefixes, VLANs, pools, addresses, conflicts, utilisation; filled from MikroTik reads.
8. Configuration backup and diff (read-only) for MikroTik and the OLT.
9. Monitoring breadth: BGP / OSPF neighbours, Linux / Windows hosts, SNMP traps.
10. Billing documents: invoices, receipts, statements as PDF; quarterly / annual plans; discounts.
11. Technician jobs: one mobile job list across incidents and installs, photos, customer
    sign-off, materials used (from van stock), ONU replacement flow.
12. Inventory: supplier, purchase date, warranty, low-stock alerts; ONT serials linked to the OLT.
13. Excel and PDF exports and one management summary page.

**Not now (low value for IFB today, or already covered):**
- ERP and asset depreciation accounting: use the accounting package; export to it.
- Separate CRM: customers, tickets, communications and requests already live in FiberOps.
- Vendor-specific monitoring for Cisco, Juniper, Cambium, Ubiquiti, Raisecom: the standard
  MIBs already give reachability, interfaces, traffic and CPU; add vendor detail when a
  customer network actually has that equipment.
- NETCONF: none of IFB's devices need it.
- Bulk configuration push, IPTV / VoIP service profiles, DHCP-only subscribers: after
  provisioning has run safely for a while.
- "AI NOC" and predictive maintenance: the P5 nightly predictions and the network assistant
  cover this for now.

## 3. Architecture additions

Keep the current shape (one Next.js app, one PostgreSQL database, small background
workers, organization-scoped records). Add four building blocks:

1. **Device adapters (`lib/devices/`).** One interface, one adapter per vendor:
   `read` (existing SNMP readers move behind it), `discover`, `provision`, `change`,
   `reboot`, `backupConfig`. Each adapter declares what it supports, so the UI shows
   "not supported on ZTE" instead of a dead button. Transport: SNMP (exists), SSH / Telnet
   CLI (new, `ssh2` library), MikroTik REST (exists).
2. **Device operations (`DeviceOperation` table and a worker).** Every write is a record:
   requested by → preview (exact commands) → approved by (a second person for destructive
   kinds) → run → output → read-back check → DONE / FAILED. The worker runs one operation
   per device at a time, with a timeout, and never retries a write on its own. Nothing writes
   to a device outside this path.
3. **Events (`DomainEvent` outbox).** Modules write a row ("ont.discovered", "alarm.raised",
   "ont.activated", "payment.received"); a worker hands each to the modules that act on it
   and to outbound webhooks. This is how alarm → incident and activation → inventory are
   wired without modules calling each other directly. Existing direct calls stay; new links
   use events.
4. **Credentials.** SSH / CLI credentials stored encrypted like SNMP communities (same key),
   never shown again, per device. Write access uses a separate credential from read access
   where the vendor allows it.

## 4. Database changes (new tables; nothing removed)

| Table | Purpose |
|---|---|
| `DeviceCredential` | Encrypted CLI / API credentials per device, read or write purpose. |
| `DeviceOperation` | Each requested device change: kind, target, preview, approvals, output, verification, status. |
| `OntDiscovery` | Unregistered ONUs seen: OLT, PON port, serial, vendor / model, first / last seen, dismissed. |
| `OltProfile` | Line, service and VLAN profiles read from each OLT (choices for provisioning). |
| `DomainEvent` | Outbox of events between modules. |
| `UserTotp`, `LoginEvent` | Two-factor secrets (encrypted) and sign-in history. |
| `IpPrefix`, `IpVlan`, `IpAddress` | IPAM: hierarchy by site / PoP, assignment history, links to subscriptions and devices. |
| `DeviceConfigBackup` | Configuration snapshots with hash, for diff and history. |
| `Invoice` (documents only) | Numbered invoices and receipts generated from the ledger; the ledger stays the money record. |
| `WorkOrder` | Technician jobs linked to an incident, request or ONT replacement; photos, sign-off, materials. |

Columns added: `NmsOnt.vendor`, `model`, `firmware`; `InventoryItem` supplier / warranty /
reorder level; `BillingPlan` billing period (1, 3, 12 months) and discounts.

## 5. Roadmap

Each stage is shipped, tested and used before the next starts. **(live network)** marks
stages that can change devices or reach customers; each needs your go-ahead before it is
switched on, and starts on a test port or test device.

| Stage | Contents | Touches the live network? | Size |
|---|---|---|---|
| **T1. Safety foundation** | Two-factor sign-in, login history, `DeviceOperation` model and approval screens, per-device write switch (off), device credentials store. | No | M |
| **T2. ONU discovery** | Unregistered ONUs per OLT / PON port (VSOL first), discovery page, Telegram alert on unknown ONU, duplicate serial check, ONT vendor / model / firmware, registration history page. | Reads only (adds a CLI login to the OLT if SNMP lacks the table) | M |
| **T3. Alarm → incident** | OLT, PoP, uplink or PON alarms open (or join) an incident with the affected customers from the fibre records; closes with the alarm, after confirmation. | No | S |
| **T4. OLT dashboard** | Fleet totals, PON port use, weak light, offline ONUs, chassis / cards / temperature (ENTITY-MIB where supported), history. | Reads only | M |
| **T5. VSOL ONU provisioning** (live network) | Read profiles; authorise / deauthorise; set name; line and service profile; VLAN service port; reboot; disable / enable. All through T1, previewed, approved, verified by reading back. Activation links the ONT to the customer and moves its serial out of stock. First on a spare PON port with a spare ONU. | **Yes** | L |
| **T6. IPAM** | Prefixes, VLANs, pools, addresses; read MikroTik addresses, pools, DHCP leases, ARP; conflicts and utilisation; link static-IP subscriptions; CGNAT and ASN notes. | Reads only | M |
| **T7. Configuration backup** | Nightly MikroTik export and VSOL running-config, history, diff, alert on change. Read-only. | Reads only | S |
| **T8. Monitoring breadth** | BGP / OSPF neighbour state, Linux / Windows hosts (HOST-RESOURCES-MIB), SNMP trap receiver for instant ONU LOS / dying gasp. | Reads only (traps need the devices to send to the server) | M |
| **T9. Billing documents and portal** | Invoices, receipts, statements as PDF; 3- and 12-month plans; discounts; equipment charges; portal: receipts, contact update, relocation and upgrade requests, installation progress. | Customer-facing (no device change) | M |
| **T10. Technician jobs** | One mobile job list (incidents, installs, ONU replacements), photos, customer sign-off, materials from van stock, ONU replacement updating customer, OLT and inventory. | No (replacement uses T5 when the ONU is re-authorised) | M |
| **T11. Inventory and reports** | Supplier, purchase, warranty, reorder level and low-stock alerts; Excel / PDF exports; management summary page. | No | S |
| **T12. Huawei and ZTE provisioning** (live network) | Same operations as T5 through their adapters. Shown as **unverified** until tested on a real OLT. | **Yes** | L each |

Recommended first steps: **T1 and T3** (no network risk, immediate value), then **T2**.

## 6. OLT / ONU plan by vendor

| | VSOL (IFB has one) | Huawei MA5600T / MA5800 | ZTE C300 / C320 / C600 |
|---|---|---|---|
| Read today | SNMP: ONT list, status, light, ONU name | SNMP: ONT list, status, light, description | Recognised only |
| Discovery | SNMP auto-find table if the firmware has it; otherwise CLI `show onu auto-find` | SNMP `ont autofind` table; CLI `display ont autofind all` | CLI `show gpon onu uncfg`; SNMP where supported |
| Provisioning | CLI over Telnet / SSH: `onu add`, profiles, `onu service-port` | CLI over SSH: `ont add ... ont-lineprofile-id ... ont-srvprofile-id`, `service-port` | CLI over SSH: `onu <n> type ... sn ...`, `service-port`, `pon-onu-mng` |
| Reboot / reset | CLI | CLI `ont reset` | CLI `pon-onu-mng ... reboot` |
| Test bed | IFB's OLT, spare PON port and a spare ONU | **Needed:** lab or partner OLT | **Needed:** lab or partner OLT |

Rules for every adapter:
- Commands are built from templates with validated values only (serial, port, ONU number,
  profile names read from the OLT); no free-text commands.
- Every write is followed by a read-back; "activated" is only shown when the OLT confirms it.
- A failed or timed-out command is reported with the OLT's output and left for a person to
  decide; nothing is retried automatically.
- Destructive operations (deauthorise, factory reset, delete service port) need a second
  person's approval and show the affected customer first.
- Adapters for OLTs without a test bed are marked **unverified** in the app.

## 7. What is needed from IFB before the live stages

- **T2 / T5:** the VSOL OLT's exact model and firmware version; a CLI account (read-only
  first, a write account later); a spare PON port and a spare ONU for testing.
- **T8:** permission to point the routers' and OLT's SNMP traps at the FiberOps server.
- **T12:** access to a Huawei and a ZTE OLT in a lab or a partner network.
- A decision on which roles may approve destructive OLT operations (suggested: ORG_ADMIN only).

## 8. Built

### T1. Safety foundation (2026-11-29)
- **Two-step sign-in** (`lib/totp.ts`, RFC 6238, no outside service; `lib/two-factor.ts`): set up
  with a QR code, 10 one-time recovery codes (hashed), each code accepted once, secret encrypted
  like device credentials. Sign-in becomes password → short-lived signed "code needed" cookie →
  `POST /api/auth/login/code` → session. Five wrong codes lock the code step for 15 minutes.
- **Required for administrators and NOC** per organization (Staff management → Security); a
  blocking set-up dialog for those without it. Administrators reset colleagues' (signs them
  out); administrators' own on the server: `npm run reset-two-factor -- <e-mail>`.
- **Sign-in history** (`LoginEvent`): every attempt on a known account with outcome, method,
  address (Cloudflare's `cf-connecting-ip` first) and device; own list under the shield button,
  organization list for administrators; 180 days.
- **Device operations** (`lib/device-operations.ts`, `DeviceOperation`): the only path for future
  writes to equipment. Per-device switch (`NmsDevice.writeEnabled`, off; administrators with
  two-step sign-in); requests need an NMS operator with two-step sign-in and line-safe commands;
  destructive ones need a second administrator within 24 hours; one running per device (database
  rule); DONE only when read back; time-outs fail and nothing is retried; everything audited.
  **No adapter uses it yet** and there is no screen for it: both arrive with T5.
- API: `GET/POST /api/account/two-factor`, `GET /api/account/sign-ins`, `GET /api/admin/sign-ins`,
  `DELETE /api/admin/users/:id/two-factor`, `GET/PUT /api/organization/security`.
- Tests: `lib/totp.test.ts` (RFC vectors, drift, replay), `tests/integration/security-t1.test.ts`.

### T3. Alarm → incident (2026-11-29)
- `lib/nms/alarm-incidents.ts`: the incident draft (moved from the alarm impact route, unchanged)
  and `runAlarmIncidents`, run by the notifier every 30 s for organizations that turned it on
  (**Alerts → Incidents**; off by default). Rules: delay (default 5 min), chosen types, never
  suppressed alarms, port-down only when it feeds recorded fibre or customers, same-device alarms
  join one incident (severity raised, customers added), team NOC, **customer messages off**.
- `NmsAlarm.incidentId` links an alarm to its incident (also when opened by hand from the alarm);
  `Incident.fromAlarm`, `Incident.alarmsClearedAt` (set when all its alarms clear, unset if one
  returns; staff resolve). The alarm view shows the linked incident instead of a second button.
- Migration `20261201090000_t1_security_alarm_incidents`. Tests:
  `tests/integration/alarm-incidents.test.ts` (including: no outage notice goes out for them).

### T2. ONU discovery (2026-11-29). Reads only
- **Waiting ONUs** (VSOL): the OLT's auto-find list, MIB V1600G `gOnuAutoFind` (`…37950.1.1.6.1.2`):
  base table (serial, state) and detail table (LOID, model, firmware), read on the status schedule
  (every minute on small OLTs) as task `ont.discover.<id>`; "Refresh now" includes it. The table was
  empty in IFB's walk; the column layout is from the published MIB, and the state value is shown as
  reported. Huawei and ZTE: not read (no OLT to check against); `OltProfile.autofind` turns it on per make.
- **New ONTs**: an ONT that appears after discovery started for that OLT (`ont.discovery.since.<id>`)
  and serves no customer (any make; covers OLTs that auto-learn, as IFB's has an auto-learn rule).
  A new ONT makes its serial read due at once.
- **OntDiscovery** (one per OLT and serial): stage UNREGISTERED / REGISTERED / GONE, who it is for
  (for provisioning), dismissed with a note (audited). Needs attention = waiting, or registered
  with no customer, and not dismissed.
- **Alarm** `ONU_DISCOVERED` (warning), one per OLT, while anything needs attention.
- **History** in `NmsOntEvent` (`detail` added): REGISTERED, SERIAL_CHANGED, MOVED (the customer
  link follows: `matchedBy` MOVED), REMOVED; kept 400 days (ups and downs still 30).
- **ONT maker and model**: `NmsOnt.vendorCode` from the serial, `model` from the OLT (VSOL
  `…6.1.1.2.1.6`).
- Screen: Network monitoring → **ONU discovery**. API `GET/POST /api/nms/discovery`,
  `PATCH /api/nms/discovery/:id`. Migration `20261201100000_t2_onu_discovery`.
- Tests: `lib/nms/onu-discovery.test.ts`, `tests/integration/onu-discovery.test.ts` (fake VSOL).

### T4. OLT dashboard (2026-11-30). Reads only
- **All OLTs at once** (`lib/nms/olt-dashboard.ts`, `GET /api/nms/olts`): ONUs online / offline,
  lost signal (fibre), power off, weak light (≤ −27 dBm; critical ≤ −28), not matched to customers,
  new ONUs to review (T2), per OLT and in total.
- **PON ports**: ONUs against the port's limit (128 on GPON, 64 on EPON), online, offline, lost
  signal, power off, weak, average and weakest light; ports needing attention first.
- **Lists across all OLTs**: the 100 weakest ONUs, the 200 most recently offline (filter by cause).
- **History**: after each complete status read the counts are written as graph samples (device
  metrics `ontOnline`, `ontOffline`, `ontLos`, `ontPowerOff`, `ontWeak`; per PON port `ponOnline`,
  `ponOffline`), so the usual hourly and daily summaries keep them (90 days / two years).
- **Parts and temperatures** (`NmsDevice.hardware`): standard ENTITY-MIB (chassis, boards, power,
  fans, CPUs with model, serial, firmware) and ENTITY-SENSOR-MIB (celsius sensors), every
  15 minutes for any OLT with SNMP (task `ont.hardware.<id>`, part of "Refresh now"); the hottest
  sensor is also a `temperatureC` graph. Checked against a Huawei MA5800 walk (parts listed, no
  sensor table). IFB's VSOL walk did not include these tables; if it does not answer them the
  screen says so. VSOL / Huawei private temperature and CPU tables are not read (not verified).
- Screen: Network monitoring → **OLTs**. Migration `20261201130000_t4_olt_hardware`.
  Tests: `lib/nms/olt-dashboard.test.ts`, `tests/integration/olt-dashboard.test.ts`.

### T5. VSOL ONU provisioning (2026-11-30). PREVIEW STAGE: nothing is sent to an OLT
IFB's decisions (2026-11-30): build everything but send nothing until a joint test on a spare PON
port with a spare ONU; the OLT is reached over **Telnet**; a second **ORG_ADMIN or NOC_ENGINEER**
(two-step sign-in, not the requester) approves operations that disconnect a customer.
- **Operations** (`lib/provisioning/templates.ts`): register (from the ONU discovery list, or PON
  port + serial; next free ONU number; customer's account number as name; ONU profile; VLAN service
  lines), rename, reboot, enable, and — destructive, second approval — disable and remove.
- **Commands** are built on the server from templates and validated values only (serial 4 letters +
  8 hex, PON from the port's interface name, ONU 1–128, profile from the organization's list, name
  `[A-Za-z0-9_.@-]`, VLAN 1–4094). Checks: serial already on the network, ONU number in use, one
  open request per ONU. The VSOL defaults follow the V1600G command reference and are **not checked
  on IFB's firmware**: administrators can correct each template (placeholders only, audited).
- **Flow** (T1 `DeviceOperation`): preview → request (changes allowed on the OLT, two-step sign-in)
  → approval (automatic when nothing is disconnected) → runner → read-back → DONE only when the OLT
  confirms. Approved requests expire after 24 hours unsent.
- **Runner** (`lib/provisioning/runner.ts`, Telnet client `lib/provisioning/telnet.ts`): logs in,
  sends one command at a time, stops at the first the OLT refuses, reads back over SNMP (serial at
  the ONU number, name, removed, offline, online after reboot), links the customer and closes the
  discovery entry. **Off**: needs `FIBEROPS_DEVICE_SEND=true` and no worker calls it yet.
- **OLT login** (`NmsDevice.cli*`): Telnet / SSH, port, user, password, enable password; stored
  encrypted, only a hint shown; administrators with two-step sign-in.
- Screens: Network monitoring → **ONU changes** (requests, approve / reject / cancel, commands and
  output; settings: OLTs, changes allowed, login, profiles, default VLAN, templates); **Register…** in
  ONU discovery; **Change…** on each ONU in an OLT's list. API `GET/POST /api/nms/operations`,
  `POST /api/nms/operations/:id`, `GET/PUT/POST /api/nms/provisioning`.
- Migration `20261201140000_t5_cli_login`. Tests: `lib/provisioning/*.test.ts` (templates, Telnet
  against a fake OLT), `tests/integration/provisioning.test.ts`.
- **Before sending is switched on**: compare the templates with what IFB's engineers type on the
  OLT (`show running-config` for one ONU); save a Telnet login; choose a spare PON port and ONU;
  run register → rename → reboot → disable → enable → remove there together; then decide.
- Not done: SSH transport, reading profiles from the OLT, inventory serial out of stock on
  activation, Huawei / ZTE adapters (T12).

### T7. Configuration backup (2026-11-30). Reads only
- **How it reads** (`lib/config-backup/service.ts`): MikroTik through the RouterOS v7 REST API
  (`POST /rest/execute` with `/export`, as-string; RouterOS hides passwords by default); VSOL OLTs
  over Telnet (`show running-config`, the T5 client). SSH was not used: adding the SSH library needs
  a dependency approval. Neither method is checked on IFB's devices yet.
- **When**: per device, **off until an administrator turns it on** (after saving a login of the
  right kind: REST API user for MikroTik, Telnet user for VSOL; encrypted, administrators with
  two-step sign-in). Then once a night between 01:00 and 05:00 (`P5_TIME_ZONE`), skipped when it was
  read in the last 6 hours, and on **Back up now**. Devices must be up.
- **Versions** (`DeviceConfigBackup`): the text is normalised (export timestamps removed) and
  hashed; a new version only when it changed (otherwise `lastSeenAt` moves). Stored encrypted.
  Kept a year, the newest 10 per device always.
- **Change alert**: a changed configuration opens a WARNING alarm `CONFIG_CHANGED`
  ("CORE: configuration changed (+3 −1)"), which alert rules can send to Telegram; **Reviewed**
  clears it. The first version needs no review.
- **Screen**: Network monitoring → **Config backups**: devices, login, on / off, last read and
  error, versions with **Changes** (line diff with context) or **Full text**. Passwords, secrets,
  keys and SNMP communities are masked on screen; the unmasked file is a download for
  administrators with two-step sign-in, audited.
- API `GET/POST /api/nms/config-backups`, `GET /api/nms/config-backups/:id[?against=|?raw=1]`.
  Migration `20261201150000_t7_config_backup`. Tests: `lib/config-backup/text.test.ts`,
  `tests/integration/config-backup.test.ts`.
- Not done: restoring a configuration (that would be a write), Huawei / ZTE / other switches,
  SSH transport.

### T8. Monitoring breadth (2026-11-30). Reads only
- **BGP / OSPF neighbours** (`lib/nms/neighbors.ts`, `NmsNeighbor`): standard BGP4-MIB bgpPeerTable
  (state, admin stop, remote AS, time established, last error) and OSPF-MIB ospfNbrTable (state,
  router id), on routers, switches and other devices with SNMP; every minute where neighbours are
  listed, every 30 minutes elsewhere. A neighbour that was up and is not (BGP not established, OSPF
  below 2-Way, or no longer listed) raises one MAJOR alarm per device and protocol
  (`BGP_PEER_DOWN`, `OSPF_NEIGHBOR_DOWN`) listing them; administrative stops and peers never up are
  not alarmed. Whether RouterOS publishes these tables on IFB's version is not checked yet.
- **Servers**: device type **Server** (Linux / Windows with SNMP): CPU, memory, uptime as before, and
  **each disk** (`NmsDevice.storage`, hrStorage fixed disks; snap images, /run, /dev, /sys, /proc and
  container layers left out). The disk alarm and meter now use the **fullest** disk instead of all
  disks added together (unchanged for MikroTik's single disk).
- **SNMP traps** (`lib/nms/traps.ts`, worker `scripts/nms-traps.ts`, Compose service `nms-traps`):
  UDP 1162 in the container, host 162 mapped to it (`NMS_TRAP_HOST_PORT`, `NMS_TRAP_ADDRESS` to listen
  on one address). Accepted only from a monitored device's management address with that device's
  own v2c community (v3 traps are refused for now). A trap does not change state itself: an OLT's
  trap makes its ONU status be read at once (the ONT loop now checks every 10 s); a BGP / OSPF trap
  reads the neighbours; other traps poll the device at once. Traps kept 30 days (`NmsTrap`).
  Receiver counters and turned-away addresses are shown to the platform operator only.
- Screen: Network monitoring → **Routing & traps** (neighbours, traps, how to set devices up).
  API `GET/POST /api/nms/routing`. Migration `20261201160000_t8_monitoring_breadth`.
  Tests: `lib/nms/neighbors.test.ts`, `tests/integration/routing-traps.test.ts` (a real trap over UDP).
- Needs from IFB: permission and the commands to point the routers' and OLT's traps at the server
  (management network only).

### T9. Billing documents and portal (2026-11-30). Customer-facing; no device change
IFB's choices: one discount % per term for the whole organization; equipment charges are one-off
sales; in the portal e-mail changes directly and a phone change is a request staff apply.
- **Terms** (`Subscription.termMonths` 1 / 3 / 12, `lib/billing/cycle.ts` `renewalCharge`): a
  renewal charges the monthly price x months, less the term discount (billing settings
  `termDiscount3`, `termDiscount12`, default 0) and the service's personal discount, and moves
  paid-up by that many months. Monthly with no discount is exactly as before. A change of term
  applies from the next renewal; the customer (portal) or support (subscriber page) chooses.
  Upgrades inside a 3- or 12-month period cost the difference for the time left at the same discounts.
- **Discounts**: per service, %, optional end date, reason; administrators; audited.
- **One-off charges** (equipment, installation / relocation work, other): Accounts and
  administrators, wallet debit (`FEE`) with an optional VAT rate; audited. They never suspend by
  themselves; the next renewal sees the lower balance.
- **Documents as PDF** (`lib/billing/documents.ts`, writer `lib/pdf/writer.ts`, no library): an
  invoice for every renewal and fee, a receipt for every payment, statements (opening balance, each
  entry with a running balance, totals). Numbers: one gap-free sequence per organization and type
  (`LedgerEntry.docNumber`, set by a database trigger; existing entries numbered in order), e.g.
  INV-000012, RCT-000045. VAT shown when known (renewals carry the plan's rate). Company details
  (name, address, TIN, RC, bank details, footer, prefixes): Billing cycle → Invoices and receipts.
- **Portal**: invoice / receipt PDFs on each payment and renewal, statement PDF for 3 / 6 / 12 months,
  how often you pay (with the price of each term), the next renewal's price, installation progress
  (request received → survey → installation → connected, and any amount due), and two new request
  kinds: **phone number change** (staff check and apply it from the request) and **relocation**
  (new address and preferred date).
- **Fixed on the way**: saving some billing settings no longer resets the others to defaults (it
  could switch a live organization back to dry run).
- API: `GET/POST /api/billing/subscriptions/:id/terms`, `POST /api/billing/customers/:id/charges`,
  `GET /api/billing/documents/:entryId`, `GET /api/billing/customers/:id/statement`,
  `GET/PUT /api/billing/documents`, `POST /api/billing/tickets/:id/apply`, portal
  `GET /api/my/:org/documents/:entryId`, `GET /api/my/:org/statement`, `POST /api/my/:org/term`.
  Migration `20261201170000_t9_billing_documents`. Tests: `tests/unit/billing/terms-documents.test.ts`,
  `tests/integration/billing-documents.test.ts`.
- Not done: quotations / pro-forma invoices before a sale, credit notes for refunds, e-mailing PDFs
  automatically, inventory stock moving out when equipment is charged (T12 inventory work).

### T10. Technician jobs (2026-11-30). No device change
- **One job list** (`FieldJob`, `lib/jobs/`): faults (from an incident), surveys and installations
  (from connection requests: created, reassigned, closed as the request's surveyor / installer /
  stage change), ONU replacements (customer + their ONT) and maintenance. Statuses: not assigned,
  assigned, on the way, on site, done, cancelled.
- **Who**: administrators, NOC, field supervisors and customer support create and assign;
  engineers, field supervisors and NOC can be assigned; a technician sees only their own jobs.
- **On the phone** (Field jobs in the menu): call the customer, directions (Google Maps from the
  customer's / asset's position or the address), on my way / on site, photos from the camera (images
  only, shrunk before upload, 30 per job, `FieldJobPhoto`), and **Finish**: what was found and done,
  materials taken from the technician's van, the customer's drawn signature with their name.
- **Van stock**: a FIELD_STORE location held by a technician (Inventory → edit location → "van /
  bag of"). Materials leave it as ISSUE movements linked to the job (`InventoryMovement.fieldJobId`);
  serials must be in the van; not enough stock is refused.
- **ONU replacement**: the new ONU leaves the van by its serial; the old one returns to the van as
  faulty (when it was issued from stock); the customer's ONU serial on record (connection request)
  changes, and a waiting ONU with that serial is marked as theirs, so the OLT's new ONT is matched
  to the customer as soon as it is registered (ONU discovery → Register…; T5 is in preview).
- Incidents get "technician on the way / on site / finished" in their history (audit).
- API `GET/POST /api/jobs`, `GET/PATCH /api/jobs/:id`, `POST /api/jobs/:id/complete`,
  `POST /api/jobs/:id/photos`, `GET/DELETE /api/jobs/photos/:id`, `GET /api/jobs/:id/signature`,
  `GET /api/jobs/options`. Migration `20261201180000_t10_field_jobs`.
  Tests: `tests/integration/field-jobs.test.ts`.
- (Working offline, Telegram job notices, the jobs map and time sheets: below.)

### E-mailing invoices and receipts (2026-12-01). Customer-facing: off until an administrator switches it on
- **What**: the invoice or receipt PDF (T9) e-mailed to the customer, from the server's SMTP address
  (`lib/mailer.ts`, now with attachments and reply-to), replies to the organization's document e-mail.
- **Automatic** (`lib/billing/document-email.ts`): Billing cycle → Invoices and receipts → tick
  receipts and / or invoices. The moment it is switched on is stored (`billingDocuments.
  emailReceiptsFrom` / `emailInvoicesFrom`, set by the server); only ledger entries made from then
  are queued, once each (`BillingDocumentEmail.autoKey`), by the billing worker every minute, and sent
  every cycle. Switching off and on again starts from the new moment: what was made while off is
  never sent. Audited.
- **By staff**: `POST /api/billing/documents/:entryId/email { to? }` (Customer Support, Accounts,
  administrators): sends now to the customer's or a typed address; audited
  (`BILLING_DOCUMENT_EMAILED`). The wallet shows each document's last e-mail.
- **Outcomes**: SENT; NOT_SENT with the reason (no address, not an address, no SMTP on the server);
  a mail-server error is tried 3 times, 10 minutes apart (rows are claimed first, so two workers or a
  staff send never send one twice), then FAILED.
- Migration `20261201210000_billing_document_emails`. Tests:
  `tests/integration/billing-document-email.test.ts` (off by default; nothing older than the switch;
  once per document; PDF, subject, reply-to; no address; retries then FAILED; no SMTP; off/on; staff
  sends to own or typed address, audit, wallet; route permissions and other organizations).
- Not done: a per-customer "no e-mails" choice, HTML e-mails, e-mailing statements.

### Security hardening (2026-12-01)
- **Packages**: Next.js 15.5.29; MapLibre 6.20 (namespace imports; the critical sanitizer advisory);
  npm overrides pin postcss ^8.5.34, effect ^3.22.5 and deepmerge-ts ^8.0.2 (inside the Prisma CLI;
  Prisma 7 is a separate, planned major upgrade). `npm audit --omit=dev`: 0 vulnerabilities.
- **MapLibre 6 worker** (fixed 2026-12-01): MapLibre 6 loads its worker file from next to its own
  module, which is not there once Next.js bundles it ("Worker failed to load"). The worker is copied
  from the installed package to `public/maplibre/` (`scripts/copy-map-worker.mjs`, on install, `dev`
  and `build`; git-ignored) and both maps call `setWorkerUrl` with the package version.
- **Headers** (`next.config.ts`): Content-Security-Policy (scripts and styles from the site only,
  https-only connections for map tiles, blob workers for the map, `frame-ancestors 'self'`,
  `object-src 'none'`), X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy, HSTS in
  production. 'unsafe-inline' for scripts remains (Next.js inline scripts without per-request nonces).
- **Source-free image** (`Dockerfile`, two stages): Next.js standalone output; workers and admin
  commands compiled and minified with esbuild (`scripts/build-workers.mjs`), package.json scripts
  rewritten to run them in the image; dev packages pruned; only `prisma/schema.prisma` and migrations.
  `prisma` moved to dependencies (the migrate service needs its CLI). Verified: 0 TypeScript files in
  the image, health, pages and commands work.
- **Licence**: proprietary `LICENSE` (Nigeria Copyright Act 2022, Berne / WCT), `UNLICENSED` in
  package.json, notices in README and compiled files.
- **Privacy notice** (`app/privacy/[orgId]`, NDPA 2023 / GAID): controller and contact from the
  organization's document details, data, purposes and lawful bases, sharing, retention, security,
  rights, NDPC; linked from every customer page and the sign-up form.
- **Dependabot** (`.github/dependabot.yml`): weekly npm and Docker update pull requests.
- Open (owner actions, setup guide §11a): `WEBHOOK_SECRET_KEY`, disk encryption, 2FA for admins,
  GitHub account security, penetration test before billing goes live, NDPA registration duties.

### Department dashboards and menus (2026-12-03). Reads only
- `lib/departments.ts`: each non-admin role's department (NOC, engineering, support, planning,
  field operations, accounts) with its home and menu sections; `departmentWorkspaces` is what its
  staff may open (`allowed()` in `app/map-workspace.tsx`; anything else sends them home).
  Administrators: full menu, operations overview. Menu items keep the old checks (module, feature
  switch, role right) through `navFor`.
- `lib/department-home.ts` `departmentHome`: one shape (sections of figures that open a screen, and
  short lists) per department, by module: NOC (devices, ONUs, alarms, NOC incidents, jobs, stock,
  paused-poller notice), engineering (my jobs, overdue, done and hours this week, incidents),
  support (tickets, requests, grace / suspended, incidents and customers affected), planning
  (projects, surveys to review, records, port use, requests at survey, stock), field operations
  (jobs by state, overdue, team hours, surveys, stock). `GET /api/department/home`;
  `app/department-home.tsx` (refreshes every minute). Accounts keeps the financial overview.
- Tests: `lib/departments.test.ts`, `tests/integration/department-home.test.ts`.

### Accounts overview (2026-12-03). Reads only
- `lib/billing/overview.ts` `accountsOverview(org, year, month)`: the month against the one before
  from the ledger (received, renewals, fees, refunds, adjustments; VAT inside renewals and fees by
  their `vatPercent`), monthly recurring revenue (each live service's `renewalCharge` ÷ its months),
  wallets now (owed, prepaid credit), a 12-month billed / received trend, payments by method,
  stock receipts with a cost; checks: days with payments up to yesterday not closed or changed
  after the close (`closeProblems`), unmatched Paystack, the last billing run, the month's
  refunds / adjustments / opening balances with who made them; customers (live, grace, suspended,
  new, terminated, churn, renewals due in 7 days); operations by module (devices down, ONUs
  offline, open incidents and their customers, open jobs, stock value and low items).
- `GET /api/billing/accounts/overview?month=` (finance rights); **Accounts → Overview**
  (`app/accounts-overview.tsx`, reuses the revenue report's `TrendChart`), **Daily desk** as before.
- Tests: `lib/billing/overview.test.ts`, `tests/integration/accounts-overview.test.ts`.
- **Accounts role = finance only** (same day): lands on the financial overview; its own FINANCE menu
  in `app/map-workspace.tsx` (financial overview, daily takings & close, revenue report, customer
  accounts, management summary, financial audit trail; GENERAL: team chat, my performance); no
  network overview, map, monitoring or coming-soon items; falls back to its overview, not the
  network one. Customer accounts = the subscribers screen with the money tabs only (`financeOnly`).
  Audit: `lib/audit-finance.ts` lists the money actions; `GET /api/audit` returns only those for the
  Accounts role whatever is asked (others with `scope=finance`). Test:
  `tests/integration/audit-finance.test.ts`.

### Poller off the management network (2026-12-02). No device change
- `lib/nms/isolation.ts`: every 10 s the poller pings the enabled, ping-on devices of active
  organizations (one echo each, stops at the first reply). No reply on 2 checks in a row: every
  reading loop (device polls, ONTs, IP addresses, neighbours, configuration backups, ping watch)
  pauses, so devices keep their last state and no DEVICE_DOWN alarms are opened for the server's
  own loss of route; the first reply resumes them. No ping-on device: never pauses.
- Recorded in `NmsWorkerState` (`nms.poller.isolatedSince`, rewritten at every check while paused,
  so a stopped poller's record expires after a minute); `GET /api/nms/devices` returns
  `pollerIsolatedSince`; Network monitoring shows a banner.
- Windows PC: `scripts/windows/nms-poller-loop.ps1` (restarts the poller 30 s after it stops; log
  in `%LOCALAPPDATA%\FiberOps`) and `install-nms-poller-task.ps1` (task at sign-in, on battery, no
  time limit, no administrator rights).
- Tests: `lib/nms/isolation.test.ts`, `tests/integration/nms-isolation.test.ts`.

### Database backups (2026-12-01). No device change; reads the database only
- `scripts/db-backup.sh` (the `backup` service, postgis image so `pg_dump` matches the server):
  nightly dump at `BACKUP_AT`; retention newest per day / ISO week / month for 7 / 4 / 6
  (`plan` prints what would be deleted; one `date` call for the whole list); second location
  `BACKUP_COPY_DIR` → `/offsite`, copy checked against the checksum, optional gpg AES-256
  encryption (`BACKUP_COPY_PASSPHRASE`), same retention there; weekly restore test
  (`BACKUP_RESTORE_TEST_DAY`, default Sunday) into a scratch database: same migration count as
  live, main tables present and not empty where live has rows.
- Each backup and restore test is written to `BackupRun` with psql variables (never fails the
  backup); `BackupAlert` records "no good backup" alerts.
- `lib/backups.ts`: `backupHealth` (ok / late after 26 h / failed / never; restore test due after
  8 days; copy ok / failed / off; problems in plain words), `backupStatus`, `sendBackupAlerts` (run
  by the notifier every minute: failures from the last 2 days once each, late at most daily,
  nothing for a server that never recorded a backup; quiet hours hold it; platform administrators
  of the platform organization, Telegram else e-mail).
- `GET /api/platform/backups` (platform operator); **Platform console → Database backups**
  (`app/platform-backups.tsx`).
- On the current PC: `docker-compose.override.yml` (git-ignored) puts the nightly backups in
  a folder beside the hand-made ones; second location not yet chosen.
- Tests: `lib/backups.test.ts` (health, wording, retention through the real script where a shell
  with GNU date exists), `tests/integration/backups.test.ts` (console, permissions, alerts once,
  quiet hours, late repeat, failed copy).

### Technician time sheets (2026-12-01). Reads only
- `lib/jobs/timesheets.ts`: from finished jobs' startedAt / arrivedAt / doneAt (offline-sent actions
  carry the real time): travel = On my way → On site, on site = On site → finished; per technician
  and local day (P5_TIME_ZONE, Lagos; `startOfLocalDay` handles any zone) with first start, last
  finish and totals. A job counts on the day it was finished. Not pressed (finishing fills missing
  times with the same moment, so 0 minutes) → no hours and flagged; a stretch over 12 hours → counted
  and flagged. No schema change.
- `GET /api/jobs/timesheets?from&to[&userId][&format=xlsx]`: dispatchers everyone or one person,
  others only themselves; ≤ 93 days; Excel with Summary, Days and Jobs sheets.
- Screen: Field jobs → **Time sheets** (`app/jobs-timesheets.tsx`): this / last week (Monday to
  Sunday) or month, or dates; per person a day table with totals and the jobs to check (open them).
- Tests: `lib/jobs/timesheets.test.ts`, `tests/integration/field-job-timesheets.test.ts`.

### Map of field jobs (2026-12-01). Screen only
- Field jobs → To do → **Map** (`app/jobs-map.tsx`, loaded on demand with `next/dynamic`, so the
  offline phone page stays light): open jobs as pins from the job's latitude / longitude (already set
  from the customer, the incident's asset or the connection request), coloured by status with the
  status in words in the tooltip, legend and popup (colours checked ≥ 4.5:1 with white text);
  technicians' initials on Everyone's jobs, job numbers on My jobs; filter by technician or "not
  assigned"; fits to the pins when the set of jobs changes; jobs without a location listed below.
  Popup text is built as text, never HTML. The basemap style moved to `lib/map-style.ts`, shared
  with the network map. No API change.

### Telegram notices for jobs (2026-12-01). Staff messages only
- `lib/jobs/notices.ts`: when a job's assignment, status or time changes (createJob, updateJob,
  syncRequestJobs for survey / installation jobs), `noticesFor(before, after, actor)` queues
  `FieldJobNotice` rows (migration `20261201230000_field_job_notices`): ASSIGNED to the new
  technician, UNASSIGNED to the old, CANCELLED, RESCHEDULED. The person who made the change is not told.
- The notifier sends them after a minute (`sendJobNotices`): each is checked against the job as it
  is then (an undone change is SKIPPED; a job given and taken back before they heard of it is
  silent), several for one person become one message with one line per job, the strongest news per
  job. Telegram private chat if linked (My alerts), else e-mail; quiet hours hold them (dropped after a day).
- Messages link to `/field?job=<id>`, which opens the job (also on the phone, offline lists).
- Tests: `lib/jobs/notices.test.ts`, `tests/integration/field-job-notices.test.ts` (new job by
  Telegram with link, delay, once; reassign tells both, e-mail fallback; reschedule then cancel
  sends only the cancellation; own change silent; undone within the minute; quiet hours; request
  survey jobs).

### Offline job lists (2026-12-01). No device change
Technicians keep working with no signal:
- **On the phone** (`lib/jobs/field-store.ts`, IndexedDB): their own job lists and job pages (with
  van stock) are saved whenever they load with signal (job pages at most every 5 minutes). Every
  action (on my way, on site, photo, finishing) goes through one queue (`lib/jobs/field-queue.ts`,
  pure and unit-tested) and is sent in order: now if possible, else every 30 s and when the phone
  comes back online, while FiberOps is open. No signal / 408 / 429 / 5xx: kept and tried later; 401:
  kept until the same person signs in again; other refusals: shown on the job (Try again / Discard).
  The screens show the job as the technician left it ("not sent yet").
- **Server** (`lib/jobs/offline.ts`): each queued action carries an id made on the phone
  (`X-Offline-Id`); `FieldJobSync` (migration `20261201200000_field_job_offline_sync`) makes a repeat
  return the first answer without doing it again (no second van-stock take, photo or incident note);
  a refused action leaves no record, so a corrected one can be sent. Each carries `at`, the time it
  was pressed, kept between the job's creation and now; startedAt / arrivedAt / doneAt and the photo
  date use it, and notes say "sent later from a phone that was offline". Records are kept 30 days
  (the notifier tidies up hourly).
- **`/field`**: the job list on its own page for the phone, with a home-screen manifest and (in
  production only) a service worker (`public/field-sw.js`) that keeps just this page and the app's
  static files, so it opens with no signal. It never keeps `/api` answers or the sign-in page.
- **Privacy**: only the signed-in person's own jobs; dropped after 14 days; wiped (with the service
  worker's cache) on sign-out after a warning about unsent work, and when another person signs in.
- Dispatching (new job, reassign, cancel) stays online-only. Photos already on the server do not show
  with no signal (only their count).
- Tests: `lib/jobs/field-queue.test.ts`; `tests/integration/field-jobs-offline.test.ts` (requests built
  exactly as the phone builds them: times kept, repeats of moves / photos / finishing done once,
  refusal leaves no trace, an id cannot be reused by someone else, 30-day tidy-up).

### T11. Inventory purchasing, exports and the management summary (2026-11-30). No device change
- **Suppliers** (`InventorySupplier`; Inventory → Suppliers; inventory managers). Items get a unit
  cost, a warranty in months and a usual supplier. Receipts (Record stock → Receipt) and deliveries
  (Restock) record the supplier, invoice / order number and the cost of one unit; the last price
  becomes the item's cost. A serial received gets its supplier, purchase date, cost and **warranty
  until** (purchase + the item's warranty months).
- **Low stock** (`lib/inventory-stock.ts`): an item is low when what is available (on hand less
  reserved, active locations) is at or under its reorder level (0 = not watched). Inventory shows
  them; a **daily Telegram message** (Inventory → low stock → settings: on, time, to inventory
  managers who connected Telegram and / or groups) is sent by the notifier once a day.
- **Excel exports** (real .xlsx, written by `lib/xlsx/writer.ts` without a library; header row,
  filters, frozen header, number / money / date formats): Inventory → Export to Excel (stock and
  value, by location, serials and warranty, 12 months of movements, suppliers); billing detail for a
  period (subscribers with wallet, payments with receipt numbers, charges with invoice numbers and
  VAT, adjustments; Accounts and administrators).
- **Management summary** (menu: Management summary; administrators and Accounts): one month —
  customers, money (collected, billed, owed, prepaid credit), connection requests, network (devices
  up, ONUs online, alarms), incidents (opened, closed, median time to close), field jobs, inventory
  (stock value, low items) — each only for modules the organization has; PDF and Excel.
- API `GET/POST/PATCH /api/inventory/suppliers`, `GET/PUT /api/inventory/alerts`,
  `GET /api/inventory/export`, `GET /api/billing/export`, `GET /api/summary[?format=pdf|xlsx]`.
  Migration `20261201190000_t11_inventory_purchasing`. Tests: `lib/xlsx/writer.test.ts`,
  `tests/integration/inventory-t11.test.ts`.
- Not done: purchase orders before delivery, stock valuation by average cost (last price is used),
  low-stock e-mail.

### T12. Huawei and ZTE provisioning (2026-11-30). PREVIEW, UNVERIFIED: nothing is sent
No Huawei or ZTE OLT was available to test on, so, like T5, everything is preview: the same
operations (register, rename, reboot, disable, enable, remove) build the exact commands, go
through request and approval, and wait; sending stays off (`FIBEROPS_DEVICE_SEND`).
- **One set of templates per make** (`lib/provisioning/templates.ts` `DEFAULT_TEMPLATES`): VSOL (T5),
  Huawei MA5600T / MA5800 (`config`, `interface gpon F/S`, `ont add P ID sn-auth <hex> omci
  ont-lineprofile-name … ont-srvprofile-name … desc …`, `service-port vlan … gpon F/S/P ont ID …`,
  `ont modify / reset / deactivate / activate / delete`, `undo service-port`, `save`) and ZTE C300 /
  C320 (`interface gpon-olt_F/S/P`, `onu ID type <onu type> sn …`, `interface gpon-onu_F/S/P:ID`,
  `name`, tcont / gemport / service-port, `pon-onu-mng … reboot`, `shutdown`, `no onu`, `write`).
  Every make is marked **unverified** (`VERIFIED`) and every preview says so.
- **Values**: {pon} (0/1 or 0/1/0), {frame} {slot} {port} from the PON port's name ("GPON0/1",
  "GPON 0/1/0", "gpon-olt_1/2/3"), {serialhex} (HWTC12AB34CD → 4857544312AB34CD). ONU numbers:
  Huawei 0–127, VSOL and ZTE 1–128. Profiles per make (Huawei: line and service profile of the same
  name; ZTE: the ONU type).
- **Settings**: Provisioning settings → Command templates → VSOL / Huawei / ZTE, each with its own
  profiles and templates (stored under `settings.provisioning.vendors`; VSOL where T5 kept it).
- **Telnet**: Huawei paging ("---- More ----"), confirmations ("(y/n)[n]:", "[yes/no]:", answered
  for approved commands and noted in the output) and optional-parameter questions ("{ <cr>|… }:").
- **Read-back**: Huawei through its existing ONT reader; ZTE through the ZTE ONU reader added on
  2026-12-01 (below), itself unverified.
- Needed before any of it is used: a Huawei and a ZTE OLT in a lab or partner network, a test of
  every operation on a spare port, then `VERIFIED` set for that make.

### ZTE ONU reader (2026-12-01). Reads only, UNVERIFIED
ZTE C300 / C320 / C600 OLTs now get the full ONU list like Huawei and VSOL: online / offline and why
(lost signal, power), serials, names, ONU type, received and transmitted light, customer matching,
grouped alarms, the OLT dashboard, and read-back for ZTE provisioning. Written from ZTE's MIB, not a
real OLT: walk one ZTE OLT before relying on it (docs/p7-nms.md §30). No temperature or waiting list.

### T6. IP address management (2026-11-30). Records and reads only
- **Prefixes** (`IpPrefix`, IPv4 and IPv6): use (infrastructure, management, loopbacks, transit,
  customer static, PPPoE / DHCP / CGNAT pool, public block), PoP, VLAN, gateway, ASN and
  "announced". Nesting is computed from the networks; each shows how many addresses are in use.
- **Addresses in use**, from every source without copying: recorded addresses (`IpAssignment`:
  static, reserved, gateway; customer or device), subscriptions' static IPs, PPPoE session
  addresses (RADIUS accounting, online or last 7 days), and what routers report (`IpObservation`).
- **Router reads** (`lib/ipam/collect.ts`): IP-MIB interface addresses and masks, and the ARP
  table, every device with SNMP, once an hour (poller), "Read routers now"; kept 30 days.
- **VLANs** (`IpVlan`), with VLAN numbers found in device interface names (vlan300, ether1.300)
  suggested.
- **Problems**: an address used by two customers, configured on two devices, answering from two
  MACs; a fixed address inside a pool; a reserved address in use; addresses outside every prefix;
  pools and customer blocks 90 % full. **Suggestions**: networks seen on router interfaces that no
  prefix covers, one click to add.
- **Search**: an address, a network, a customer, a MAC.
- Not done: CGNAT port-block tracking. (MikroTik DHCP leases and pools, and IP conflict alarms: below.)

### IP conflict alarms (2026-12-01). Alarms only; nothing changes a device
- `lib/ipam/alarms.ts`: every 5 minutes per organization (poller, after the address reads) IPAM's
  problems are worked out and the serious ones become alarms on the device they involve
  (`Problem.deviceIds` / `key`, set by `findProblems`):
  `IP_CONFLICT` (MAJOR): two customers, two devices, two MACs (ARP / bound DHCP), DHCP on a fixed
  address; `IP_POOL_FULL`: a router pool at 90 % (WARNING) or full (MAJOR).
- One alarm per device and type, its detail listing every item; updated in place (an acknowledgement
  is kept), cleared with an event when nothing is left; recovery messages go out like other types.
- A problem must last 30 minutes first (first-seen times kept in `NmsWorkerState`
  `ipam.conflicts.<org>`); one that goes away starts the wait again. Problems involving no monitored
  device stay on the Problems tab. Not an incident type.
- Tests: `lib/ipam/alarms.test.ts` (what alarms, the 30-minute wait, grouping and severity);
  `tests/integration/ipam-alarms.test.ts` (wait, open per type, records-only problem ignored,
  unchanged, acknowledgement kept on change, clear).

### MikroTik DHCP leases and pools for IPAM (2026-12-01). Reads only
- **How**: RouterOS v7 REST API, GET only (`lib/nms/routeros-rest.ts`), with the REST login saved for
  configuration backups (T7; read, api, rest-api rights). Lists `/ip/dhcp-server/lease`, `/ip/pool`
  and `/ip/pool/used`, every 15 minutes per router (poller, after the SNMP address reads; "Read
  routers now" includes it).
- **Leases** (`lib/ipam/dhcp.ts`): IP observations with source DHCP: address in use (or reserved),
  MAC, host name, server, status (bound / waiting), dynamic or static, expiry, comment (new columns
  `IpObservation.hostName`, `detail`). The router's list is the truth: after each read, leases no
  longer on it are removed (unlike ARP sightings, kept 30 days).
- **Pools** (`IpRouterPool`): name, ranges as configured (a-b, single addresses, prefixes), size,
  how many are handed out now (DHCP and PPP), next pool; the recorded prefix holding each.
  Migration `20261201220000_ipam_dhcp`.
- **Problems added**: DHCP handing out a customer's fixed address (error); a fixed address inside a
  router pool; two MACs on one address now also from bound leases; a reserved address with a bound
  lease; a router pool 90 % full or more. Search finds host names.
- Screen: IP addresses → **Router pools** tab; leases under Addresses ("DHCP lease").
- Tests: `lib/ipam/dhcp.test.ts` (lease and pool parsing from REST-shaped rows, ranges);
  `tests/integration/ipam-dhcp.test.ts` (a fake router: GET of the three lists with the saved login,
  stored leases and pools, problems, search, removal of gone leases and pools, no login, read now).
- Screen: Network monitoring → **IP addresses**. API `GET/POST /api/nms/ipam` (audited).
  Migration `20261201120000_ipam`. Tests: `lib/ipam/*.test.ts`, `tests/integration/ipam.test.ts`.
