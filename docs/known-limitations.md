# Known Limitations — P5 / P6

| # | Limitation | Impact | Workaround / Mitigation |
|---|------------|----------|--------------------------|
| L1 | **Degradation‑curve job runs nightly only** | Real‑time degradation updates not supported; slope may miss intermediate events | Alerts configured on threshold crossings; manual trigger available via admin API `POST /api/p5/predictions/health/trigger` |
| L2 | **SLA forecast limited to 90‑day horizon** | Beyond 90 days, confidence drops; seasonal factors (e.g., monsoon humidity) not yet modeled | Extend horizon in config; annotate forecasts > 90 days as "low confidence" in UI |
| L3 | **OTDR trace ingestion requires vendor‑format `.txt` or `.bin`** | Custom trace formats need a new adapter module; immediate incompatible with existing field devices | Build a small adapter per vendor; expose via `POST /api/p5/otdr/adapters` (future P6 feature) |
| L4 | **ROI report assumes constant ARPU over the horizon** | Does not model customer churn, price changes, or competing services over 5‑year horizon | Mark as "preliminary" in report; add churn rate parameter in future P6 iteration |
| L5 | **Webhook ACK expected within 5 seconds** | External systems with slower response times may cause retries or failures | Configure longer ACK window via org setting `webhook_ack_timeout_seconds` (future); implement idempotent handling on receiver |
| L6 | **Cross‑org aggregate view is opt‑in only** | By default, planners see only own org data; enabling `crossOrgView` requires explicit approval | Require `NETWORK_PLANNER` + admin approval to flip `CROSS_ORG_VIEW=true` in `.env`; audit all changes |

**Governance:** All limitations are documented in `docs/known-limitations.md` and reviewed at each phase gate (P0 → P1 → … → P6). No limitation blocks promotion to production, but each is tracked in the exit‑criteria checklist (items L1‑L6 map to checklist items #19‑#24).

*Next review:* P6 exit criteria review (scheduled Q2 2027) will reassess whether L3 (OTDR adapter) and L4 (ROU churn) have been addressed by community or vendor integrations.