# Performance baseline (P6)

Measured 2026-11-15 on synthetic data. This replaces the "Measured (typical)"
figures in `docs/p6-integration-hardening.md` §6.1 and
`artifacts/p6-performance.html`, which were not produced by a test run.

## Summary

**Update 2026-11-16:** the hot spots below are fixed; see
[After the fixes](#after-the-fixes-2026-11-16). The tables in this section are
the original baseline.

At the size P6 specified (10 organizations, 500 closures, 2,000 customers in
total), every target is met. The same data held by **one** organization shows
three tracing hot spots whose cost grows with *customers × network size*:

| Target (§6.1) | 10 orgs × 200 customers | 1 org × 2,000 customers |
|---|---|---|
| Degradation job < 30 s | **Met** — 6.1 s cold, 0.1–0.2 s steady | **Met** — 4.0 s cold, 0.03 s steady |
| SLA forecast job < 45 s | **Met** — 24.9 s cold, 7.7–8.6 s steady | **Missed** — 147 s cold, 112 s steady |
| OTDR analysis < 2 min (50 events) | **Met** — 1.1 s p50, 1.8 s p95 | **Missed** — 218 s p50, 230 s max |
| Network health API < 200 ms p95 | **Met** — 59 ms | **Met** — 83 ms |
| ROI report API < 500 ms p95 | **Met** — 153 ms | **Missed** — 666 ms |
| Redis hit rate > 85 % | Not applicable: no Redis (plain-script design) | — |

Not in the targets but found by the test:

- `GET /api/connections/trace` (service trace for one port): 0.6 s p50 at 200
  customers, **4.3 s** at 2,000.
- `GET /api/strands` returns the organization's whole fibre topology:
  1.3 MB / 0.6 s at 200 customers, **12.7 MB / 4.0 s** at 2,000.
- These requests are CPU-bound in the single Node.js process, so while one
  runs, every other user's request waits. Under a 10-client mixed load the
  server completed only 6.5 requests/s; during an OTDR analysis on the large
  organization it stops answering for minutes.

## After the fixes (2026-11-16)

Fixes 1–4 below were applied and the large organization (dataset B) was
measured again with the same scripts, machine and settings. Every target is now
met at both sizes.

| Measure, 1 org × 2,000 customers | Before | After | Fix |
|---|---|---|---|
| SLA forecast job | 147 s cold, 112 s steady | **19.6 s cold, 2.7–3.8 s steady** | 1 |
| Degradation job | 4.0 s cold, 0.03 s steady | 4.4 s cold, 0.04 s steady (unchanged, noise) | — |
| OTDR upload, 50 events | 218 s p50, 230 s max | **3.3 s p50, 3.5 s max** | 1, 2 |
| `GET /api/connections/trace` | 4.3 s p50, 5.9 s p95 | **0.9 s p50, 1.0 s p95** | 3 |
| Strand list as the box records screen loads it | 12.7 MB, 4.0 s | **8 KB, 63 ms p50** | 4 |
| Strand list as the splicing screen loads it (one closure) | 12.7 MB, 4.0 s | **14 KB, 61 ms p50** | 4 |
| ROI report API p95 | 666 ms | **365 ms** (target 500 ms) | indirect |
| Network health API p95 | 83 ms | 59 ms | — |

What changed:

1. **Service tracer** (`createServiceTracer`, `lib/fiber-graph.ts`): the fibre
   graph is built once and reused for every customer. A test compares it with
   the previous implementation on 300 random networks (3,000+ traces); on the
   large organization all 286 compared customers matched exactly.
2. **OTDR**: uses the tracer, and skips customer impact tracing when the trace
   has no fault placed on the network.
3. **Trace endpoint**: looks up the port first, then loads the network in one
   query (`lib/fiber-graph-load.ts`, 41 ms in the database for 24,000
   endpoints) instead of nested Prisma includes. New indexes on
   `FiberEndpoint(organizationId)`, `FiberConnection(organizationId, status)`
   and `FatPort(organizationId)` stop organization-scoped loads from reading
   every organization's rows (they matter once many organizations share the
   database; with one organization PostgreSQL rightly reads the whole table).
4. **Strand list**: `/api/strands` accepts `assetId`, `cableId` and
   `unlocated=1` filters and sends only the fields the screens use. The box
   records screen asks for the selected box; the splicing screen asks for the
   chosen splice box (or the cable it was opened from) plus ends not yet placed
   in a box. The connection review table takes its labels from
   `/api/connections/list` instead of from every strand.

Still open (fine today, grows with the network):

- `GET /api/connections/list` returns every connection: 1.1 MB, 0.6 s at 2,000
  customers. Page it when the review table is redesigned.
