You are a senior full-stack engineer, GIS developer, fiber network architect, and product designer.

Build **ThinkNet FiberOps**, a modular optical network mapping, documentation, planning, and operations platform for a growing ISP.

Use OZmap as a functional reference for the product category. Create an original interface, architecture, branding, and implementation. Do not copy proprietary code, assets, or page layouts.

The product must support this complete lifecycle:

Survey → Design → Estimate → Approve → Build → Document → Sell → Activate → Monitor → Maintain → Expand.

Build a working application with persistent data and validated workflows. A marketing website or dashboard containing disconnected mock screens is insufficient.

## 1. Business context

ThinkNet Limited operates in Nigeria, with initial deployment areas around Lagos and Ogun, including Alagbole, Akute, Ajuwon, and Lambe.

Support:

- FTTH residential access.
- Business and enterprise fiber.
- Backbone and distribution networks.
- Aerial and underground infrastructure.
- Owned, leased, and partner infrastructure.
- Dark fiber and leased fiber strands.
- Multiple PoPs, projects, regions, and field teams.
- Future operation by additional ISP organizations.

Default settings:

- Currency: NGN, displayed as ₦.
- Timezone: Africa/Lagos.
- Measurements: meters and kilometers.
- Coordinate exchange: WGS84.
- Configurable naming conventions, cable structures, equipment templates, and engineering assumptions.

Use ThinkNet-inspired ice blue, ash, and neutral colors with Poppins typography where available. Keep map information legible and use both labels and colors to communicate status.

## 2. Architecture

Prefer a modular monolith for the first release:

- Frontend: Next.js, React, TypeScript.
- UI: Tailwind CSS and accessible reusable components.
- Mapping: MapLibre GL JS with a compatible drawing/editing library.
- Backend: NestJS with documented REST APIs.
- Database: PostgreSQL with PostGIS.
- ORM: Prisma, using explicit SQL migrations and parameterized queries where spatial capabilities require them.
- Background jobs: Redis and BullMQ.
- Documents and photos: S3-compatible object storage; MinIO locally.
- Field application: responsive PWA with IndexedDB for approved offline workflows.
- Authentication: secure sessions or short-lived tokens with appropriate renewal controls.
- Development: Docker Compose.

Use supported, mutually compatible dependencies and document versions.

Define bounded modules with explicit APIs and domain events. Avoid premature microservices.

Keep physical fiber connectivity distinct from geographic geometry. Two lines crossing on the map must never become connected unless an explicit connection exists.

## 3. Main user experience

Make the network map the primary workspace.

Desktop layout:

- Collapsible navigation.
- Search and command bar.
- Layer and filter panel.
- Central interactive map.
- Selected-asset details drawer.
- Optional bottom panel for diagrams, traces, work orders, and activity.

Provide separate workspaces for:

1. Network map.
2. Planning and projects.
3. Fiber connections and splicing.
4. Surveys and fieldwork.
5. Commercial feasibility.
6. Customers and service paths.
7. Incidents and maintenance.
8. Inventory and materials.
9. Reports.
10. Integrations.
11. Administration.

Every visible action must work or clearly explain why it is unavailable.

## 4. GIS and asset management

Allow users to create, locate, edit, search, and document:

- PoPs and central offices.
- Buildings, estates, and customer premises.
- Poles, handholes, manholes, and chambers.
- Ducts, subducts, trenches, and aerial spans.
- Fiber cables and drop cables.
- Slack loops and technical reserves.
- Splice closures and splice trays.
- Distribution boxes, FATs, NAPs, and terminals.
- Splitters.
- Racks, ODFs, patch panels, adapters, and ports.
- OLTs, line cards, PON ports, ONTs, and ONUs.
- Associated routers, switches, and backhaul assets.

Record asset identifiers, location, ownership, deployment status, project, photographs, attachments, notes, and history.

Where relevant, include serial numbers, manufacturer, model, installation date, contractor, warranty, capacity, condition, and inspection dates.

Map capabilities:

- Draw and edit points, lines, and polygons.
- Snap to relevant infrastructure.
- Measure geodesic distances.
- Search by asset name, ID, coordinates, and customer reference.
- Filter by region, project, asset type, ownership, and status.
- Display planned, installed, commissioned, damaged, and retired infrastructure distinctly.
- Cluster points and load features by viewport.
- Preserve saved views and bookmarks.
- Warn before deleting assets with dependencies.

Maintain separate values for geographic route length, installed cable length, slack, and measured optical length.

