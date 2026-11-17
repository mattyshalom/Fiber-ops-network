# P5 — ROI‑Projected Sales Reports

**Status:** Draft (P5 design review)  
**Purpose:** Standardize the capacity‑take‑up forecast, cost‑vs‑revenue waterfall, and export format that sales leadership uses to justify new fiber deployments.

## 1. Capacity‑Take‑Up Forecast

### 1.1 Assumptions (configurable per org)

| Field                | Description                                                                    | Default / Source |
|----------------------|--------------------------------------------------------------------------------|------------------|
| `demandGrowthPct`    | Year‑over‑year % increase in households requesting service                      | 8% (org‑config) |
| `takeUpPct`          | % of "homes passed" that convert to active service within horizon               | 35% (market avg) |
| `ARPU`               | Average Revenue Per User per month (₦/month)                                   | 8,500 (org‑config) |
| `horizonMonths`      | Forecast window (30 / 60 / 90)                                                 | 60               |
| `constructionCostPerKm`| Capital cost to pass one kilometer of fiber                                    | ₦12,000/m (org‑config) |

### 1.2 Formula

```
homesPassed      = count of Asset where type = 'CUSTOMER' or type = 'TERMINAL' and status ∈ {PLANNED,INSTALLED,COMMISSIONED}
takeUpEstimate   = round(homesPassed * takeUpPct / 100)
monthlyRevenue    = takeUpEstimate * ARPU
totalRevenue      = round(monthlyRevenue * (horizonMonths / 12), 0)           // annualized if horizon=12
constructionCost  = round(sum of cable_length_km * constructionCostPerKm, -2)   // rounded to 100
netROI            = totalRevenue - constructionCost
paybackYears      = round(constructionCost / (monthlyRevenue / 12), 1)         // years to recoup
```

### 1.3 Example

| Metric                | Value |
|-----------------------|-------|
| Homes passed          | 2,400 |
| takeUpPct             | 35%   |
| takeUp Estimate       | 840   |
| ARPU                  | ₦8,500|
| Monthly revenue       | ₦7,140,000 |
| Horizon (60 months)   | 60    |
| Total revenue (5 yr)  | ₦42,840,000 |
| Construction cost     | ₦28,800,000 (2.4 km × ₦12,000/m × 1,000) |
| **Net ROI**           | **₦14,040,000** |
| **Payback**           | **4.0 years** |

### 1.4 UI

- **Panel:** `app/sales-forecast-panel.tsx` — inputs: horizon (selector), org selector, "Compute" button.
- **Output table:** the row-by-row breakdown shown above.
- **Export:** PDF (pretty‑printed table + map snapshot) + CSV (metric rows only).

## 2. Construction‑Cost vs‑Revenue Waterfall

### 2.1 Layers (top‑down)

| Layer | Sub‑components | Source |
|-------|----------------|--------|
| **Cable & stranded materials** | drum‑length fiber, sheath, gel, color‑code labels | `InventoryMovement` where `type = 'FIBER'`; `CableDrumb` records |
| **Labor & equipment** | splicing crews (day-rate), ODF termination kits, OTDR testing time, back‑hoe rental | `ProjectBOQ.items` where `category ∈ ['LABOR','EQUIPMENT']` |
| **Permits & rights‑of‑way** | admin fees, legal review, survey costs, pole‑attachment contracts | `ProjectBOQ.items` where `category = 'PERMIT'` |
| **Contingency** | 10% of subtotal (configurable) | app‑side calc, stored in `ProjectBOQ.items` with `label = 'Contingency'` |
| **Revenue** | take‑up forecast × ARPU × horizon | formula from §1 |
| **Net ROI** | revenue − total cost | calc‑end |

### 2.2 Waterfall Render (example)