- `GET /api/assets` (map): 2.5 MB, 0.6 s. Load by visible map area later.
- `GET /api/strands` without filters is still 8.3 MB / 3.0 s; no screen calls
  it any more.
- The trace endpoint still loads the whole network for one customer (0.9 s).
  Acceptable; caching the graph per organization would remove it if needed.

## Why (baseline)

`traceCustomerToPop` (`lib/fiber-graph.ts`) builds the organization's whole
fibre graph and searches it, for **one** customer. Three callers run it per
customer or per request:

| Caller | What it does | Cost |
|---|---|---|
| SLA forecast job (`lib/p5/jobs.ts`) | traces every active customer | customers × network |
| OTDR analysis (`lib/otdr/analyze-trace.ts`) | traces every customer to find who a fault affects, inside the upload request | customers × network, blocks the web process |
| `GET /api/connections/trace` | loads all endpoints of the organization (24,000 rows with joins) for one trace | network, per request |

Ten times the customers in one organization made the SLA job ~14× slower and
OTDR analysis ~190× slower.

## Recommended fixes (in order)

1. **Trace once per organization, not once per customer.** Build the graph
   once and compute every customer's route from it (one search from each PoP
   gives every customer's shortest path). Expected: SLA job and OTDR analysis
   on the large organization from minutes to seconds. Behaviour must stay
   identical to the current trace; the existing trace tests cover this.
2. **OTDR: only trace customers on the faulted strand's side of the network**,
   and move the analysis out of the request if it still takes more than a few
   seconds.
3. **`/api/connections/trace`: load only the connected part of the network**
   (walk outward from the start endpoint) instead of every endpoint.
4. **`/api/strands`: filter by cable or page the results**; the UI does not
   need 12 MB at once.
5. Later: map assets by visible area (`/api/assets` is 2.5 MB at 2,000
   customers; fine today, grows linearly).

## Method

Reproduce with the scripts in `scripts/perf/` (they refuse to run unless the
database name ends in `_perf`):

```sh
createdb fiberops_perf                                    # on the dev Postgres
DATABASE_URL=.../fiberops_perf npx prisma migrate deploy
DATABASE_URL=.../fiberops_perf PERF_PASSWORD=... npm run perf:seed
DATABASE_URL=.../fiberops_perf npm run perf:jobs
# production build of the app on :3200, pointed at fiberops_perf, P5 flags on
DATABASE_URL=.../fiberops_perf PERF_BASE_URL=http://127.0.0.1:3200 PERF_PASSWORD=... npm run perf:api
```

**Data** (`scripts/perf/seed-synthetic.ts`, deterministic). Every organization
has a complete, traceable network: PoP → 12-fibre feeder → closure (4 splices)
→ 8-fibre distribution → FAT with a 1:8 / 1:16 / 1:32 splitter → 1-fibre drop →
customer; GPON class B+ optics; closures 0–21 years old across four
environment zones; a project with a BOQ; synthetic incidents.

| Dataset | Orgs | Closures | Customers | Assets | Fibre endpoints | Incidents |
|---|---|---|---|---|---|---|
| A (P6 spec) | 10 | 50 each | 200 each | 401 each | 2,400 each | 40 each |
| B (scaling) | 1 | 500 | 2,000 | 4,001 | 24,000 | 400 |

Results were realistic: degradation bands OK 337 / WARNING 102 / CRITICAL 34 /
FAIL 27; every customer traced to a PoP with a complete optical budget.

**Jobs** (`scripts/perf/run-jobs.ts`): the same functions the nightly worker
calls, over all organizations, three runs. Run 1 is cold (writes a result for
every closure/customer); later runs find nothing changed, the normal nightly case.

**API** (`scripts/perf/api-latency.ts`): the production Docker image
(`next start`), signed in as each organization's admin. Sequential: 5 warm-up
requests, then 60 samples per endpoint (20 for dataset B), rotating across
organizations. Load: one client per organization running the endpoint list in
a loop for 30 s (20 s for B). Every request returned 2xx.

**Machine**: laptop, Intel Core i5-10210U (4 cores / 8 threads), 16 GB RAM,
Windows 11; Docker Desktop VM with 8 CPUs / 8 GB; PostgreSQL 16 + PostGIS 3.5
in Docker; the app container reached the database through
`host.docker.internal`; the dev server was running but idle. Single runs on a
laptop: treat differences under ~30 % as noise. A production server will be
faster per request but has the same scaling.

## Results

### Jobs (total over all organizations, ms)

| Job | A run 1 (cold) | A run 2 | A run 3 | A slowest org (cold) | B run 1 (cold) | B run 2 |
|---|---|---|---|---|---|---|
| Degradation | 6,068 | 128 | 246 | 1,243 | 4,013 | 34 |
| SLA forecast (90 days) | 24,887 | 7,717 | 8,567 | 2,956 | 146,864 | 111,747 |

