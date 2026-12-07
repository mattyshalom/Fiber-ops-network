# FiberOps setup guide

Step-by-step set-up of every part of ThinkNet FiberOps, for the administrators and senior
staff who run it. Each setup says who can do it, what you need first, the steps, and how to
check that it worked.

Two places hold settings:

- **The server's `.env` file** holds switches and server secrets. Only the person who runs the
  server edits it, and every change needs a redeploy (`scripts/deploy.sh`).
- **The app** holds everything else, including payment and WhatsApp keys. Keys entered in the
  app are stored encrypted and never shown again in full.

Never put a real password, token or key in `.env.example`. That file is shared with the code.

**Suggested order:** 1 (or 1a on a laptop, or 1c on a customer's own server) → 1b → 2 → 2a → 2b → 3, then the network records (6a to 6e) and monitoring (5, 6),
then the parts you use. For billing, follow 12 to 20 in order, then 21 for new customers.

Nothing in sections 2a and 6a to 6f touches your routers or OLTs: they are records in the app.
The parts that can affect live customers are marked **(live network)**: RADIUS (13, 14, 20),
billing going live (16) and messages to customers (18, 19).

---

## 1. Server and first sign-in

**Who:** whoever runs the server.

### Before you start
- A Linux server with Docker and Docker Compose, `curl`, and a TLS reverse proxy (Caddy, nginx or similar).
- A domain name pointing at the server. Sign-in only works over HTTPS.

### Steps
1. Copy the example settings: `cp .env.example .env`.
2. In `.env`, set at least:
   - `SESSION_SECRET`: generate with `openssl rand -base64 48`.
   - `POSTGRES_PASSWORD`: a long random value. It is fixed when the database is first created.
   - `BOOTSTRAP_ORG_NAME`, `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD`: your company name and the first administrator.
   - `APP_URL`: the address people will open, for example `https://ops.example.com`. Alerts, WhatsApp messages and customer links use it.
   - `P5_TIME_ZONE`: `Africa/Lagos`.
   - Leave `SEED_DEMO_DATA="false"`.
3. Run `scripts/deploy.sh`. It checks `.env`, builds, migrates the database and waits for the app to be healthy.
4. Point the reverse proxy at `127.0.0.1:3000` (or your `APP_PORT`).
5. Sign in with the bootstrap administrator and change the password when asked.
6. Remove `BOOTSTRAP_ADMIN_PASSWORD` from `.env`.
7. Make the platform operator (the company that runs the platform). On the server:
   - A separate operator organization: `npm run platform-admin -- --setup "<Company name>" <e-mail> "<Full name>"`.
   - Or your own organization as the platform's home: it must be marked as the platform
     organization once, directly in the database (there is no button or command for it); then
     `npm run platform-admin -- <administrator's e-mail>`.
   Only operators in the platform organization see the **Platform console**; no ISP added later
   ever does, and the role cannot be given from inside the app.
8. **Never run the demo seed (`prisma db seed`) on a server with real data.** It resets an
   organization's name and adds demo records.

### Check it worked
- `scripts/deploy.sh --status` shows the containers running and the health check passing.
- You can sign in at your HTTPS address. If sign-in does nothing, the site is being served over plain HTTP.
- `npm run platform-admin` lists the platform organization and its operators.

---

## 1a. Hosting on a stationed laptop (Ubuntu) with Cloudflare Tunnel

**Who:** whoever runs the server, with someone who can sign in to the domain's DNS.

Use this to run FiberOps on a laptop in the office until it moves to a proper server. A
Cloudflare Tunnel gives it an HTTPS address without opening any port on your router and
without a fixed public IP. The laptop polls your routers and OLTs, so it must sit on a network
that reaches their management addresses.

### Before you start
- A laptop with at least 8 GB of memory and an SSD with 60 GB free, a wired Ethernet port and a
  UPS. A laptop that switches off in a power cut stops monitoring and alarms.
- Ubuntu 24.04 LTS (desktop or server).
- A domain whose DNS is managed by Cloudflare (the free plan is enough). If the domain is
  elsewhere, add it to Cloudflare and change its nameservers at the registrar first; Cloudflare
  shows the domain as **Active** when that is done.
- A USB stick to carry `.env` and the database export. Never send either through chat,
  e-mail or a cloud folder: they hold customer records, staff accounts and device credentials.

### Steps: prepare the laptop
1. Install Ubuntu 24.04. Full-disk encryption is offered during the install: it protects the
   data if the laptop is stolen, but someone must type the passphrase after every restart.
   Choose it if someone is always on site.
2. Keep it running with the lid closed. In `/etc/systemd/logind.conf` set
   `HandleLidSwitch=ignore` and `HandleLidSwitchExternalPower=ignore`, then run:
   `sudo systemctl restart systemd-logind` and
   `sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target`.
3. In the laptop's BIOS, turn on "power on after AC loss" if it has it.
4. Give it a fixed address: a DHCP reservation for its Ethernet port on your router.
5. Update it and install the tools:
   `sudo apt update && sudo apt upgrade -y && sudo apt install -y git curl unattended-upgrades`.
6. Install Docker: `curl -fsSL https://get.docker.com | sudo sh`, then
   `sudo usermod -aG docker $USER`, sign out and back in, and check with `docker compose version`.
7. Turn on the firewall: `sudo ufw allow OpenSSH && sudo ufw enable`. No other inbound port is
   needed. The app and database listen on 127.0.0.1 only, and the tunnel connects outwards.
8. Check that it reaches the network: `ping <OLT management address>` and
   `ping <core router address>` (the addresses in **Network monitoring**). If they do not answer, monitoring will show everything down. Fix the cabling or
   routes first.

### Steps: move the app and its data
1. On the laptop: `git clone <repository address> fiberops && cd fiberops`.
2. Make `.env`: `cp .env.example .env`, then fill it in (`nano .env`):
   - `SESSION_SECRET`: **exactly the same value as on the old machine.** Stored SNMP
     credentials and payment keys are encrypted with it, so a new value makes them unreadable.
     Copy `WEBHOOK_SECRET_KEY` too if the old `.env` has one.
   - `POSTGRES_PASSWORD`: a new long value (`openssl rand -base64 32`).
   - `APP_URL`: the address you will use below, for example `https://ops.example.com`.
   - `NMS_ENABLED`, `CHAT_ENABLED`, `KPI_ENABLED`, `BILLING_ENABLED`: `"true"` for the parts in use.
   - The Telegram, e-mail and WhatsApp settings from the old `.env`.
   - `P5_TIME_ZONE="Africa/Lagos"`, `SEED_DEMO_DATA="false"`, and leave the `BOOTSTRAP_*` lines empty:
     the accounts come with the data.
3. On the old machine, stop the app and its workers, then export the database:
   `bash scripts/move-export.sh tn-fiberops-database-1 <folder>`. It writes
   `fiberops-move-<date>.dump`, checks it can be read back, and prints a SHA-256 and the
   record counts. Copy the file to the laptop on the USB stick.
4. On the laptop, check the copy: `sha256sum fiberops-move-<date>.dump` must match.
5. Load it: `bash scripts/move-restore.sh fiberops-move-<date>.dump`. It starts only the
   database, refuses to overwrite one that already holds data (unless `--replace`, which
   saves it first), restores the export, applies newer migrations and prints the same counts.
   They must match the export's.
6. Start everything: `scripts/deploy.sh`. It backs up, builds, starts the app and workers and
   waits for the health check. RADIUS and the billing worker stay off: they are only started
   with the billing profile, during the billing go-live steps (12 to 20).
7. From this point the laptop is the only copy in use. Leave the app and workers on the old
   machine stopped: two notifiers on the same Telegram bot compete for messages and send every
   alarm twice.

### Steps: Cloudflare Tunnel (the HTTPS address)
1. In the Cloudflare dashboard, open **Zero Trust** → **Networks** → **Tunnels** →
   **Create a tunnel** → **Cloudflared**, and name it, for example `fiberops-laptop`.
2. Choose **Debian**/**Ubuntu** and run the install command it shows on the laptop. The command
   holds the tunnel's token: do not paste it anywhere else. It installs `cloudflared` as a
   service that starts at boot.
3. Add a **public hostname**: subdomain `ops`, your domain, type **HTTP**, URL
   `localhost:3000`. Save.
4. Open `https://ops.<your domain>` and sign in. The `APP_URL` in `.env` must be this address;
   if you changed it, run `scripts/deploy.sh` again.

### Steps: backups off the laptop
1. The `backup` service writes a database backup every night to `BACKUP_DIR`
   (default `./backups`) and tests a restore every Sunday (section 11).
2. A backup on the same laptop dies with it. Set `BACKUP_COPY_DIR` to the USB disk or a
   cloud-synced folder, with `BACKUP_COPY_PASSPHRASE` so the copies are encrypted (section 11).
3. Look at **Platform console → Database backups** once a week.

### Check it worked
- `scripts/deploy.sh --status` shows the containers running and the health check passing.
- `systemctl status cloudflared` shows **active (running)**, and the tunnel is **Healthy** in
  the Cloudflare dashboard.
- **Network monitoring** shows the core router and the OLT **up** within a few minutes, and the
  ONT list fills in after a **Refresh now**.
- A test alarm reaches Telegram once, not twice.
- After a restart of the laptop (unplug and replug the power), the app comes back on its own.

---

## 1b. One-click updates (the updater)

**Who:** whoever runs the server, once. After that, the server owner's administrators update
from the app.

The **Updates** screen (and a banner on the overview) shows new versions with their list of
new features and fixes. An administrator chooses **Update now** or **Tonight** (01:00); nothing
is ever installed without that. The work is done by the updater, a small service on the server:
it backs up the database, installs the new version, checks it works, and puts the old version
and data back by itself if it does not. See `docs/p14-updates.md`.

**(live network)** During an update the app, the monitoring poller, the alert notifier and (if
billing is on) the billing worker stop for 1 to 3 minutes. RADIUS keeps running. Prefer
**Tonight**.

### Before you start
- The server is set up (section 1 or 1a) and was started with `scripts/deploy.sh`.
- `openssl version` shows 3.0 or newer (Ubuntu 22.04 and 24.04 do).
- From ThinkNet: the file `scripts/release-signing.pub.pem` (comes with the code) and, for
  sites that do not build from source, a download key.

### Steps
1. If ThinkNet gave you a download key, add it to `.env`:
   `FIBEROPS_REGISTRY_USER="<user>"` and `FIBEROPS_REGISTRY_TOKEN="<key>"`. It can only download
   FiberOps; keep it private.
2. Install the service, from the FiberOps folder, with the account that runs FiberOps:
   `sudo scripts/updater.sh install`.
3. Check: `scripts/updater.sh status`. Follow it with `journalctl -u fiberops-updater -f`.

### Check it worked
- In the app, **Updates** no longer says the updater is not running, and **Check now** fills in
  "Last checked" within a minute.
- If it says the release list's signature does not match, do not continue: tell ThinkNet.
- After an update, **Updates** shows it as **Done**, and the version at the bottom of the menu
  changes. A pre-update backup stays in `BACKUP_DIR` (`pre-update-<from>-to-<to>-<time>.dump`).

### If an update goes wrong
- **Rolled back**: the new version did not start, so the updater put the previous version and
  its data back. Nothing needs doing; send ThinkNet the file `.deploy/update-failed-<version>.log`.
- **Failed, nothing was changed**: the download or the backup did not work. The app kept running.
- **Failed, the server needs attention** (rare): read `.deploy/ROLLBACK-FAILED`. Restore the
  named backup with `APP_VERSION=<previous version> bash scripts/move-restore.sh <backup> --replace`
  (the previous version is in `.deploy/current`), then `APP_VERSION=<previous version> docker compose up -d`.
- To stop updates altogether: `sudo scripts/updater.sh uninstall`.

---

## 1c. Installing on a customer's own server (no source code)

**Who:** ThinkNet's engineer, or the customer's server administrator with ThinkNet's help.

For an ISP that wants FiberOps on its own premises. The server gets the released image only,
never the source code. Updates then come from the app's **Updates** screen (section 1b).

### Before you start
- From ThinkNet: a **download key** (user name and key) for this customer. Keep it private: it
  can download FiberOps.
- A server or stationed laptop with Ubuntu 24.04 (or 22.04), prepared as in section 1a "prepare
  the laptop" (fixed address, no sleep, firewall, Docker installed, user in the `docker` group).
- `sudo apt install -y curl openssl python3` (usually already there).
- The company name, the first administrator's e-mail, and the HTTPS address staff will use.

### Steps
1. On the server, as the user who will run FiberOps, download the installer and run it:
   `curl -fsSLO https://raw.githubusercontent.com/mattyshalom/fiberops-releases/main/install.sh && bash install.sh`
   (FiberOps goes into `~/fiberops`; another folder: `bash install.sh --dir /opt/fiberops`).
2. Answer its questions: download key user name and key, company name, administrator e-mail,
   address. It checks ThinkNet's signature, downloads the newest version, writes `.env` with
   fresh secrets, starts FiberOps, and asks for your password once to install the updater.
3. Write down the temporary password it prints: it is shown only once. The administrator
   chooses their own at the first sign-in.
4. Give it its HTTPS address: section 1a "Cloudflare Tunnel", or a reverse proxy to the port it
   prints. Sign-in only works over HTTPS.
5. Copy `~/fiberops/.env` to a USB stick and keep it safe. Without it, a restored backup cannot
   read stored passwords and keys.
6. Continue with section 2. The organization created here owns the server, so its administrators
   see **Updates**.

If a port is already taken on that server, run for example
`APP_PORT=3100 DB_PORT=55500 bash install.sh`.

### Check it worked
- The install ends with "FiberOps <version> is running", and `~/fiberops/scripts/updater.sh status`
  shows the service active.
- You can sign in at the HTTPS address, and **Updates** says it is up to date.

---

## 2. Staff accounts and roles

**Who:** administrators.

### Before you start
- Each person's name and work e-mail, and which regions and PoPs they cover.

### Steps
1. Open **Staff management** → **Create staff account**.
2. Enter **Full name**, **Email** and an **Initial password** of 12 characters or more. The person changes it at first sign-in.
3. Choose the **Department role**:

   | Role | Typical use |
   |---|---|
   | Administrator | Everything, including settings, billing set-up and imports |
   | NOC engineer | Network monitoring, alarms, fibre links, disconnecting subscribers |
   | Customer support | Incidents, subscribers, office payments, the support queue |
   | Field engineer / Field supervisor | Fieldwork, surveys, incident work (field supervisors also assign jobs) |
   | Network planner | Projects, plans and network records |
   | Accounts | The finance side only: lands on the financial overview (section 19b) |

4. Tick the **Regions covered** and **PoPs covered** so their queues show the right work.
5. Send the person the address and the initial password by a private channel.

### Check it worked
- The person signs in, is asked to change the password, and lands on their department's dashboard
  with only their department's menu (below).
- The new account appears in **Audit history**.

Staff management cannot give anyone the platform-operator role, and an administrator's own
role cannot be changed there.

### What each department sees
Everyone except administrators belongs to a department. They land on their department's
**Dashboard** and their menu lists only their department's screens; other screens cannot be
opened. Each figure on a dashboard opens the screen where that work is done, and the dashboard
refreshes every minute. Items still follow the organization's modules (a screen whose module is
off does not appear).

| Department (role) | Dashboard shows | Menu |
|---|---|---|
| Network operations (NOC engineer) | Devices down, ONUs offline, critical and major alarms with the latest open alarms; incidents with the NOC and not yet acknowledged; field jobs open; low stock. A banner when monitoring readings are paused | Dashboard, NOC wall, Network monitoring, Incidents, Team queue, Incident reports · Network map, Connections, Field jobs, Inventory · Subscribers |
| Engineering (field engineer) | My open jobs, overdue, done this week with my hours, what is next; incidents with engineering and assigned to me; low stock | Dashboard, Field jobs, Team queue, Incidents · Network map, Closure tracking, Inventory |
| Customer support | Open tickets (waiting for us, not assigned) with the latest; new connection requests; customers in grace and suspended; open incidents and the customers affected, and those back with support | Dashboard, Support desk, Subscribers, Connection requests · Incidents, Incident reports, Field jobs, Network map |
| Network planning (network planner) | Active projects, surveys to review with the list; PoPs, FDTs / FATs, cables, customer ports in use; requests at survey; low stock | Dashboard, Network map, Projects, Connections, Box records, Surveys · POP management, Closure tracking · Network health, Fault localization, Sales forecast · Inventory |
| Field operations (field supervisor) | Jobs not assigned, with technicians, overdue, done this week with team hours; surveys in the field and sent back; low stock | Dashboard, Field jobs, Surveys, Network map, Projects · Connections, Box records, POP management, Closure tracking · Inventory |
| Accounts | The financial overview (section 19b) | Finance screens only (section 19b) |

All departments also have **Team chat** and **My performance** under GENERAL. Administrators keep
the full menu and land on the operations overview.

---

## 2a. Your organization: name, logo and the platform console

**Who:** administrators; the platform operator for the console.

### Steps: your organization
1. Open **Staff management** → **Your organization**.
2. **Upload logo**: PNG, JPEG or WebP up to 512 KB (a wide logo on a transparent background looks
   best). It appears in the top bar for everyone in your organization. SVG is not accepted.
3. **Brand colour**: pick your colour (ThinkNet blue by default; eight to choose from). The top bar,
   buttons, links and highlights follow it for everyone in your organization, and so do your
   customers' pages (account page, sign-up, service paused, usage). Each colour keeps text readable
   in light and dark mode. The sign-in page stays ThinkNet's.
4. If your organization started with **sample data**, remove it here (**Remove sample data**) once
   you start on your own network. Only the sample records are removed; if one of your own records
   uses a sample one, it tells you what to unlink first.

### Steps: adding another organization (platform operator only)
1. Open **Platform console** → **Add organization**: name, first administrator, modules.
2. Tick **Start with sample data** to give them a small labelled network to learn on, or leave it
   empty. The administrator gets a one-time password shown once.
3. Switch modules on or off, or suspend an organization, from its row. Every change is audited.

### Check it worked
- The top bar shows your organization's name and logo (and **SAMPLE DATA** while the sample is loaded).

---

## 2b. Two-step sign-in and sign-in history

**Who:** everyone sets up their own; administrators require it and reset lost phones.

After the password, FiberOps asks for a 6-digit code from an authenticator app on the phone
(Google Authenticator, Microsoft Authenticator, Authy or similar), so a stolen password alone
cannot sign in. It will be needed by anyone who approves or makes changes on network equipment.

### Steps: your own account
1. Press the **shield** button in the top bar → **Set up two-step sign-in**.
2. In the authenticator app, add an account and scan the QR code (or type the setup key shown).
3. Enter the 6-digit code the app shows → **Turn on**.
4. **Save the 10 recovery codes** (print them or keep them in a password manager). Each signs you
   in once if you lose your phone. They are not shown again; **New recovery codes** replaces them.

### Steps: administrators
1. **Staff management** → **Security**: tick **Require two-step sign-in for administrators and
   NOC engineers**. Your own must be on first. Those without it are asked to set it up as soon as
   they open FiberOps, and cannot continue until they do.
2. A colleague lost their phone and their recovery codes: **Reset (lost phone)** next to their
   name. They are signed out and set it up again on the new phone.
3. An administrator lost both: on the server, `npm run reset-two-factor -- <e-mail>`
   (in Docker: `docker compose run --rm app npm run reset-two-factor -- <e-mail>`).
4. **Sign-in history** (same panel) lists the last 200 attempts with the device and address;
   tick **Failed only** to see wrong passwords and codes. Everyone sees their own under the
   shield button. Kept 180 days.

### Check it worked
- Sign out and in again: after the password, the code is asked.
- The staff list shows **On** next to the people who set it up.

---

## 3. Turning features on

**Who:** whoever runs the server.

Several parts of the app are off until switched on in `.env`. Change the value, then run `scripts/deploy.sh`.

| Switch | Turns on |
|---|---|
| `NMS_ENABLED=true` | Network monitoring and its alerts (section 5) |
| `CHAT_ENABLED=true` | Team chat (section 8) |
| `KPI_ENABLED=true` | Staff KPIs and appraisals (section 9) |
| `BILLING_ENABLED=true` | Subscribers, RADIUS and prepaid billing (sections 12 to 20) |
| `P5_WEBHOOKS_ENABLED=true` | Webhooks to other systems (section 10) |
| `P5_DEGRADATION_JOB_ENABLED`, `P5_SLA_FORECAST_ENABLED` | Nightly network health and SLA forecasts |

The switches turn a part on for the whole server; each organization's modules then decide who has
it. If a menu item is missing for an organization that has the module, the switch is off: running
the app without these lines in `.env` (for example a plain `npm run dev`) hides those parts.

### Check it worked
- The matching item appears in the left-hand menu after the redeploy (for example **Network monitoring**, **Team chat**, **Performance**, **Subscribers**).

---

## 4. Incident SLA targets

**Who:** administrators.

### Before you start
- Your working hours and the repair times you promise per severity.

### Steps
1. Open **Incident SLA targets**.
2. Tick **Enable SLA timers**.
3. Under **Business hours**, set the time zone (`Africa/Lagos`), the workday start and end, and the working days.
4. Under **Severity mapping**, set the target time for each severity.
5. Optional, WhatsApp alerts when an incident is close to breaching: in `.env` set `WHATSAPP_PROVIDER` (`meta` or `twilio`) and that provider's `META_WHATSAPP_*` or `TWILIO_*` values, then redeploy. Staff receive them only if their profile has a phone number and they agreed to WhatsApp.

### Check it worked
- Open a test incident: it shows a countdown to its target that pauses outside working hours.

---

## 5. Network monitoring

**Who:** administrators; NOC engineers for day-to-day use.

### Before you start
- `NMS_ENABLED=true` (section 3).
- The server can reach your management network. From the server, `ping <router IP>` works.
- Each device allows SNMP from the server's address, with a read-only community (or SNMPv3 user). UDP 161 is open from the server to the devices.

### Turn on read-only SNMP on a MikroTik (RouterOS 7)
Try it on one router first.

```
/snmp community add name=<read-only-community> addresses=<NMS server IP>/32 read-access=yes write-access=no
/snmp set enabled=yes
```

- Restrict or disable the built-in `public` community; by default it answers any address.
- If the router's input firewall drops by default, allow UDP 161 from the NMS server only.
- For SNMPv3, add the community with `security=private`, `authentication-protocol=SHA1`, `encryption-protocol=AES` and two passwords of 8+ characters. In the app choose v3, user = the community name, SHA / AES-128.

### Steps
1. Open **Network monitoring** → **Allowed networks** and add your management networks (for example `10.20.0.0/16`). The poller contacts nothing outside them.
2. **Add device** (name, address, kind, SNMP version and community) or **Import CSV** (download the template from the import panel).
3. Set each device's site to its PoP. This is needed later for fibre links (section 6).
4. On the device page, tick **History** on uplinks and other important ports to keep their traffic graphs.
5. Under **Settings**, review the alarm limits: high temperature (device 75 °C, SFP 70 °C), low light (−18 dBm) and storage nearly full (90 %).
6. Before planned work, open **Maintenance** on the Network monitoring screen so that its alarms are recorded but not announced.
7. Optional: turn on desktop alerts in each browser from the Network monitoring screen (HTTPS only).
8. Behind nginx, do not buffer the live stream; the browser otherwise falls back to checking every 30 seconds:

```nginx
location ~ ^/api/(live|nms)/stream$ {
    proxy_pass http://app:3000;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_read_timeout 3600s;
}
```

### Steps: OLTs and ONTs (Huawei, VSOL, ZTE)
1. Add the OLT with kind **OLT** and SNMP (read-only community). Within a few minutes its page shows an **ONTs** section: online count, lost signal (fibre), power off, weak light, PON ports.
2. Set the OLT's **Upstream device** (Edit device) to the router it hangs off. When that router is down, the OLT's alarms are grouped under it instead of flooding the NOC.
3. Match ONTs to customers with **Match customers** in the ONTs section, or let the network assistant (section 6e) suggest them. Suggestions come from names, phone numbers and account numbers (for example `IFB221`) in the ONT's description, or in the ONU name the OLT reports (VSOL: `GPON01ONU11 IFB221-…`), and from ONTs that go down together with a customer's PPPoE login. Or import a list of `serial,account`. **Tip:** write the account number into each ONT's description on the OLT when installing; it then matches by itself.
4. Add an alert rule that includes PON alarms: "N ONTs lost signal (fibre)" and "N customers lost power".
5. **ONU discovery** (button in Network monitoring) lists, for every OLT:
   - **Waiting to be registered**: ONUs plugged into a PON port but not registered on the OLT
     (VSOL: read every minute from the OLT's auto-find list), with serial, maker, model, firmware
     and LOID. Choose who each is **for**; register it on the OLT; or **Dismiss** it with a reason.
   - **New on the network, no customer**: ONTs that appear on the OLT after discovery started (also
     those an OLT registers by itself) with no customer found. **Link** each to its customer.
   - **Same serial in more than one place**, and the **ONT history**: registered, replaced (new
     serial in the same place), moved (the customer link follows), removed. Kept a year.
   An OLT with something waiting raises one **warning** alarm ("OLT: 2 new ONUs"); include warnings
   in an alert rule to get it on Telegram. Nothing here changes the OLT: registering from FiberOps
   comes later. Huawei and ZTE waiting lists are not read yet (not checked on a real OLT); their new
   ONTs are still noticed.

**ZTE OLTs** (C300 / C320 / C600) are read like the others: ONUs online and offline and why, serials,
names, ONU type and light (no temperature). This is built from ZTE's documentation and **not yet
checked on a real ZTE OLT**: when you add one, compare a few ONUs with the OLT's own `show gpon onu
state` and `show pon power onu-rx`; if every ONU shows offline, tell us (the states are numbered
differently on that firmware).

**OLTs** (button in Network monitoring) shows every OLT at once: ONUs online, lost signal
(fibre), power off at the customer, weak light, PON ports with how full each is (128 ONUs on GPON),
the weakest ONUs and those offline across all OLTs. Open an OLT for its history graphs (ONUs
online and offline, why they are offline, weak light), its PON ports, and its parts and
temperatures where the OLT reports them over standard SNMP. History starts from the first read
after this version is running. **Refresh** reads that OLT again; nothing is ever sent to the OLT.

**ONU changes** (button in Network monitoring) is where ONUs will be registered, renamed,
rebooted, disabled or removed from FiberOps. **It is in a preview stage: nothing is sent to the OLT
yet.** You can already:
1. In **Settings**, list your ONU profiles (as named on the OLT) and the default internet VLAN, and
   compare the command templates with what your engineers type on the VSOL OLT; correct them if
   your firmware differs. An administrator can **Allow** change requests on the OLT and save its
   Telnet login (stored encrypted, never shown again).
2. From **ONU discovery → Register…**, or **Change…** on an ONU in the OLT's list, fill in the form
   and press **Preview commands** to see exactly what would be sent, then **Request**.
3. Removing or disabling an ONU (the customer loses service) waits for a second administrator or
   NOC engineer to approve. Everyone involved needs two-step sign-in.
Sending is switched on only after a test together on a spare PON port with a spare ONU.
Huawei (MA5600T / MA5800) and ZTE (C300 / C320) OLTs have their own templates and profiles (choose
the make above the templates); they are marked **unverified** until tested on a real OLT of that make.

**Config backups** (button in Network monitoring) keeps each night's configuration of your
MikroTik routers and VSOL OLTs, shows what changed, and raises a warning alarm when something did.
It only reads. To start, for each device:
1. On a MikroTik (RouterOS 7): `/ip service enable www-ssl` and a user in a group with **read, api,
   rest-api** rights (no write). On the VSOL OLT: a read-only CLI user. Reach them only over the
   management network.
2. **Add** the login (REST API for MikroTik, Telnet for VSOL) and **Turn on** the backup
   (administrators with two-step sign-in).
3. Press **Back up now** to check it works; then it runs each night between 01:00 and 05:00.
When the alarm "configuration changed" appears, open **Versions → Changes**, and press
**Reviewed** once you know who changed what. Passwords and secrets are masked on screen; the full
file can be downloaded by administrators.

**Routing & traps** (button in Network monitoring) shows each router's BGP peers and OSPF
neighbours, read over SNMP; a neighbour that drops raises a major alarm. It also lists the SNMP
traps received. Traps make FiberOps read a device at once, so ONU losses on an OLT show in seconds.
To use them:
1. Run the trap receiver: the `nms-traps` service in Docker (it receives on the server's UDP 162),
   or `NMS_ENABLED=true npm run nms-traps` (UDP 1162). Allow UDP 162 only from the management network.
2. Point each device at the server with its SNMP v2c community as set in FiberOps (the commands are
   on the **Set up traps** tab). Traps from other addresses or with another community are ignored.
To monitor a **Linux or Windows server**, add it as a device of type **Server** with SNMP: CPU,
memory and each disk are shown, and the disk alarm follows the fullest disk.

**IP addresses** (button in Network monitoring) keeps your address plan:
1. **Prefixes**: add the networks you use (management, PPPoE pool, public block from your
   upstream, CGNAT…) with what they are for, the PoP and VLAN. Networks the routers report that are
   not recorded yet are listed under the table with an **Add** button.
2. **Addresses**: search any address, network, customer or MAC to see who uses it: subscriptions'
   static IPs and PPPoE session addresses are known already; routers' interface addresses and ARP
   tables are read every hour (**Read routers now** to refresh). Record the others by hand
   (a gateway, CCTV at the PoP, an address to keep free).
3. **Router pools** and **DHCP leases** (MikroTik): give the router the read-only REST API login
   from **Config backups → Login → Add** (the same login backups use: a user in a group with
   read, api and rest-api rights). Every 15 minutes FiberOps reads its DHCP leases (address, MAC,
   the name the device gave, dynamic or reserved) and its address pools with how much of each is
   handed out (DHCP and PPPoE). Leases show under **Addresses** (search a device name such as
   `laptop-ada`); pools under **Router pools**, with the recorded prefix holding each.
4. **VLANs**: record them; VLAN numbers in device interface names (vlan300, ether1.300) are suggested.
5. **Problems** lists conflicts: an address used by two customers or two devices, a fixed address
   inside a pool (yours or the router's), DHCP handing out a customer's fixed address, two MACs on
   one address (ARP and DHCP), a reserved address in use, a pool nearly full (yours or the router's).
Nothing here changes a router: it is your records plus what the routers already report (SNMP, and
for MikroTik the REST API, read only).

The serious ones also become **alarms** on the router involved, so they reach Telegram through your
alert rules: **IP address conflict** (major: two customers or two devices on one address, two MACs
answering for one address, DHCP handing out a customer's fixed address) and **address pool full**
(a MikroTik pool: warning at 90 %, major when full). One alarm per router lists everything wrong; it
opens only after the problem has lasted 30 minutes (addresses that simply moved do not alarm) and
clears by itself. Problems not tied to any router (two subscriptions recorded with the same static
IP) stay on the Problems tab only.

OLTs that list each customer's ONU as an interface (VSOL `GPON01ONU1`, `GPON01ONU2`…) have those
entries shown as **ONT on a PON port**, not ports: a customer switching off is not a port-down
alarm. The PON port itself (`GPON0/1`) still alarms. On MikroTik routers, PPPoE / L2TP / SSTP /
OVPN customer sessions (`<pppoe-name>`) are not stored as ports either.

### Check it worked
- Within a minute each device shows **Up** with its uptime, ports and, for MikroTik, temperature and SFP light levels.
- **Degraded ("answers ping but not SNMP")** means a wrong community, SNMP disabled, or the server missing from the device's SNMP access list.
- **"Not polled: outside the allowed management networks"** means you need to add its network under Allowed networks.
- Each background worker (poller, alert sender, billing, SLA, webhooks) runs one copy only: a second copy stops with "Another copy is already running". Two alert senders would send every alert twice.
- Only add your own organization's devices: another network's OLT shows its customers' alarms to your NOC.

### When the monitoring computer leaves the network
The poller pings the monitored devices every 10 seconds. If **none** answers on two checks in a
row, the computer running it is taken to be off the management network (a laptop taken home, a
dropped link): every reading pauses, no device is marked down and no alarm is raised, and Network
monitoring shows a yellow banner saying since when. The moment any device answers, readings
resume by themselves. Leave ping on (**Ping** on the device) for at least the core router so this
check works. A real outage that takes down every device at once also shows as that banner, not as
one alarm per device: if the banner appears while the computer is on the network, check the core
router and the link to it.

### Keeping the poller on (Windows PC)
On a Windows PC, run once in PowerShell from the FiberOps folder:
`powershell -ExecutionPolicy Bypass -File scripts\windows\install-nms-poller-task.ps1`.
It adds the task **FiberOps NMS poller**: the poller starts when you sign in to Windows (also on
battery), is started again 30 seconds after it stops, and pauses itself off the network as above.
Its log is `%LOCALAPPDATA%\FiberOps\nms-poller.log`. Docker Desktop must be running (the
database). To remove it: `Unregister-ScheduledTask -TaskName "FiberOps NMS poller" -Confirm:$false`.
On a server, the `nms-poller` Docker service does the same job.

---

## 6. Customer ports, usage reports and fibre links

**Who:** administrators and NOC engineers.

### Before you start
- The device is monitored (section 5). For fibre links, the device's site is its PoP, and the strands at that PoP are recorded in the network records.

### Steps
1. **Link a port to a customer**: on the device page, use the **Customer** column of the interface list (search, or add a new customer). This also turns on the port's history.
2. **Usage report**: Network monitoring → **Customers** shows each linked customer's traffic for 24 hours, 7 or 30 days. Open one for the graph, CSV download and the monthly statement.
3. **Share link for the customer**: on the customer's usage page, create a link valid for 1 to 90 days. It is shown once; copy it and send it. You can withdraw it at any time.
4. **Link a port to its fibre**: see section 6d (OLT PON ports to the ODF).

### Check it worked
- The port list shows the customer's name and a **fibre** tag on linked ports.
- Expanding a port-down alarm shows **Affects N customers** with the strands and boxes on the path. If the records stop part-way, it says where.

---

## 6a. Network records: PoPs, boxes, cables and customers on the map

**Who:** network planners and administrators (field staff can view).

### Steps
1. **Add to map** (top left): PoP, FDT, FAT, closure, cable, customer. Boxes are coloured by kind
   (PoP blue, FDT violet, FAT green, closure orange, ODF teal); the ring shows the status
   (white when commissioned).
2. **Draw cables onto the boxes**: start and finish each cable by clicking on a box (it snaps).
   The app then records where every core ends, which splicing and tracing rely on. Choose the
   strand count (4 to 144) when adding.
3. **PoP equipment** (POP management → the PoP → Equipment): create the rack, ODF, OLT and routers,
   or **Link existing asset** from the list. Feeder cables leaving the PoP should end at its ODF.
4. **Customers**: **Add customer** → click their location → **Existing customer** lists everyone
   who has no location yet (your billing customers); pick them and **Place here**. Use **New
   customer** only for someone not in the list: it warns if the account number already exists.
   Placing a new record for an existing customer creates a duplicate.
5. Click a customer on the map to see who serves them and the path to the PoP, **Edit details**
   or **Move on map**. Click a box or cable to edit it, or right-click → **Move on map** / **Re-route cable**.
6. **Layers & filters** (right): each layer lists its assets with coordinates; click one to fly
   to it, hover for details, copy coordinates, get Google Maps directions or download a CSV.

### Check it worked
- A cable drawn between two boxes shows both boxes in **Connections & splicing → By joint**.

---

## 6b. Splicing and core management

**Who:** network planners propose; administrators commission.

### Steps
1. **Connections & splicing → By joint**: every closure, FDT, FAT and PoP where cables end,
   ordered outward from the PoP. Pick one to see its cables, where each one goes and which side
   faces the PoP.
2. **Splice a range**: from cable / first core → to cable / first core / how many. The colour-coded
   preview shows any core already used; nothing is saved if one is taken. Shortcuts: **Straight
   through** and **All remaining cores**.
3. **Route a core**: start box + cable + core (for example ODF core 4) and any destination box.
   The app finds the path, keeps the same core number through each joint where it is free (or
   moves to the lowest free one, shown at that joint), and proposes every splice at once. A route
   may end on a splitter's input at the destination.
4. **Commission** proposals per joint once the field work is confirmed (administrators). Until
   then, traces and alarm impact ignore them.
5. **Core map**: pick a cable to see where every core goes in each direction and how many are free.

A cable that passes through a dome with branches is recorded as spans (A–C, C–E…): cores that
run straight through are straight-through splices at that joint.

---

## 6c. Splitters and customer ports

**Who:** network planners propose; administrators commission and link customers.

### Steps
1. **Box records** → choose the FDT or FAT → **Optical splitters**.
2. Choose the **type** (PLC or FBT), **ratio** (1:2 to 1:64), **connector** and the **input**: the
   core that arrives at the box.
3. Outputs: leave **Outputs sent on to outgoing cores** empty in a FAT, so every output is a
   customer **port**. In an FDT (or a FAT feeding the next FAT), pick the outgoing cores; those
   outputs feed them and the rest stay ports.
4. **Commission** the splitter, then pick a customer for each port.

### Check it worked
- On the map, the customer shows **Served by <box> · <splitter> · port n** and a path to the PoP.

---

## 6d. OLT PON ports to the ODF

**Who:** NOC engineers and administrators.

### Before you start
- The OLT is monitored and its site is the PoP (section 5); feeder cables end at the PoP's ODF (6a).

### Steps
1. **Network monitoring** → the OLT → click the PON port (for example `GPON0/1`).
2. Under **Fibre and customers**, **Link** the ODF core it is patched to.
3. If the port feeds several ODF ports through a splitter in the rack, use **+ Another core this
   port lights** for each (note, for example, "PoP splitter 1:8 output 2"). A core belongs to one port.

### Check it worked
- Expanding a port-down or PON alarm shows **Affects N customers**, the boxes on the path and the
  customer list. If the records stop part-way, it says where.

---

## 6e. Network assistant

**Who:** anyone who edits the network can see it; most suggestions need an administrator to apply.

The assistant (top of **Connections & splicing**) reads your records and suggests what is missing.
It runs on your server; no data leaves it.

### Steps
1. Read the **health score** and its meters: boxes fed from the PoP, customers traced end to end,
   customers on the map, ODF cores linked to the OLT.
2. **What I've learned about your network** shows the conventions it follows: your usual splitter,
   which splitter port you feed the next box from, how far customers usually are from their box.
3. Each suggestion says **why** and what it will create: commission pending work, connect a box
   with no cable, feed an unfed box (from the box upstream or a core routed from the ODF), add a
   splitter, merge duplicate customers, link customers to the nearest fed box, link ODF cores to the
   OLT, match ONTs, fix codes that name the wrong type.
4. **Apply**, **Apply all** for a group, or **Dismiss** with a reason. It remembers: dismissed
   suggestions stay hidden (**Show them again** brings them back) and kinds you keep dismissing sink.
5. Applying often unlocks the next step (a fed box then needs a splitter, then its customers).
   Check guesses such as which OLT port lights an ODF core against the real patching.

---

## 6f. Inventory: stores, items and deliveries

**Who:** inventory managers (administrators, planners, NOC, field supervisors).

### Steps
1. **Add stock location**: the main store (warehouse), field stores and PoPs. Edit or archive a
   location from its card (only when it holds no stock).
2. **Add catalog item**: SKU, name, category, **unit of measure** (m, pcs, roll: not a quantity),
   and optionally its opening stock and where it is. Tick **Serialized** only for equipment with a
   serial number (ONTs, routers); cable and boxes are bulk.
3. **Receive a delivery → Restock**: every item you stock is listed with what is there now; type
   only what arrived, and add new items in the same window.
4. **Record stock action**: transfer from the store to a PoP, issue to a project or job, return
   or adjust. If something is refused, the message says how much is available where.

---

## 7. Alerts outside the app (Telegram, e-mail, WhatsApp)

**Who:** the server person for the bot and SMTP; administrators for rules; each staff member for their own Telegram.

### Before you start
- `NMS_ENABLED=true` and `APP_URL` set (sections 1 and 3).

### Steps: Telegram bot (once)
1. In Telegram, open **@BotFather**, send `/newbot`, and follow the prompts.
2. Put the token in `.env` as `TELEGRAM_BOT_TOKEN` and the bot's user name as `TELEGRAM_BOT_USERNAME`. Never put it in `.env.example`.
3. Redeploy.

### Steps: each person connects their Telegram
1. Open **Network monitoring** → **Alerts** → **My alerts**.
2. Tick **Telegram**, then **Connect Telegram**.
3. Telegram opens the bot; press **Start**.
4. Back in the app, press **Send test**.

### Steps: a Telegram group (for example the NOC group)
1. Add the bot to the group.
2. In **Alerts** → **Who is told** → **Telegram groups**, make a link code.
3. In the group, send `/link <code>`.

### Steps: e-mail (free)
- In `.env`, set `SMTP_HOST`, `SMTP_PORT` (587 or 465), `SMTP_USER`, `SMTP_PASSWORD` and `SMTP_FROM`, then redeploy. The same settings send staff alerts and customer messages.
- **Free with Gmail** (about 500 messages a day): turn on 2-Step Verification on the Google account, create an **App password** (Google Account → Security → App passwords), then use `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER=` the Gmail address, `SMTP_PASSWORD=` the 16-letter app password, `SMTP_FROM="ThinkNet <the Gmail address>"`.
- **Free with Brevo** (300 a day): create an account, verify your sender address, and use the SMTP host, login and key Brevo shows under SMTP & API.

### Steps: WhatsApp for alarms
- Needs a WhatsApp provider (section 4, step 5) and an approved alert template in `NMS_WHATSAPP_TEMPLATE_NAME` (Meta) or `NMS_WHATSAPP_CONTENT_SID` (Twilio).

### Steps: routing rules (required)
1. In **Alerts** → **Who is told**, press **Add rule**.
2. Choose which alarms go to which people, groups and channels.

**Without a rule, nobody is alerted outside the app.**

### Check it worked
- **Send test** arrives in Telegram.
- Unplug a test port or use a lab device: the alert arrives by the channels in your rule.
- The server person can see what was planned and sent with `docker compose logs --tail 50 nms-notifier`.

### Steps: incidents opened by alarms (optional)
1. **Network monitoring** → **Alerts** → **Incidents** (administrators).
2. Tick **Open incidents automatically from alarms**, choose the delay (default 5 minutes: a
   short blip opens nothing) and which alarms: a device down, a PON fibre or power alarm, or a
   port down that feeds recorded fibre or customers.
3. What happens: the incident goes to the NOC with the affected customers attached (from the fibre
   records, or the ONTs that dropped), and the alarms of the same device join it. Alarms during
   maintenance, or behind a device already down, open nothing. **Customer messages start off**
   for these incidents: turn them on in the incident if customers should be told.
4. When the alarms clear, the incident says so. Confirm with the customers, then resolve it; it
   never closes by itself.

### Check it worked
- **Incidents** tab lists the last incidents opened this way; in **Incidents & maintenance** they
  carry an **Auto** tag.

---

## 8. Team chat

**Who:** the server person; administrators moderate.

### Steps
1. Set `CHAT_ENABLED=true` and redeploy.
2. Open **Team chat**. The default channels are created the first time someone opens it.
3. For mentions to reach people who are away, set up the Telegram bot and/or SMTP (section 7). Mentions and direct messages not seen within 2 minutes are sent by Telegram, otherwise by e-mail.
4. **Photos and files** (evidence of a fibre cut, an ONT label, an OTDR report): press the
   **paperclip**, paste a screenshot, or drop files on the message box. Up to 6 per message, 8 MB
   each; large phone photos are shrunk before upload. Photos show in the conversation (click for
   full size); other files download. Accepted: JPEG, PNG, WebP, GIF, PDF, Word, Excel, PowerPoint,
   ZIP/KMZ, TXT, CSV, KML. Only people who can see the conversation can open them; deleting the
   message deletes its files. Files are kept in the database, so they are in the nightly backup.
5. **Reactions**: hover a message and press the smiley to react (👍 ✅ 👀 …); click a reaction to
   add or take back yours. Hover a reaction to see who reacted.

### Check it worked
- Mention a colleague who is signed out: they receive a Telegram message or e-mail within about 2 minutes, linking to the conversation.

---

## 9. Staff KPIs

**Who:** the server person; administrators set targets.

### Before you start
- Incident SLA targets with working hours (section 4), so "Fixed within SLA" can be measured.

### Steps
1. Set `KPI_ENABLED=true` and redeploy.
2. Open **Performance** → **Targets** and set the targets and weights per role.
3. In **Performance** → **Team**, set each person's supervisor.

### Check it worked
- **Performance** shows each person's scores for the current month.

---

## 10. Webhooks to other systems

**Who:** administrators (with the server person).

### Before you start
- `P5_WEBHOOKS_ENABLED=true` and `WEBHOOK_SECRET_KEY` (generate with `openssl rand -base64 32`) in `.env`. Keep this key with your backups.
- An HTTPS address on the receiving system.

### Steps
1. Open **Webhooks** → **Add a webhook**.
2. Enter the **Endpoint URL (https)**, an optional description, and choose the **Events**.
3. Copy the signing secret shown once, store it in the receiving system, and press **I have stored it**.
4. The receiving system checks each delivery with the headers `X-FiberOps-Signature`, `X-FiberOps-Event`, `X-FiberOps-Event-Id` and `X-FiberOps-Delivery`.

### Check it worked
- **Deliveries** shows each attempt with its status and the receiving system's response.

---

## 11. Backups

**Who:** whoever runs the server.

The `backup` service takes a copy of the whole database every night. It keeps the newest copy
of each of the last **7 days, 4 weeks and 6 months** (13 files, about 1–2 MB each today), copies
each one to a **second place** and checks the copy, and every **Sunday** restores that night's
copy into a scratch database to prove it works. Every backup and test is shown in the platform
console, and the platform operator gets an alert when one fails.

### Steps
1. Start it (once; it then starts with Docker): `docker compose up -d --no-deps backup`.
   Backups go to `BACKUP_DIR` (default `./backups`) at `BACKUP_AT` (default 01:30).
2. **Second place.** A backup on the same computer dies with it. In `.env` set:
   - `BACKUP_COPY_DIR`: another disk, a NAS, or a folder your cloud storage syncs
     (OneDrive, Google Drive), e.g. `D:/FiberOps-backups`;
   - `BACKUP_COPY_PASSPHRASE`: a long passphrase. The copies there are encrypted with it.
     **Write it down and keep it apart from the backups**: without it the copies cannot be read.
   Then run step 1 again so the service picks them up.
3. Keep a copy of `.env` somewhere safe and separate. Without `SESSION_SECRET` and
   `WEBHOOK_SECRET_KEY`, a restored database cannot read its stored keys.
4. Alerts: the platform operator links Telegram (or uses e-mail) under **Alert settings**.
   The notifier sends a message when a backup or restore test fails, when a copy to the second
   place fails, and when there has been no good backup for over a day (repeated daily).

### Check it worked
- **Platform console → Database backups**: last good backup within a day, second location
  **Copied**, restore test **Passed** within the week, and no red lines.
- Back up now: `docker compose exec backup sh /opt/fiberops/db-backup.sh once`.
- Restore test now: `docker compose exec backup sh /opt/fiberops/db-backup.sh verify`
  (restores into a scratch database, compares the main tables, drops it; never touches the
  live database).
- Reading an encrypted copy (e.g. on a new server):
  `gpg -d fiberops-<time>.dump.gpg > fiberops-<time>.dump`, then restore as in `docs/operations.md`.

### If something goes wrong
- **No good backup for a day**: `docker compose ps backup` (is it running?) and
  `docker compose logs backup`. On a PC, Docker Desktop must be running at night.
- **Copy failed**: is the disk plugged in, or the cloud folder still there?
- **Restore test failed**: the reason is shown in the console. Take a new backup and test it;
  if it fails again, ask for help before anything else changes.

---

## 11a. Security and privacy

**Who:** the owner (ThinkNet) and whoever runs the server.

### What FiberOps does
- Sign-in: passwords stored as bcrypt hashes, a lock after 5 wrong tries, sessions that end after 8
  hours or when the password changes, two-step sign-in (required for device changes; can be required
  for admins and NOC under Staff management).
- Each organization sees only its own data; each role only what it needs; sensitive actions are in
  the audit log; saved device logins and payment keys are stored encrypted.
- Browser protection on every page: no other site can show FiberOps in a frame, scripts and styles
  only from FiberOps, map tiles only over HTTPS, and forced HTTPS (HSTS) on the server.
- Customers see a **Privacy notice** on every customer page (`/privacy/<organization>`), filled in
  from your company details (Billing cycle → Invoices and receipts). It is a template: have your
  data protection officer or adviser review it.
- The production image holds no source code: the web app and the workers are compiled and minified;
  only packages, database migrations and the compiled files are in it.
- GitHub proposes package and Docker updates weekly (Dependabot); review, test and merge them.

### What only you can do
1. **Set `WEBHOOK_SECRET_KEY`** in `.env` before going live (32 random bytes, base64:
   `openssl rand -base64 32`), so stored secrets do not depend on `SESSION_SECRET`. Set it once and
   keep it: changing it makes stored device logins and payment keys unreadable (enter them again).
2. **Encrypt the disks** of every computer that holds the database or backups (BitLocker on Windows,
   full-disk encryption on Ubuntu), keep backups off-site and encrypted, and delete old dumps.
3. **Require two-step sign-in** for administrators and NOC (Staff management).
4. **GitHub**: two-step sign-in on every account with access, only the people who need it as
   collaborators, branch protection on `main`, and Dependabot alerts on (Settings → Code security).
5. **Licence**: the code is proprietary (`LICENSE`). Give it to an ISP only under a signed agreement,
   and prefer hosting it yourself (they use it in the browser) to installing it on their servers.
6. **Before billing goes live**: a penetration test by an independent tester.
7. **Data protection (NDPA 2023)**: the ISP is the data controller. It should register with the
   NDPC if required, name a data protection contact, keep a record of processing, answer customers'
   requests within a month, and report breaches to the NDPC within 72 hours.

---

## 12. Billing: plans

**Who:** administrators.

### Before you start
- `BILLING_ENABLED=true` (section 3).

### Steps
1. Open **Subscribers** → **Plans** → **Add plan**.
2. Enter the name, download and upload speed (MikroTik units: 1 Mb/s = 1000 kb/s) and monthly price including VAT.

Current plans (symmetric, VAT included):

| Plan | Speed | Price per month |
|---|---|---|
| Net Starter | 15 Mb/s | ₦13,750 |
| Net Plus | 25 Mb/s | ₦22,800 |
| Net Power | 35 Mb/s | ₦27,900 |
| Net Power Plus | 50 Mb/s | ₦33,900 |
| Net Elite | 100 Mb/s | ₦56,400 |
| Net Max | 155 Mb/s | ₦75,000 |
| Net Pro | 200 Mb/s | ₦86,000 |
| Net Turbo | 300 Mb/s | ₦98,400 |

3. If you import from MikroTik, name plans like your PPP profiles (for example `Net-Starter`) so they match automatically.

### Check it worked
- The plans appear in the list. Changing a plan's speed later changes it in place for subscribers who are online.

---

## 13. Billing: the RADIUS server (live network)

**Who:** whoever runs the server.

### Before you start
- The server must be reachable from your routers on UDP 1812 and 1813. This depends on where the server is hosted: on your own network at a PoP, or a cloud server with a VPN or public address to the routers.

### Steps
1. In `.env`, set `RADIUS_DB_PASSWORD` to 16 or more random characters, and `RADIUS_BIND` to the address RADIUS should listen on.
2. Start it: `docker compose --profile billing up -d --build`. This creates the restricted database role, then starts `radius` and `billing-worker`.
3. In the firewall, allow UDP 1812 and 1813 only from your routers' addresses.

### Check it worked
- `docker compose ps` shows `radius` and `billing-worker` running.
- `docker compose logs --tail 50 radius` ends with "Ready to process requests".

---

## 14. Billing: adding a MikroTik router to RADIUS safely (live network)

**Who:** an administrator and the network engineer for that router.

This does **not** affect customers already connected with local PPP secrets. The router checks its own `/ppp secret` list first and asks RADIUS only about user names it does not have.

### Before you start
- The RADIUS server is running (section 13).
- A quiet hour, and a spare ONT or router for a test account.

### Steps
1. **Back up the router**:
   ```
   /export file=before-radius
   /system backup save name=before-radius
   /ppp active print count-only
   ```
   Write down the number of active sessions.
2. In the app: **Subscribers** → **RADIUS routers** → **Add router**. Enter the address the router sends from. A secret is generated and shown once with the commands. Then ask the server person to restart RADIUS: `docker compose restart radius`.
3. On the router, paste the commands from the app. They look like this:
   ```
   /radius add service=ppp address=<RADIUS server IP> secret=<secret> src-address=<router IP> timeout=3s
   /radius incoming set accept=yes port=3799
   /ppp aaa set use-radius=yes accounting=yes interim-update=5m
   ```
   None of these disconnects anyone.
4. **Check, do not change**, the PPPoE server: `/interface pppoe-server server print`. The `authentication` list must include `mschap2` (the default does). **Never change PPPoE server settings on a live router.** It can drop every session.
5. **Test account**: **Subscribers** → **Add subscriber** with a user name that is *not* in `/ppp secret`. Put it on the spare ONT and connect.

### Check it worked
- The test subscriber shows **online** in the app within seconds.
- **Suspend**, **Activate** and **Disconnect now** on the subscriber page act within seconds, and the page shows what the router answered.
- `/ppp active print count-only` is the same as in step 1 (plus the test account).

### Undo
- `/ppp aaa set use-radius=no`: RADIUS accounts stop; local customers are unaffected. Or `/import before-radius.rsc`.

### If the router shows "connection refused" or timeouts
- The router's address in the app must be the address its packets come *from* (`src-address`).
- RADIUS must have been restarted after adding the router.
- UDP 1812/1813 must be open from the router to the server.

---

## 15. Billing: walled garden and static-IP customers

**Who:** an administrator and the network engineer.

Suspended customers are not cut off completely. They can reach DNS and the payment page, and plain web pages are redirected to a **"service paused"** page with a **Sign in to pay** button.

### Steps
1. **Subscribers** → **RADIUS routers** → **Setup** for the router.
2. **Step 2, walled garden**: copy the script and review it against the router's existing firewall before pasting. Its rules only match addresses in the `fo-suspended` list, which holds only suspended RADIUS subscribers.
3. **Step 3, API login** (needed for static-IP customers and for customers' live speed): paste the commands shown, which create a `fiberops-api` user group, a user allowed only from the app server, and turn on the `www-ssl` service (the router needs a certificate). Then enter the API address, user and password in the app and press **Test**.

### Check it worked
- **Test** shows the router's identity and RouterOS version.
- Suspend the test subscriber: on its device, an `http://` page redirects to "service paused". `https://` pages simply fail; that is expected.
- A suspended static-IP subscriber's address appears in `/ip firewall address-list print where list=fo-suspended`.

---

## 16. Billing: cycle settings, dry run and going live (live network)

**Who:** administrators.

The billing cycle renews services from the customer's wallet, puts unpaid services in grace, suspends after grace, and reconnects on payment.

### Steps
1. Open **Subscribers** → **Billing cycle**.
2. Check the settings:
   - **Grace days**: 2.
   - **Suspension hours**: 09:00 to 19:00, Lagos time. Nobody is suspended outside them.
   - **Suspension days**: untick Sunday if you do not want suspensions on Sundays.
   - **Circuit breaker**: if one run would suspend more than 5 % *and* more than 10 services, it suspends nobody and flags the run.
   - **Reminders**: 5 days and 1 day before.
3. Keep the mode on **Dry run** for at least one full month. Runs then record what *would* happen and change nothing.
4. Press **Run now** and read the report: renewals, grace, suspensions and reactivations.
5. For staff and VIP accounts, tick **Never suspend** on the subscriber.
6. When the reports match your records, switch the mode to **Live** and type `LIVE` to confirm.

### Steps: daily summary on Telegram (optional)
1. Each administrator connects Telegram first (section 7). To send it to a group, link the group too.
2. In **Billing cycle** → **Daily summary**, tick **Send a daily summary**, choose the time (for example 08:00), and tick who receives it.
3. Press **Save**, then **Send yesterday's summary now** to see it.

The summary lists yesterday's payments, renewals, suspensions and reconnections, how many services are live, in grace or suspended, and anything that needs a person.

On the 1st of each month it also sends last month's revenue, unless you untick **On the 1st, also last month's revenue**. The full report, with CSV download, is under **Subscribers** → **Reports**.

### Check it worked
- In dry run, each report lists "would renew / would suspend" and no subscriber changes.
- In live, a test customer paid at the office (**Record payment** on the wallet) is renewed at once.

---

## 17. Billing: Paystack

**Who:** administrators.

### Before you start
- A Paystack business account. For each customer's own bank account number, ask Paystack to enable **Dedicated Virtual Accounts**.
- The app reachable from the internet over HTTPS, so Paystack can notify it.

### Steps
1. In Paystack → Settings → **API Keys & Webhooks**, copy the **test** secret key (`sk_test_…`).
2. In the app: **Subscribers** → **Billing cycle** → **Paystack**, paste the key. It is checked with Paystack before it is saved.
3. Choose the bank for customers' accounts (Wema or Titan; "test bank" with a test key).
4. Copy the **webhook URL** the app shows and paste it into Paystack's webhook field.
5. At go-live, repeat with the live key (`sk_live_…`).

### Check it worked
- On a test customer's wallet, **Create bank account** gives an account number, and **Payment link** opens Paystack checkout for the amount owed.
- Pay with a Paystack test card: the payment appears in the wallet within seconds, and a suspended test service reconnects.
- Missed notifications are caught by a check every 15 minutes.

---

## 18. Billing: Telegram messages to customers (free) (live network)

**Who:** administrators; customers connect themselves.

Sign-in codes, receipts, reminders, suspension, outage and support messages go to customers on **Telegram**, free and without templates. Customers who are not on Telegram get e-mail. (WhatsApp, below, is optional and paid.)

### Before you start
- The Telegram bot is set up (section 7, `TELEGRAM_BOT_TOKEN`), and `BILLING_ENABLED=true` (the bot then also serves customers).
- Each customer's **phone number** is on their account (Subscribers → the customer's wallet → **Edit contact**).

### Steps
1. Give customers the bot link: `https://t.me/<your bot>?start=c`. It is also on the customer page's sign-in screen ("Get your codes on Telegram") and under **Messages and sign-out**.
2. The customer opens it, presses **Start**, then **📱 Share my phone number**. Telegram confirms the number is theirs; every account with that number is connected.
3. From then on their sign-in codes and messages arrive in Telegram. They can send **/stop** to the bot, or press **Disconnect** on their page.

### Check it worked
- The customer's wallet shows **Telegram connected**.
- On the customer page, **Send me a code** delivers the code in Telegram within seconds.

---

## 18b. Billing: WhatsApp messages to customers (optional, paid)

**Who:** administrators.

### Before you start
- A WhatsApp Business number on **Meta's Cloud API** (phone number ID and a permanent token) or **Twilio** (account SID, auth token and WhatsApp number).
- Message templates approved by WhatsApp. Create these in Meta Business Manager (or Twilio Content). Suggested wording:

| Template | Sent when | Suggested wording |
|---|---|---|
| reminder | 5 days and 1 day before due, and in grace | Hello {{1}}, your {{2}} internet is paid up to {{3}}. Please pay {{4}} to stay connected. {{5}} |
| suspended | service paused | Hello {{1}}, your {{2}} internet is paused because {{3}} is due. Pay to reconnect automatically: {{4}} |
| receipt | renewed or back on | Hello {{1}}, we received {{2}} for {{3}}. You are paid up to {{4}}. Wallet balance: {{5}}. |
| code | customer signs in | Authentication template: "{{1}} is your verification code." with a copy-code button |
| ticket (optional) | support request updated | Hello {{1}}, your request {{2}} is now {{3}}. View it: {{4}} |
| outage (optional) | an outage affects them | Hello {{1}}, we know about {{2}} affecting internet service in your area. Our engineers are working on it, so you do not need to report it. Updates: {{3}} |
| restored (optional) | that outage is fixed | Hello {{1}}, the problem affecting your internet service has been fixed. If you are still offline, please restart your router. Need help? {{2}} |

"How to pay" ({{5}} or {{4}}) is filled in with the customer's own bank account number and their page link.

### Steps
1. **Subscribers** → **Billing cycle** → **WhatsApp**. Choose Meta or Twilio and enter the details.
2. Enter each template's name (Meta) or content SID (Twilio).
3. Enter your own number in the test field and press **Save and test**.
4. **Consent**: WhatsApp's rules need it. Tick **Agreed to WhatsApp messages** when signing a customer up, or under **Edit contact** on the wallet, and note how they agreed. Customers can change it on their own page.

### Check it worked
- The test receipt arrives on your phone.
- On a subscriber page, messages show as sent, or "not sent" with the reason (for example "no WhatsApp consent; no e-mail address"). Customers without consent get e-mail instead.

---

## 19. Billing: the customer page and support queue (live network)

**Who:** customer support and administrators.

Customers sign in at `APP_URL/my/<organization>` with their **account number** and a 6-digit code (Telegram, WhatsApp or e-mail). At the top they get a **connection check** ("Is my internet down?": power off at the fibre box, no signal, router not logged in, weak signal, or a known fault in their area) with what to do and a **Report this** button; Telegram users can send **status** to the bot for the same answer. They also see their wallet, a "Day X of 30" progress bar, live traffic, a speed test, usage history, payments with printable receipts, plan changes and support requests.

### Steps
1. In **Subscribers** → **Billing cycle** → **Support contact**, enter the support phone and e-mail customers should use, and press **Save contact**. They appear on the customer page and the "service paused" page.
2. Make sure each customer has a WhatsApp number with consent, or an e-mail address. Without either they cannot receive a sign-in code.
3. Share the page link with customers (in the welcome message, on invoices, and on the "service paused" page, which links to it already).
4. Handle requests in **Subscribers** → **Support**. "Needs reply" means the customer wrote last. Password-change requests are done by staff, because a new PPPoE password disconnects the customer until their router is updated.
5. To see exactly what a customer sees, open their wallet and press **View as customer**. It opens read-only for 1 hour and is recorded in Audit history.
6. The speed test measures between the customer and this server, so it is meaningful when the server sits on your network.

### Steps: outage messages to customers
1. In **Billing cycle** → **Outage notices**, tick **Tell affected customers automatically**. Keep the defaults: still open after 15 minutes, quiet hours 21:00 to 07:00, and tell them when it is fixed.
2. Attach the affected customers to outage incidents. Opening an incident from a port-down alarm's **Affects N customers** does this for you.
3. On any incident, Customer Support can press **Notify now**, or **Turn off for this incident** (for example, a test or a false alarm).

The incident shows who was told, by WhatsApp or e-mail, and who could not be reached.

### Check it worked
- Sign in as a test customer with a real code, or use **View as customer**.
- Open a support request as the test customer: it appears in the staff queue as "needs reply".
- Open `APP_URL/paused/<organization>`: it shows your support phone and e-mail.
- Open a test incident with a test customer attached and press **Notify now**: the message arrives, and the incident lists it as sent.

---

## 19a. Billing: invoices, receipts, statements, terms and discounts

### Steps
1. **Subscribers → Billing cycle → Invoices and receipts → Edit**: your company name, address, TIN,
   RC number, bank details for transfers and a footer. They print on every invoice, receipt and
   statement (old ones too).
2. **Billing cycle → settings**: the discount for paying **3 months** and **12 months** at a time
   (0 = no discount; 8.33 % on 12 months is "one month free"). Save.
3. On a subscriber: **Billing term** (monthly, 3 or 12 months, from the next renewal) and, for
   administrators, **Give a discount** (%, optional end date, reason).
4. On the wallet: **Charge…** for equipment sold (ONU, router, cable) or work done, with an
   optional serial and VAT rate (Accounts and administrators). Each charge is an invoice.
5. On the wallet, every payment has a **Receipt** and every renewal or charge an **Invoice** (PDF);
   **Statement PDF** gives the last 3 months.
6. Customers see the same on their page (Payments tab), choose how often they pay (Overview), follow
   their installation, and can ask to **change their phone number** or **move house** (Support).
   A phone change waits in the support queue: confirm it is the customer, then press **apply**.
7. **E-mailing invoices and receipts** (PDF attached). The server needs e-mail set up first: the
   `SMTP_*` settings in its `.env` (section 2 lists them; any provider: Google Workspace, Microsoft
   365, Zoho…). Then:
   - **One document**: on the wallet, **E-mail** next to a receipt or invoice; the customer's
     address is filled in (change it if they asked for another). Customer Support, Accounts and
     administrators; each send is in the audit log, and the wallet shows "e-mailed … to …".
   - **Automatically**: **Invoices and receipts → Edit**, tick **Receipts** and / or **Invoices**,
     Save (you are asked to confirm). From that moment every new one is e-mailed once, by the
     billing worker; **older documents are never sent**. Many ISPs start with receipts only:
     prepaid renewals make an invoice every cycle. Customers without an e-mail address are skipped
     (their wallet says so). Replies go to the e-mail in your company details.
   - A mail server error is tried 3 times, 10 minutes apart; then the wallet shows "not e-mailed"
     with the reason.

### Check it worked
- Record a test payment: its receipt PDF shows RCT-000001 and your company details.
- On a test customer with **your own** e-mail address, press **E-mail** on that receipt: it arrives
  with the PDF attached, and replying goes to your company e-mail.
- Set a test service to 3 months with enough in the wallet and run the cycle (dry run reports it;
  live renews 3 months at the discounted price, with an invoice).

---

## 19b. Accounts: the overview and the daily desk

**Who:** Accounts and administrators.

Staff with the **Accounts** role (for example the billing@ account) see only the finance side.
They land on the **Financial overview**, and their menu is:

| Menu | What it is |
|---|---|
| Financial overview | The month's money at a glance (below) |
| Daily takings & close | The day's payments, closing the day, Paystack, who owes, the ledger export, a customer's wallet |
| Revenue report | A month's billing against collections, by method, plan and router; CSV |
| Customer accounts | Customers' services, wallets, invoices and receipts; the billing cycle; plans and prices (no RADIUS routers or support tickets) |
| Management summary | The month across the company, as PDF and Excel |
| Financial audit trail | Every change that touches money (payments, refunds, adjustments, charges, discounts, day closes, prices, billing settings) and who made it; nothing else |
| Team chat, My performance | Under GENERAL |

They do not see the network map, monitoring, incidents or the network overview. Administrators
reach the same screens under **Accounts desk** and **Subscribers**.

The **Financial overview** (administrators: **Accounts desk → Overview**) shows one month (pick it at the top) against the month before:
- **Headline figures:** cash received, billed, collection rate (received ÷ billed), monthly
  recurring revenue (every live service's charge spread over the months it pays for), what
  customers owe now, and the prepaid credit held for customers (money owed to them in service).
- **Trend:** billed and received for the last 12 months, with a table under **Show as a table**.
- **The month in figures:** renewals, fees, total billed, the VAT inside it (to remit), cash
  received, refunds, staff adjustments, equipment bought into stock, and the net cash FiberOps can
  see. It is not a full profit and loss: salaries, rent, bandwidth and other costs are kept in
  your accounting package (use **Daily desk → Ledger for the accounting package** to export).
- **Cash in** by method, and Paystack payments by status.
- **Checks:** days with payments not closed (click one to open it on the daily desk), days whose
  payments changed after the close, Paystack payments not matched to a customer, the last billing
  run, and every refund and adjustment made by staff this month with who made it.
- **Customers:** live, in grace, suspended, new, terminated (churn), and the renewals due in the
  next 7 days.
- **Operations:** network devices down, customer ONUs offline, open incidents and the customers
  they affect, open field jobs, and stock value with items running low.

**Daily takings & close** (administrators: **Accounts desk → Daily desk**) is the screen from before: the day's takings, closing the day, Paystack,
who owes, the ledger export, and a customer's wallet.

### Check it worked
- The overview's cash received for this month equals the sum of the daily desk's days.
- A day with payments left unclosed shows under **Checks** the next day.

---

## 20a. Field jobs (technicians on their phones)

### Steps
1. **Inventory**: create a stock location of type **Field store** for each technician's van or bag,
   edit it and choose **van / bag of** the technician; move stock into it as usual (transfer).
2. **Field jobs → New job** (NOC, supervisors, support, administrators): a fault (choose the
   incident), an ONU replacement (choose the customer; their current ONU is filled in) or
   maintenance; choose the technician and the time. Survey and installation jobs appear by
   themselves when a surveyor or installer is set on a connection request.
3. The technician opens **Field jobs** on their phone: **Call**, **Directions**, **On my way**,
   **On site**, **Add photo**, then **Finish the job**: what was done, materials from their van,
   the new ONU's serial for a replacement, and the customer's signature.
4. After an ONU replacement, register the new ONU on the OLT; FiberOps links it to the customer by
   its serial.
5. **Working with no signal.** Technicians open **`/field`** on their phone (for example
   `https://<your FiberOps address>/field`) and use the browser's **Add to Home screen**: it opens
   straight to their jobs. While they have signal, their jobs and each job's page are saved on the
   phone. With no signal they can still open their jobs, call, get directions, press **On my way** /
   **On site**, take photos and **Finish the job**; these wait on the phone ("not sent yet") and are
   sent in order as soon as there is signal while FiberOps is open, with the time each was actually
   done. Sending the same thing twice on a weak signal is harmless (it is done once).
   - If the office changed the job meanwhile (reassigned, cancelled, materials no longer in the
     van), the change is **refused**: the job shows why, with **Try again** or **Discard**.
   - Customers' details are kept only on the technician's own phone, for their own jobs, for 14
     days at most, and are deleted when they sign out (they are warned if something is unsent) or
     when someone else signs in on that phone.
   - Opening `/field` with no signal at all works after it has been opened once with signal on the
     server version (not on a development copy); the full app still needs signal.

6. **Map**: in **Field jobs**, **To do → Map** shows the open jobs where they are, coloured by
   status (not assigned, assigned, on the way, on site), with each technician's initials on
   **Everyone's** jobs and a filter by technician. Click a pin for the job, then **Open job**. Jobs
   with no location (no customer position, asset or request location) are listed under the map.
   Technicians see their own jobs the same way. The map needs signal; the list works without it.
7. **Time sheets**: **Field jobs → Time sheets** shows each technician's hours from finished jobs:
   travel (from **On my way** to **On site**) and on site (from **On site** to finishing), per day
   with the first start and last finish, for this or last week or month, or any dates (up to 93
   days). Dispatchers see everyone or one person; technicians see their own. **Excel** downloads a
   summary, the days and every job. A job counts on the day it was finished. Jobs finished without
   pressing those buttons have no hours and are listed **to check**, so remind technicians to press them.
8. **Technicians are told about their jobs** on Telegram: a new job (with when, where and a link
   that opens it), a job taken off them, cancelled, or given a new time. Each technician connects
   Telegram once: **Network monitoring → Alerts → My alerts → Connect Telegram** (without it the
   message goes by e-mail). Messages go out a minute after the change, so a mistake put right at
   once is never sent; several changes become one message; their quiet hours hold messages until
   morning. Nobody is told about a change they made themselves.

### Check it worked
- A test job moves through on the way → on site → done; its photos and signature show on the job.
- Assign a test job to a technician who connected Telegram: within about a minute they get
  "New job #…" with a link that opens it.
- Inventory shows the materials leaving the van, linked to the job.
- On a phone: open `/field` with signal, open a job, then switch on flight mode. The job still
  opens; press **On site** and add a photo (both show "not sent yet"). Switch flight mode off: within
  half a minute they are sent and the job shows the time you pressed **On site**.

---

## 20b. Inventory purchasing, low-stock alerts, exports and the management summary

### Steps
1. **Inventory → Suppliers → Add supplier** for each company you buy from.
2. On each item (**Edit**): its cost, warranty in months and usual supplier; set a **reorder level**
   for what you must not run out of (0 = not watched).
3. When stock arrives (**Restock** or **Record stock → Receipt**), choose the supplier and type the
   invoice number and the cost of one; serial numbers get their warranty date.
4. **Low stock → Settings**: turn on the daily Telegram message and its time.
5. **Export to Excel** on Inventory; **Management summary** in the menu (administrators and
   Accounts) for a month's figures with **PDF** and **Excel**, and the month's **billing detail**.

### Check it worked
- A test item under its reorder level shows in Low stock, and the next morning's message lists it.
- The Excel files open in Excel or Google Sheets with a filter on each sheet.

---

## 20. Billing: importing existing customers and switching to RADIUS (live network)

**Who:** administrators, with the network engineer for each router.

Customers keep the user names and passwords already on their devices. Importing changes nothing on the routers. Each customer is moved to RADIUS separately, with a one-line undo.

### Before you start
- Sections 12 to 16 done; billing in **dry run**.

### Steps: import
1. On each router, run `/ppp secret export show-sensitive` and copy the output. Passwords are only included with `show-sensitive`. Handle the text as confidential.
2. In the app: **Subscribers** → **Import & switch-over**. Choose **MikroTik export** (or **CSV** with `username, password` and optional `account, name, phone, email, plan, static_ip, paid_until, balance, status`).
3. Paste, choose the router and the paid-up date to use where none is given, and press **Preview**. Nothing is saved yet.
4. Fix rows marked **needs fixing**: choose a plan for unknown profiles, and re-export rows with no password.
5. Press **Import N subscribers**. Importing the same text again skips customers already in.

### Steps: pilot switch-over (5 customers)
1. In the switch-over list, press **Pick 5 for a pilot** (or tick 5 staff or friendly customers), choose **now**, and press **Commands for 5**.
2. Copy the commands into the router. They disable the local secret (it is not deleted) and reconnect the session:
   ```
   /ppp secret disable [find name="<user>"]
   /ppp active remove [find name="<user>"]
   ```
3. Within a minute each shows **On RADIUS: yes**.
4. A red **REJECTED** means run that customer's undo line at once, then check the device's password or login method. Devices that only use CHAP must be changed to PAP or MS-CHAP, or stay on their local secret.

### Steps: everyone else
1. Move the rest in groups (for example 50 a day) choosing **at their next reconnect**, which causes no interruption.
2. Watch the list and the Support queue.
3. Compare one full month of dry-run reports with your current billing, and correct paid-up dates.
4. Then set up Paystack and WhatsApp (sections 17 and 18), and switch billing to **Live** (section 16).
5. After a quiet month, you may delete the disabled local secrets. Keep a backup export.

### Check it worked
- `/ppp active print count-only` stays the same after each group.
- Every moved customer shows **On RADIUS: yes** and appears online in **Subscribers**.

---

## 21. Connection requests: from sign-up to installed customer

**Who:** administrators open the sign-up page; Customer Support and field supervisors run requests; field engineers do surveys and installations.

New customers ask for a connection on a public page. The request then moves through survey and installation, and ends as a subscriber whose service starts when the first month is paid.

### Before you start
- Plans entered (section 12). For the coverage check, FATs on the map with their **port capacity**, marked installed or commissioned.
- Field engineers have accounts with the field engineer role (section 2).

### Steps: open the sign-up page
1. Open **Connection requests** → **Sign-up page**.
2. Tick **Take requests from the sign-up page**. Check the coverage distance (250 m) and the account-number prefix (for example `TN` gives `TN-00001`).
3. Press **Save**, then **Copy** the link and put it on your website, WhatsApp status and flyers.
4. Optional: set the **installation fee**, keep **Ask for the first month with the fee** ticked, and tick **Schedule installations only after payment** if engineers should only go out to customers who have paid.

### Steps: work a request
1. A new request arrives on Telegram (for administrators, support and supervisors who connected Telegram) and under **Connection requests** → **New**.
2. Call the customer. Under **Who does what**, choose who surveys and when, then **Save**. To skip the survey, choose the installer straight away.
3. The engineer records the **Survey result**: feasible or not, the drop length, and the FAT and port. The port is held for 30 days.
4. Under **Payment**, press **Ask for payment** (installation fee + first month). Send the customer the **Paystack payment link**, give them their **bank account for transfer**, or **record payment** when they pay at the office. When the money arrives, the request shows **Paid** and staff are told on Telegram.
5. Choose the installer and date. (With "only after payment" on, this waits for payment unless you give a reason.)
6. At the installation, the installer presses **Create account and PPPoE login** and types the user name and password (shown once) into the customer's router.
7. The installer enters the ONT serial and presses **Installed**. The port is recorded for the customer.
8. The service starts as soon as the first month is paid (payment link, bank account or office payment). If the customer already paid, support can tick **Paid already** at step 7.

### Check it worked
- Open the sign-up link on a phone, tap **use my location** near a FAT: it says the address is covered.
- Send a test request: it appears under **New** and on Telegram.
- After **Installed**, the customer appears under **Subscribers** as awaiting payment, and on the FAT's port.

---

## Go-live checklist

1. HTTPS address works; `APP_URL` and the feature switches set; backups copied off the server and verified.
   The deploy ran every database migration; the platform organization is marked; the demo seed was never run.
2. Staff accounts with the right roles; every staff member has changed their starting password, and any
   file of starting passwords is deleted.
3. Network records: cables drawn onto boxes, splices and splitters commissioned, customers placed and linked;
   the network assistant shows no suggestions you have not dealt with.
4. Monitoring: only your own devices; each OLT has its upstream router; PON ports linked to the ODF;
   ONTs matched to customers; history on uplinks; alert rules added; Telegram test received;
   one poller and one alert sender running.
5. Billing: plans entered; RADIUS reachable from every router; test account passes suspend, activate and disconnect; walled garden checked.
6. Paystack live key; webhook URL in Paystack; a real small payment credited.
7. WhatsApp templates approved; test receipt received; consent recorded.
8. Customers imported and moved; one month of dry run compared; switched to **Live**.
9. Sign-up page opened and its link shared; a test request taken through to installed.

## Where to get help

- Server logs: `docker compose logs --tail 100 <service>` for `app`, `nms-poller`, `nms-notifier`, `radius` or `billing-worker`.
- Full technical notes: `docs/operations.md`, `docs/p7-nms.md` (monitoring), `docs/p9-billing.md` (billing),
  `docs/p11-modules.md` (organizations and the platform console) and `docs/p12-noc.md` (NOC wall).
