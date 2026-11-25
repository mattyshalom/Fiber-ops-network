/** Module keys and names (docs/p11-modules.md). Safe to use in the browser. */
export const MODULES = ["core", "network", "inventory", "incidents", "monitoring", "subscribers", "chat", "kpi", "insights", "integrations"] as const;
export type ModuleKey = (typeof MODULES)[number];

export const MODULE_LABELS: Record<ModuleKey, string> = {
  core: "Core",
  network: "Network records & planning",
  inventory: "Inventory & equipment",
  incidents: "Incidents & SLA",
  monitoring: "Network monitoring (NOC)",
  subscribers: "Subscribers & billing",
  chat: "Team chat",
  kpi: "Staff KPIs",
  insights: "Forecasting & analysis",
  integrations: "Webhooks & API",
};

export const isModuleKey = (value: string): value is ModuleKey => (MODULES as readonly string[]).includes(value);