Provide a configurable basemap provider. Respect attribution, licensing, usage limits, and offline caching restrictions. Satellite imagery must use an appropriately licensed provider.

## 5. Fiber connectivity and splice management

Implement a real connectivity model:

Cable → tube → strand → termination or splice → port or splitter → downstream path.

Support:

- Configurable cable strand counts and tube arrangements.
- Configurable fiber color sequences with numbered labels.
- Cable entry and exit positions within closures.
- Splice trays and strand-to-strand splices.
- ODF terminations and patch connections.
- Splitter input/output ports and cascaded splitters.
- Reserved, available, occupied, faulty, and retired resources.
- Proposed connections separate from commissioned connections.
- Bidirectional path tracing.
- Connectivity history.

Build an interactive splice editor with readable diagrams and printable exports.

Enforce these rules:

- A strand endpoint cannot have conflicting active connections.
- A physical port cannot be allocated beyond its capacity.
- Branching requires an explicitly modeled device such as a splitter.
- Geographic proximity does not imply connectivity.
- Changes affecting active services require an impact preview.
- Invalid connections must be rejected by the backend, not only the UI.

Trace a customer service through its actual documented path to the serving OLT/PON port. Explain incomplete paths instead of inventing connectivity.

## 6. Network planning and project delivery

Support draft designs, revisions, review, approval, construction, as-built submission, and commissioning.

Planning tools should include:

- Proposed routes and distribution locations.
- Candidate pole and duct use.
- Splitter placement.
- Cable and strand allocation.
- Configurable engineering constraints.
- Bill of quantities and materials.
- Labor and contractor estimates.
- Planned versus actual costs.
- Material consumption and return.
- Milestones, blockers, and approvals.

Keep proposal revisions isolated from the operational network until approved and commissioned.

Generate expansion scenarios using explicit assumptions for demand, construction cost, take-up, revenue, and operating cost. Show formulas and inputs. Do not present projected ROI as a guaranteed result.

## 7. Optical budget calculations

Calculate estimated path loss using configurable values for:

- Fiber attenuation by wavelength.
- Splices.
- Connectors.
- Splitters.
- Other passive components.
- Engineering margin.

Compare predicted receive levels against the configured transmitter and receiver limits, including sensitivity and overload where supplied.

Support upstream and downstream directions with separate assumptions.

Display:

- Full component breakdown.
- Wavelength.
- Cable length basis.
- Total estimated loss.
- Available margin.
- Missing or uncertain inputs.
- Pass, warning, fail, or incomplete assessment.

Keep estimated values separate from measured optical power. Do not hard-code universal GPON or XGS-PON thresholds.

## 8. Sales feasibility and capacity reservation

Allow sales staff to assess a prospect using an address, coordinates, or a map pin.

Evaluate:

- Nearby eligible distribution terminals.
- Available ports.
- Upstream connectivity and capacity.
- Commissioning and sales-release status.
- Maximum configured drop distance.
- Known route obstacles and construction requirements.
- Ownership or access restrictions.

Separate straight-line distance from routed distance. If road or infrastructure routing is unavailable, label the result as preliminary.

Return:

- Feasible.
- Feasible subject to survey.
- Expansion required.
- Not currently feasible.

Show the reason, candidate terminal, capacity, estimated drop length, and required next action.

Support temporary capacity reservations with expiry, conversion, cancellation, and audit history. Prevent double booking through transactional database enforcement.

Optionally provide an expiring customer location-sharing link with explicit consent.

## 9. Customer service documentation

Record:

- Customer reference and premises.
- Service type.
- Serving PoP, OLT, and PON port.
- Distribution terminal and allocated port.
- ONT/ONU reference and serial number.
- Drop cable.
- Complete documented physical path.
- Installation work order.
- Commissioning measurements and photographs.
- Activation and suspension history.

Keep customer commercial status, physical connectivity, and observed device status as separate fields.

Provide an integration boundary for ThinkNet ConnectPay, CRM, billing, and provisioning systems.

## 10. Field surveys and mobile work

Create a mobile-friendly field workspace supporting:

- Assigned jobs.
- GPS coordinates with recorded accuracy.
- Pole, closure, cable, and customer surveys.
- Photos, notes, and checklists.
- Installation and maintenance evidence.
- Proposed corrections to existing documentation.
- Supervisor review and acceptance.

Offline scope:

