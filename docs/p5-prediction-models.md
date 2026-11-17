# P5 — Predictive Health Analytics Models

**Status:** Draft (P5 design review)  
**Purpose:** Formalize the degradation‑curve and SLA‑forecast models that nightly BullMQ jobs will compute and store.

## 1. Degradation Curve Model

### 1.1 Formula

```
degradationPct = round( (baseDecayYears * 100) + (spliceCount * splicePenalty) + (envFactor * envPenalty), 1 )
```

| Component       | Description                                                                 | Default |
|-----------------|-----------------------------------------------------------------------------|---------|
| `baseDecayYears` | Years since installation, scaled to 0–1 range (capped at 20y → 1.0)         | —       |
| `spliceCount`    | Non‑retired `FiberConnection` splices attached to the closure               | —       |
| `splicePenalty`  | Fixed per‑splice contribution (empirically ~3.5% per 10 splices)            | 0.35    |
| `envFactor`      | 1.0 normal, 1.2 aerial, 1.5 underground, 2.0 coastal/high‑corrosion         | 1.0     |
| `envPenalty`     | Fixed per‑environment step (added on top of base)                           | 0       |

### 1.2 Nightly Job (`degradationJob`)

**Inputs (Redis‑BullMQ):**
- All `ClosureInspection` rows added/updated since last run (`after: lastRunAt`).
- All `FiberConnection` records with `status != RETIRED` and `assetId = closure.id`.
- Closure `properties.closure.installedAt` (or fallback to `Asset.createdAt`).

**Steps:**
1. For each closure, count distinct non‑retired splices via `FiberConnection`.
2. Compute `baseDecayYears = min(yearsSinceInstall / 20, 1)`.
3. Look up `envFactor` from a config table or `Asset.properties.envZone`.
4. Apply formula above → `degradationPct` (0–100).
5. Upsert onto `Closure.properties.closure.degradationPct`.
6. Emit `AuditEvent` `{action: "DEGRADATION_UPDATED", entityType: "Closure", ...}`.

### 1.3 Threshold Bands (displayed in UI)

| Band      | `degradationPct` Range | Action Trigger |
|-----------|------------------------|----------------|
| OK        | `< 70%`                | None           |
| WARNING   | `>= 70% and < 90%`     | Alert NOC, suggest inspection |
| CRITICAL  | `>= 90% and < 98%`     | Auto‑ticket, priority splice review |
| FAIL      | `>= 98%`               | Immediate roll‑review, potential service interruption |

### 1.4 Example

| Closure | Installed (years) | Splices | envZone | degradationPct | Band |
|---------|-------------------|---------|---------|-----------------|------|
| C-011   | 3                 | 12      | aerial  | 18.2            | OK   |
| C-027   | 14                | 34      | underground | 67.5        | OK   |
| C-033   | 8                 | 57      | coastal | 89.1            | CRITICAL |

## 2. SLA Breach Forecast Model

### 2.1 Core Formula (per customer)

```
predictedReceiveLvl = transmitterPower - spliceLossTotal - connectorLossTotal - splitterLossTotal
slaViolation = predictedReceiveLvl < receiverSensitivity
```

Where:

| Term              | Source                                                  |
|-------------------|---------------------------------------------------------|
| `transmitterPower`| OLT card spec (dBm), stored on `PON.portConfig.power_dbm` |
| `spliceLossTotal` | Sum of splice losses from all splices on the service path (dBm) |
| `connectorLossTotal`| Estimated 0.35 dB per connector, count from topology   |
| `splitterLossTotal`| `10 * log10(splitterRatio)` dB, from `FiberConnection` splitter field |
| `receiverSensitivity`| ONT spec (dBm), typically –30 dBm for GPON, –35 dBm for XGS‑PON |

### 2.2 Prediction Horizon

- **30 days:** high confidence, use latest measured optical length.
- **60 days:** medium confidence, apply average seasonal attenuation (e.g. +0.5 dB for humidity).
- **90 days:** lower confidence, apply worst‑case environmental drift (+1.2 dB).

### 2.3 Nightly Job (`slaForecastJob`)

**Inputs:**
- All active `Customer` records with serving `PON` port.
- Current `OpticalBudget` fixtures (or compute on‑the‑fly from `FiberConnection` aggregates).
- Org‑scoped `PON.portConfig` (transmitter power, receiver sensitivity).

**Steps:**
1. For each customer, trace the documented path to the serving PON port via `FiberConnection` graph.
2. Accumulate `spliceLossTotal`, `connectorCount`, and `splitterRatio` along the path.
3. Compute `predictedReceiveLvl` for 30/60/90 day horizons.
4. Flag `slaRiskScore`:
   - `LOW`:  predicted > sensitivity – 5 dB
   - `MEDIUM`: predicted within [sensitivity – 5, sensitivity] dB
   - `HIGH`:  predicted within [sensitivity – 10, sensitivity) dB
   - `CRITICAL`: predicted < sensitivity – 10 dB
5. Store on `Customer.properties.slaRiskScore`.
6. Emit `AuditEvent` `{action: "SLA_FORECAST_UPDATED", ...}`.

