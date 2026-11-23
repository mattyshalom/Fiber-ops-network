# Real-equipment pilot: network monitoring

**Goal:** one week with FiberOps watching a small, real part of the network next to
the tool you use today, to prove it detects every real problem, raises no noise,
and tells the right people. Nothing on the devices is changed except a read-only
SNMP access.

**Scope (suggested):** the core router TN-CORE-RB (CCR2004), the switches between
it and one OLT, and that OLT (reachability, uplinks, PON ports, CPU and memory; ONT
status comes with OLT support, N4). Add the CCR2116 if convenient.

## 1. Decide first

| Decision | Why it matters | Default if undecided |
|---|---|---|
| **Which machine runs FiberOps for the week** | It must reach the management network and stay on day and night. The machine you ran `snmpwalk` from already reaches TN-CORE-RB. | That machine, with FiberOps running locally |
| **Who is told about alarms** | Alerts go by Telegram or e-mail to named people | You plus the NOC engineer on duty |
| **Telegram bot and/or SMTP account** | Without one of them, alerts only show inside the app | Telegram (5 minutes to set up, see operations.md) |
| **The comparison tool** | What FiberOps is measured against | Your current monitor |

## 2. Set up (about an hour)

1. **Turn on monitoring.** In `.env` add `NMS_ENABLED=true` (and the Telegram / SMTP
   settings from docs/operations.md, plus `APP_URL`). Start the app (`npm run dev`),
   the poller (`npm run nms-poller`) and the notifier (`npm run nms-notifier`), each
   in its own terminal. They must keep running all week; if the machine sleeps,
   monitoring stops (turn sleep off).
2. **Allow the management networks.** Network monitoring → Settings: add the
   management subnet(s), e.g. `10.20.0.0/24`. Nothing outside them is ever contacted.
3. **Give each device read-only SNMP**, allowed from this machine's address only.
   On RouterOS v7:
   ```
   /snmp community add name=<read-only-community> addresses=<this machine's IP>/32 read-access=yes write-access=no
   /snmp set enabled=yes
   ```
   On switches and OLTs, the vendor's equivalent: a read-only community (or SNMPv3
   user) restricted to this machine. If the device has a firewall, allow UDP 161
   from this machine.
4. **Add each device** (Network monitoring → Add device): name, type, address,
   community. Press **Test connection** before saving: it pings and reads the device,
   fills in vendor and model, lists what it can monitor, and says what to fix if
   something fails (wrong community, address not allowed on the device, ICMP blocked,
   restricted SNMP view). Save when it passes.
5. **Describe the network.** For each device set its **Upstream device** (switch →
   core router, OLT → switch) and **Site**. Then, when the core fails, you get one
   alarm instead of one per device.
6. **Keep history on the ports that matter**: uplinks, the OLT's uplink, the
   transit / upstream ports. Their traffic and light graphs, and their availability,
   come from this.
7. **Alerts.** Alerts → My alerts: connect Telegram (each person). Who is told: a rule
   for critical and major alarms to the duty person, escalating to you after 15
   minutes if nobody acknowledges. Set quiet hours if wanted.
8. **Planned work during the week:** open **Maintenance** first, so it is recorded but
   not announced, and counted as planned in the availability report.

## 3. Check it is right (first day)

Compare a few numbers with the devices themselves. They should agree:

| What | In FiberOps | On the device |
|---|---|---|
| Uptime, CPU, memory | Device page | `/system resource print` |
| Temperature | Device page | `/system health print` |
| SFP light (rx / tx) | Light column | `/interface ethernet monitor sfp-sfpplus1 once` |
| Port up / down and speed | Interfaces table | `/interface print` |
| Traffic on an uplink | Graph | `/interface monitor-traffic <port> once`, or your current tool |

Then a controlled test, in a maintenance-free moment and with the team told first:
unplug one unused or redundant port (or shut it down), check that an alarm opens,
an alert arrives, the port shows down, and that everything clears when it is back.

## 4. During the week (5 minutes a day)

- Open Network monitoring: anything down, degraded or alarming that you did not know about?
- For every real event, note it in the table below, in both tools.
- Acknowledge alarms from Telegram or the app, so escalation is tested too.

| Date / time | What happened | Current tool: noticed at | FiberOps: alarm at | Alert received (who, how) | Notes |
|---|---|---|---|---|---|
| | | | | | |

## 5. Pass or not

The pilot passes if, over the week:

1. **Nothing missed:** every outage the current tool saw, FiberOps saw too.
2. **Fast enough:** a device down is alarmed within about 2 minutes (two missed
   60-second polls); a port down within 1 minute.
3. **Little noise:** on average no more than one alarm a day that was not a real
   problem (if there are more, the limits under Settings are adjusted).
4. **People told:** every critical / major alarm reached the right person, and
   escalation worked when nobody acknowledged.
5. **Numbers agree** with the devices (section 3), and the availability report for
   the week matches what actually happened.

## 6. After the pilot

- Agree the changes it showed are needed, then add the rest of the routers and switches.
- With the SNMP access now in place, take the **OLT walks** (Huawei, ZTE, VSOL; see
  docs/p7-nms.md §12) and the **CCR2116 walk** (§14). They unlock ONT monitoring (N4),
  linking ONT failures to fibre records (N5), and the remaining sensors.
- Decide **where FiberOps will run** for good (a server on the management network, or
  in the cloud with a small poller at a PoP, N7).

## Known limits during the pilot

- ONTs (customers' routers) are not monitored yet: that is N4.
- On MikroTik, fans and power supplies are shown but not alarmed until a CCR2116 walk
  confirms their units.
- The availability report counts an outage from when it is reported (two missed
  polls), about a minute after the real failure.