- Download an authorized project package before leaving coverage.
- Create survey observations and edit permitted drafts offline.
- Queue attachments and changes.
- Show pending, synchronized, failed, and conflicting changes.
- Use idempotent synchronization.
- Require explicit resolution for conflicting connectivity edits.
- Preserve both versions and an audit trail.

Do not silently use last-write-wins for splice or service-affecting changes.

Distinguish offline access to downloaded asset data from offline basemap availability.

## 11. Fault localization and incident management

Support incidents for cable cuts, closure damage, power failure, equipment failure, and optical degradation.

Include:

- Severity and timestamps.
- Affected assets.
- Assigned team.
- Related alarms.
- Work orders.
- Response and restoration milestones.
- Root cause and corrective action.
- Attachments and closure evidence.

For a selected failed strand, cable, or component, traverse the documented graph to identify potentially affected services.

Distinguish predicted impact from confirmed customer outage. Account for documented alternate paths without assuming automatic protection is operational.

For OTDR assistance:

- Select the launch point and documented fiber path.
- Enter measured distance and uncertainty.
- Consider known cable length, slack, and calibration assumptions.
- Highlight an estimated fault region.
- State when the documented path is incomplete or ambiguous.
- Never claim an exact street location from optical distance alone.

Allow trace-file attachments initially. Treat automated interpretation of vendor trace formats as a separate capability requiring validated parsers.

## 12. Monitoring and external integrations

Provide adapter interfaces for future integration with:

- PRTG.
- Zabbix.
- LibreNMS.
- MikroTik RouterOS.
- Huawei and ZTE OLT systems.
- CRM, billing, and provisioning platforms.

Initial implementation must use clearly labeled simulated adapters where credentials or documentation are unavailable.

Record source, observation time, ingestion time, and freshness for telemetry.

Differentiate healthy, degraded, down, stale, and unknown states.

Do not claim live monitoring from stored documentation alone.

Use an optional outbound collector for private network access. Store secrets securely and redact them from logs. Use read-only device access by default. Any future provisioning must require explicit authorization, review, and audit.

## 13. Inventory and procurement

Track:

- Cable drums and remaining length.
- Closures, splitters, terminals, and passive materials.
- OLTs, ONTs, optics, and other serialized equipment.
- Warehouse and technician stock.
- Project allocation.
- Issue, return, transfer, installation, and write-off.
- Reorder thresholds.
- Purchase and supplier references.

Prevent negative stock and duplicate serialized assets.

Distinguish purchased cable length, issued length, installed length, slack, waste, and returned balance.

## 14. Data import, export, and ownership

Support staged import for:

- CSV.
- GeoJSON.
- KML/KMZ.

Add GPX and other formats only through explicit, tested adapters. Do not claim native DWG support without a licensed or otherwise suitable parser.

Imports must offer:

- Column mapping.
- Coordinate-system confirmation.
- Preview and validation.
- Duplicate detection.
- Row-level error reports.
- Dry run.
- Transactional application where practical.
- Import provenance and safe reversal rules.

Imported geographic cable lines must not automatically create strand-level connectivity.

Export relevant data to CSV, GeoJSON, KML, PDF, and printable connection diagrams.

Preserve identifiers, coordinates, topology references, and data dictionaries so the operator can migrate its data.

## 15. Dashboards and reports

Provide actionable reports for:

- Cable length by status and region.
- Strand and terminal-port utilization.
- PON allocation.
- Homes passed, serviceable premises, and connected customers, with definitions.
- Pending feasibility requests.
- Project progress and cost.
- Inventory consumption.
- Documentation quality.
- Incident duration and restoration time.
- Areas with demand and limited capacity.

Define every metric and its data source.

Calculate availability and SLA measures only when sufficient observation data and explicit maintenance exclusions exist. Show unknown periods instead of fabricating uptime.

## 16. Security and administration

Support organization isolation with region and project permissions.

Suggested roles:

- Platform administrator.
- Organization administrator.
- Network planner.
- NOC engineer.
- Field supervisor.
- Field technician.
- Sales agent.
- Inventory officer.
- Read-only auditor.

Enforce authorization server-side for APIs, exports, attachments, background jobs, and offline packages.

Include:

- Secure credential handling.
- Optional MFA.
- Session revocation.
- Rate limiting.
- Input validation.
- Safe file upload handling.
- Scoped API credentials.
- Signed webhooks with retries and replay protection.
- Append-only audit history for important changes.
- Optimistic concurrency or equivalent conflict controls.
- Backup and restore procedures.
- Customer-data minimization and configurable retention.