```
₦42,840,000  Revenue
   ─ ₦28,800,000  Cable & materials
   ─ ₦8,500,000   Labor & equipment
   ─ ₦1,200,000   Permits & ROW
   ─ ₦4,284,000   Contingency (10%)
   = ₦0          Net ROI (in this example, breakeven)
```

### 2.3 Export

- **PDF:** one‑page waterfall chart (generated via `html2canvas` → `jsPDF`), includes project name, dates, org, and sign‑off lines for `PROJECT_MANAGER` + `NOC_ENGINEER`.
- **CSV:** columns `layer,amount₋ngn,notes` — machine‑readable for BI tools.

## 3. Report Export Formats

| Format | Contents | Use Case |
|--------|----------|----------|
| **PDF** | Waterfall chart, summary table, project metadata, sign‑off lines | Board presentations, client proposals |
| **CSV** | Metric rows: `label, value₋ngn, unit, source` | Downstream BI (PowerBI, Tableau) |
| **XLSX** | Full workbook with multiple sheets (forecast, waterfall, assumptions) | Excel‑based finance teams |
| **JSON** | Machine‑readable payload for API consumers | Automated reporting pipelines |

### 3.1 API Endpoint

```
GET /api/p5/reports/roi/:projectId?horizonMonths=60
```

**Auth:** `canEditTopology` (or `NOC_ENGINEER` for read‑only).

**Response:**

```json
{
  "projectId": "proj-xyz",
  "horizonMonths": 60,
  "homesPassed": 2400,
  "takeUpPct": 35,
  "takeUpEstimate": 840,
  "monthlyRevenue": 7140000,
  "totalRevenue": 42840000,
  "constructionCost": 28800000,
  "netROI": 14040000,
  "paybackYears": 4.0,
  "waterfallLayers": [
    {"label":"Revenue","amount":42840000},
    {"label":"Cable & materials","amount":28800000},
    {"label":"Labor & equipment","amount":8500000},
    {"label":"Permits & ROW","amount":1200000},
    {"label":"Contingency","amount":4284000}
  ],
  "assumptions": {
    "demandGrowthPct": 8,
    "takeUpPct": 35,
    "ARPU": 8500,
    "constructionCostPerKm": 12000
  }
}
```

## 4. Confirmed Decisions (P5 Draft)

- **Take‑up model:** `homesPassed × takeUpPct`; both configurable per org.
- **ARPU:** org‑configurable; default ₦8,500/month.
- **Waterfall:** 5 layers (revenue, materials, labor, permits, contingency); contingency at 10% of subtotal.
- **Export:** PDF (with sign‑off), CSV, XLSX, JSON — all via `GET /api/p5/reports/roi/:projectId`.
- **Payback:** `constructionCost / (monthlyRevenue/12)` years; rounded to 1 decimal.
- **Assumptions storage:** persisted per‑project in `Project.properties.roiAssumptions JSON` (for editability).

## 5. Migration / Backfill (P5 → P6)

1. **Schema addition:**
   - `projects.properties.roiAssumptions JSON` (nullable, default `{}`).

2. **Idempotent backfill** (run on DB copy):
   - `npx tsx scripts/backfill-p5-roi-assumptions.ts` — read existing `ProjectBOQ.items` and `InventoryMovement` to populate default assumptions (demand growth, construction cost per km).
   - `npx tsx scripts/backfill-p5-roi-calc.ts` — compute `netROI` and `paybackYears` for all active projects; store on `Project.properties.roiResults JSON`.

3. **Verification queries:**
   - `SELECT id, status FROM "Project" WHERE status = 'ACTIVE' AND properties->'roiAssumptions' IS NULL;` (expect 0 after backfill).
   - `SELECT id FROM "Project" WHERE properties->'roiResults'->>'netROI' IS NULL;` (expect 0).

4. **Rollback:** drop `roiAssumptions` / `roiResults` columns; restore DB backup; backfill scripts are additive only.

---
*Next: `p5-api-ecosystem.md` — API & webhook ecosystem.*