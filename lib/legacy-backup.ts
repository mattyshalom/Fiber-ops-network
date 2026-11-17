type LegacyRecord = Record<string, unknown>;
type JsonPrimitive = string | number | boolean | null;

export type LegacyRegion = { name: string };

export type LegacyProject = {
  legacyId: string;
  code: string;
  name: string;
  status: "ACTIVE" | "PLANNED" | "COMPLETED";
  regionName: string | null;
  startDate: string | null;
  targetDate: string | null;
};

export type LegacyAsset = {
  legacyId: string;
  code: string;
  name: string;
  type: string;
  status: "INSTALLED";
  geometry: { type: "Point"; coordinates: [number, number] };
  properties: Record<string, JsonPrimitive>;
};

export type LegacyImportPlan = {
  regions: LegacyRegion[];
  projects: LegacyProject[];
  assets: LegacyAsset[];
  skipped: Record<string, number>;
};

const SOURCE = "thinknet-tracker-backup-2026-10-21";

function record(value: unknown, label: string): LegacyRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as LegacyRecord;
}

function records(value: unknown, label: string): LegacyRecord[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);
  return value.map((entry, index) => record(entry, `${label}[${index}]`));
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function identifier(source: LegacyRecord, fallback: string): string {
  const id = source.id;
  if ((typeof id === "string" && id.trim()) || (typeof id === "number" && Number.isFinite(id))) return String(id);
  return fallback;
}

function code(kind: string, id: string): string {
  const safeId = id.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(-48);
  return `LEG-${kind}-${safeId || "UNKEYED"}`.slice(0, 80);
}

function coordinates(source: LegacyRecord): [number, number] | null {
  const latitude = source.lat;
  const longitude = source.lng;
  if (typeof latitude !== "number" || typeof longitude !== "number" || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return [longitude, latitude];
}

function projectDate(value: unknown, field: string): string | null {
  if (value === "" || value === null || value === undefined) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${field} must be an ISO date (YYYY-MM-DD).`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`${field} is not a valid calendar date.`);
  }
  return value;
}

function splitterProperties(source: LegacyRecord): Record<string, JsonPrimitive> {
  const properties: Record<string, JsonPrimitive> = {};
  const ratio = source.splitterRatio;
  if (typeof ratio === "number" && Number.isFinite(ratio)) properties.splitterRatio = ratio;
  const feedingPort = source.feedingPort;
  if (typeof feedingPort === "number" && Number.isInteger(feedingPort)) properties.feedingPort = feedingPort;
  if (Array.isArray(source.ports)) {
    const ports = source.ports.map((port) => port && typeof port === "object" ? port as LegacyRecord : {});
    properties.portCapacity = ports.length;
    properties.occupiedPorts = ports.filter((port) => text(port.status)?.toLowerCase() === "connected").length;
    properties.availablePorts = ports.filter((port) => text(port.status)?.toLowerCase() === "free").length;
  }
  return properties;
}

function mapAsset(
  source: LegacyRecord,
  kind: string,
  type: string,
  geometry: [number, number] | null,
  properties: Record<string, JsonPrimitive> = {},
): LegacyAsset | null {
  const name = text(source.name);
  if (!name || !geometry) return null;
  const legacyId = identifier(source, name);
  return {
    legacyId,
    code: code(kind, legacyId),
    name,
    type,
    status: "INSTALLED",
    geometry: { type: "Point", coordinates: geometry },
    properties: {
      legacySource: SOURCE,
      legacyId,
      legacyType: kind,
      deploymentStatusInferred: true,
      ...properties,
    },
  };
}

function projectStatus(value: unknown): LegacyProject["status"] {
  const status = text(value)?.toLowerCase() ?? "";
  if (status.includes("complete") || status.includes("closed")) return "COMPLETED";
  if (status.includes("progress") || status.includes("active") || status.includes("live")) return "ACTIVE";
  return "PLANNED";
}

export function buildLegacyImportPlan(input: unknown): LegacyImportPlan {
  const backup = record(input, "Backup");
  const estates = records(backup.estates, "estates");
  const sites = records(backup.sites, "sites");
  const devices = records(backup.coreDevices, "coreDevices");
  const fdts = records(backup.fdts, "fdts");
  const fats = records(backup.fats, "fats");
  const domes = records(backup.domes, "domes");
  const projects = records(backup.projects, "projects");

  const regions = [...new Set(estates.map((estate) => text(estate.name)).filter((name): name is string => name !== null))]
    .map((name) => ({ name }));
  const regionNames = new Set(regions.map(({ name }) => name));
  const legacyProjectList: LegacyProject[] = projects.flatMap((project, index) => {
    const name = text(project.name);
    if (!name) throw new Error(`projects[${index}].name is required.`);
    const legacyId = identifier(project, name);
    const estate = text(project.estate);
    const status = text(project.status);
    return [{
      legacyId,
      code: code("PROJECT", legacyId),
      name,
      status: projectStatus(status),
      regionName: estate && regionNames.has(estate) ? estate : null,
      startDate: projectDate(project.startDate, `projects[${index}].startDate`),
      targetDate: projectDate(project.targetDate, `projects[${index}].targetDate`),
    }];
  });

  const assets: LegacyAsset[] = [];
  const skipped: Record<string, number> = {};
  const addAssets = (kind: string, sourceRecords: LegacyRecord[], map: (source: LegacyRecord) => LegacyAsset | null) => {
    for (const source of sourceRecords) {
      const asset = map(source);
      if (asset) assets.push(asset);
      else skipped[kind] = (skipped[kind] ?? 0) + 1;
    }
  };

  addAssets("sites", sites, (site) => {
    const properties: Record<string, JsonPrimitive> = {};
    const powerSource = text(site.powerSource);
    if (powerSource) properties.powerSource = powerSource;
    return mapAsset(site, "SITE", "POP", coordinates(site), properties);
  });
  addAssets("coreDevices", devices, (device) => {
    const siteId = text(device.siteId);
    const site = sites.find((candidate) => text(candidate.id) === siteId);
    const siteName = site ? text(site.name) : null;
    const properties: Record<string, JsonPrimitive> = {};
    const deviceType = text(device.type);
    const model = text(device.model);
    if (deviceType) properties.deviceType = deviceType;
    if (model) properties.model = model;
    if (siteName) properties.siteName = siteName;
    return mapAsset(device, "DEVICE", "EQUIPMENT", coordinates(device), properties);
  });
  addAssets("fdts", fdts, (fdt) => {
    const properties = splitterProperties(fdt);
    const estateName = text(fdt.estate);
    if (estateName) properties.estateName = estateName;
    return mapAsset(fdt, "FDT", "FDT", coordinates(fdt), properties);
  });
  addAssets("fats", fats, (fat) => {
    const properties = splitterProperties(fat);
    const parentFdtId = text(fat.parentFdtId);
    if (parentFdtId) {
      properties.parentFdtLegacyId = parentFdtId;
      const parentFdt = fdts.find((fdt) => text(fdt.id) === parentFdtId);
      const parentName = parentFdt ? text(parentFdt.name) : null;
      if (parentName) properties.parentFdtName = parentName;
      const estateName = parentFdt ? text(parentFdt.estate) : null;
      if (estateName) properties.estateName = estateName;
    }
    return mapAsset(fat, "FAT", "FAT", coordinates(fat), properties);
  });
  addAssets("domes", domes, (dome) => mapAsset(dome, "DOME", "CLOSURE", coordinates(dome)));

  return {
    regions,
    projects: legacyProjectList,
    assets,
    skipped,
  };
}