Feature flags must control module availability while preserving dependency integrity.

## 17. Data model

Design and implement entities for:

Organizations, users, roles, permissions, regions, projects, revisions, assets, locations, geometries, poles, ducts, duct occupancy, cable segments, cable drums, tubes, strands, strand endpoints, closures, trays, splices, ports, patch connections, splitters, racks, ODFs, OLTs, cards, PON ports, ONTs, premises, customers, services, service-path assignments, feasibility requests, reservations, surveys, work orders, incidents, measurements, stock movements, attachments, import jobs, integration configurations, telemetry observations, audit events, and synchronization operations.

Use foreign keys, uniqueness constraints, spatial indexes, appropriate units, and version fields.

Keep physical graph records authoritative. Derived service paths and map summaries must be reproducible and invalidated when relevant connectivity changes.

## 18. Seed demonstration

Create an entirely fictional demonstration network around the Lagos–Ogun axis:

- Multiple PoPs.
- A small backbone.
- Distribution and access cables.
- Closures and splitters.
- Several terminals with mixed capacity.
- Customers and documented service paths.
- A planned expansion.
- A pending survey.
- An active incident.
- Example inventory.

Clearly label all coordinates, customers, topology, costs, and telemetry as synthetic demonstration data.

Do not imply that the seed represents ThinkNet’s actual infrastructure.

Provide safe local demo access without hard-coded production credentials.

## 19. Required acceptance scenarios

Implement automated tests for critical domain behavior and browser tests for the main workflows.

Prove that:

1. A planner creates infrastructure, connects strands, and saves a retrievable service path.
2. Two cables crossing geographically remain disconnected.
3. Invalid duplicate strand connections are rejected.
4. Concurrent reservation attempts cannot allocate the same final port twice.
5. A reservation expires and releases capacity.
6. A commissioned customer traces correctly to its serving PON.
7. A disconnected path is reported as incomplete.
8. A proposed splice change does not alter the commissioned network before approval.
9. A simulated cable fault identifies the correct potentially affected services.
10. Optical-budget results match independently specified calculation fixtures.
11. An offline survey synchronizes once without duplicates.
12. Conflicting offline connectivity edits require review.
13. A sales user cannot edit topology.
14. One organization cannot access another organization’s assets, files, or jobs.
15. Invalid import rows produce clear reports.
16. Map edits persist after reload.
17. Stale simulated telemetry is visibly marked.
18. A backup can restore the demonstration database and attachments.

## 20. Delivery phases

Phase 1 — Operational foundation:
Authentication, permissions, PostGIS schema, asset management, interactive map, persistent edits, import/export, and demo data.

Phase 2 — Fiber intelligence:
Strands, splices, splitters, patching, service tracing, optical budgets, and feasibility reservations.

Phase 3 — Field and delivery:
Surveys, work orders, project revisions, as-built approval, offline synchronization, and inventory.

Phase 4 — Operations and scale:
Incident impact analysis, OTDR assistance, monitoring adapters, reports, performance improvements, and deployment hardening.

Build in this order, keeping each phase runnable. Do not replace essential backend behavior with frontend-only simulations.

## 21. Development instructions

Begin by inspecting the existing repository and environment.

Then:

1. State assumptions and identify any critical missing information.
2. Present a concise architecture and phased implementation plan.
3. Create the schema and migrations.
4. Implement a complete vertical slice before expanding the modules.
5. Run appropriate tests and fix failures.
6. Provide exact startup commands and environment examples.
7. Document working features, simulated integrations, known limitations, and remaining phases.

When the repository is empty, scaffold it and start implementation. Use reasonable defaults for reversible choices.

If credentials or external services are unavailable, implement a documented adapter and a clearly labeled local simulation. Never invent successful API connections, deployment URLs, test results, or live telemetry.

Do not stop after generating a plan or attractive UI. Continue implementing the authorized phase until its acceptance criteria pass.

Keep the application private by default. Do not publish publicly, contact customers, connect to production devices, or make live network changes without explicit authorization.

Deliver:

- Runnable source code.
- Database migrations.
- Docker Compose setup.
- Environment-variable template.
- Synthetic seed data.
- API documentation.
- Test results.
- Operator and developer instructions.
- Backup and restore instructions.
- A clear implementation-status report.

Start with Phase 1 and demonstrate this working flow:

Sign in → open map → create PoP → draw cable → add closure and terminal → save → reload → inspect persisted assets → export project data.

Then proceed to the strand-level connectivity foundation for Phase 2.