### 2.4 Alerting

- If any customer receives `CRITICAL` risk, create a nightly alert ticket in the NOC queue.
- Dashboard widget: "SLA Risk Heatmap" — geographic view with red/yellow/green pins.

### 2.5 Example

| Customer | Path length | Splices | Splitter | Predicted (dBm) | Sensitivity | Risk | Days |
|----------|-------------|---------|----------|-----------------|-------------|------|------|
| CUST‑A   | 22 km       | 4       | 1:8      | –28.2           | –30         | LOW  | 30   |
| CUST‑B   | 35 km       | 12      | 1:16     | –33.1           | –30         | HIGH | 60   |
| CUST‑C   | 48 km       | 20      | 1:32     | –38.7           | –30         | CRITICAL| 90 |

## 3. OTDR Fault‑Region Parser

### 3.1 Input Format

- **`.txt`** (IOLISTEST‑compatible): header lines (`# OTDR Trace`), then event lines:
  ```
  # Event Type  Distance(m)  Loss(dB)  Width(pns)  FiberType
  splice      12.3         0.45      150       SMF
  connector   45.7         0.35      10        SMF
  fault       78.2         1.20      500       SMF
  ```
- **`.bin`** (vendor binary): length‑prefixed records; schema‑validated on ingest, converted to equivalent `.txt` internal format.

### 3.2 Parsing Steps

1. **Upload** via `POST /api/p5/otdr/traces` → stores file in MinIO, enqueues `otdrParseJob`.
2. **Job** reads the file, validates schema (required columns, distance monotonicity).
3. **Map events** to `FiberEndpoint` / `FiberConnection` via known strand IDs and splice locations.
4. **Identify fault region**: any event with `Loss(dB) > 1.0` *and* `Width(pns) > 200` is flagged as a candidate fault.
5. **Geocode**: compute geodesic distance from the closure/OLT; produce a GeoJSON `Point` with `distance_km`, `loss_dB`, `event_type`.
6. **Persist** to a new table `OtdrFault` (org‑scoped): `{id, traceId, organizationId, distanceKm, lossDb, eventType, geometry, recordedAt, reviewedBy?, status: PENDING|REVIEWED|RESOLVED}`.
7. **Emit** `AuditEvent` `{action: "OTDR_FAULT_RECORDED", ...}`.

### 3.3 UI Integration

- **Panel:** `app/fault-localization-panel.tsx` — drag‑and‑drop trace upload, list of parsed events, map overlay with fault‑region polygons.
- **Affected‑service list:** automatically traverse `FiberConnection` graph from each fault point; display customer references, estimated impact, and "Recommended Action" (e.g., "Resplice span 3–4, test loss < 0.3 dB").

### 3.4 Export

- **Splice‑diagram SVG/PNG** with loss annotations and fault markers (generated client‑side via `svg.js` or server‑side via `canvas`).
- **CSV** of events for NOC hand‑off.

## 4. Confirmed Decisions (P5 Draft)

- **Degradation model:** exponential‑decay + splice count + env factor; nightly recompute, stored on closure profile.
- **SLA forecast:** optical‑budget comparison forward-looking; per‑customer risk score (LOW/MEDIUM/HIGH/CRITICAL); horizon 30/60/90 days.
- **OTDR parser:** vendor‑format validated; fault‑region → graph traversal → affected services; stored in `OtdrFault` table.
- **Nightly jobs:** BullMQ + Redis; idempotent by `run_id`; emit one `AuditEvent` per job completion.
- **Dashboard:** `artifact-capabilities` declared (`localStorage` per‑viewer state, dark‑mode aware).
- **Org partitioning:** additive middleware; role‑based visibility; opt‑in cross‑org aggregates.

## 5. Migration / Backfill (P5 → P6)

1. **Schema additions** (nullable, defaults):
   - `closures.properties.closure.degradationPct Float` (default 0).
   - `customers.properties.slaRiskScore String` (default `"LOW"`).
   - `otdr_faults` table (orgId, traceId, distanceKm, lossDb, eventType, geometry, status).
   - Indexes: `closures.orgId + degradationPct DESC`, `customers.orgId + slaRiskScore`, `otdr_faults.orgId + status`.

2. **Idempotent backfill** (run on DB copy):
   - `npx tsx scripts/backfill-p5-degradation.ts` — compute degradation from existing splice counts and install dates.
   - `npx tsx scripts/backfill-p5-sla.ts` — evaluate SLA risk from existing optical‑budget records.
   - `npx tsx scripts/backfill-p5-otdr.ts` — import any pre‑existing `.txt`/`.bin` traces from a backup bucket.

3. **Verification queries:**
   - `SELECT count(*) FROM "Closure" WHERE degradationPct IS NULL;` (expect 0).
   - `SELECT count(*) FROM "Customer" WHERE slaRiskScore IS NULL;` (expect 0).
   - `SELECT count(*) FROM "OtdrFault" WHERE status = 'PENDING';` (expect 0 after review).

4. **Rollback:** drop added columns/indexes; restore DB backup; backfill scripts are additive only.

---
*Next: `p5-sales-reports.md` — ROI‑projected sales reports.*