### API, one request at a time (ms)

| Endpoint | A p50 | A p95 | A size | B p50 | B p95 | B size |
|---|---|---|---|---|---|---|
| GET /api/health | 14 | 50 | <1 KB | 9 | 14 | <1 KB |
| GET /api/assets (map) | 98 | 207 | 254 KB | 627 | 724 | 2,531 KB |
| GET /api/customers | 75 | 208 | 84 KB | 207 | 468 | 422 KB |
| GET /api/strands | 638 | 991 | 1,270 KB | 4,036 | 4,703 | 12,711 KB |
| GET /api/incidents | 76 | 134 | 74 KB | 228 | 511 | 618 KB |
| GET /api/operations/overview | 59 | 83 | 2 KB | 194 | 215 | 2 KB |
| GET /api/connections/trace | 573 | 2,058 | 5 KB | 4,263 | 5,879 | 5 KB |
| GET /api/p5/health | 31 | 59 | 9 KB | 62 | 83 | 92 KB |
| GET /api/p5/sla | 26 | 33 | <1 KB | 26 | 34 | <1 KB |
| GET /api/p5/reports/roi (JSON) | 68 | 153 | 2 KB | 291 | 666 | 2 KB |
| GET /api/p5/reports/roi (CSV) | 61 | 94 | 1 KB | 343 | 550 | 1 KB |
| POST /api/p5/otdr/traces (50 events) | 1,138 | 1,841 | — | 217,516 | 229,661 (max) | — |

OTDR: 20 uploads for A, 2 for B (each took over 3 minutes).

### API under load, dataset A (10 clients, 30 s, ms)

196 requests, 6.5 requests/s, 0 errors. About 18 samples per endpoint, so p95
is close to the maximum.

| Endpoint | p50 | p95 |
|---|---|---|
| GET /api/health | 79 | 500 |
| GET /api/assets (map) | 768 | 1,196 |
| GET /api/customers | 669 | 2,032 |
| GET /api/strands | 5,605 | 6,288 |
| GET /api/incidents | 408 | 755 |
| GET /api/operations/overview | 415 | 1,897 |
| GET /api/connections/trace | 6,250 | 6,921 |
| GET /api/p5/health | 187 | 504 |
| GET /api/p5/sla | 232 | 893 |
| GET /api/p5/reports/roi (JSON) | 626 | 1,831 |
| GET /api/p5/reports/roi (CSV) | 623 | 1,951 |

Even `/api/health` reached 500 ms here, because it queued behind strand and
trace requests: the fixes above would lower every row of this table.

## NMS at 2× (2026-11-17)

`npm run perf:nms` (scripts/perf/nms-load.ts, database `fiberops_nms_perf`): the real
poller code for 10 minutes against a simulated network at twice today's size, with
production settings (60 s per device, 16 at once, a cycle every 5 s). The simulated
devices ran in a separate process on the same Windows laptop as the poller and
PostgreSQL 16 (Docker), so SNMP times include the simulator sharing the machine.

| Measure | Result |
|---|---|
| Network | 62 devices (10 MikroTik-style routers with SFP diagnostics, 40 switches, 12 OLTs), 1,600 ports, 248 keeping history (all SFP / uplink ports) |
| Polls | 620 in 10 min = 62 per minute, as expected; none failed |
| SNMP read per device | median 413 ms, 95th percentile 817 ms, max 918 ms |
| Time between polls of a device | 65 s every time (60 s interval + up to one 5 s cycle) |
| Poll cycle | median 8 ms (nothing due), 95th percentile 2.4 s, max 6.6 s: the busiest cycle uses about a tenth of each minute |
| Poller CPU | 8.8 % of one core |
| Samples written | 1,303 per minute → 3.75 million kept for 48 hours, about 0.9 GB with indexes |
| Hourly and daily summaries | 103 ms first run, 82 ms next run |
| Availability report, 30 days | 39 ms |
| 24-hour traffic graph query | 4 ms |

What it means:

- Polling has large headroom: at 16 at once and under a second per device, one
  poller copy could keep up with several hundred devices at a 60 s interval.
- Storage is the figure to plan for. At 2× size: about 0.9 GB for 48 hours of
  readings, plus summaries growing to roughly the same again (hourly rows for 90
  days ≈ 2.8 million, daily rows for 2 years ≈ 1 million). At today's size, half of
  that. To use less: keep history only on ports that matter, or lower
  `NMS_SAMPLE_RETENTION_HOURS` / `NMS_HOURLY_RETENTION_DAYS`.
- Polls run about 5 s after their interval (65 s instead of 60 s): harmless; a
  device is still reported down after two missed polls.
- Not measured yet: the 2,000 ONTs at 2× (they come with N4 and are read as OLT
  tables, not as devices), and SNMP against real hardware.
