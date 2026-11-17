import { describe, expect, it } from "vitest";
import { buildLegacyImportPlan } from "./legacy-backup";

describe("buildLegacyImportPlan", () => {
  it("keeps coordinate-backed network assets and safe project metadata", () => {
    const plan = buildLegacyImportPlan({
      estates: [{ name: "Unity Estate", lat: 6.6, lng: 3.3 }],
      sites: [{ id: "site-1", name: "Main POP", lat: 6.61, lng: 3.31, powerSource: "Solar", notes: "Do not import" }],
      coreDevices: [{ id: "device-1", name: "Router", type: "Router", model: "Model X", ip: "10.0.0.1", siteId: "site-1" }],
      fdts: [{ id: "fdt-1", name: "FDT 1", estate: "Unity Estate", splitterRatio: 8, lat: 6.62, lng: 3.32 }],
      fats: [{
        id: "fat-1",
        name: "FAT 1",
        parentFdtId: "fdt-1",
        feedingPort: 2,
        splitterRatio: 8,
        lat: 6.63,
        lng: 3.33,
        ports: [
          { status: "connected", customerServiceId: "PRIVATE-CUSTOMER" },
          { status: "free", customerServiceId: null },
        ],
      }],
      domes: [{ id: "dome-1", name: "Dome 1", lat: 6.64, lng: 3.34, notes: "Do not import" }],
      projects: [{
        id: "project-1",
        name: "Unity Project",
        estate: "Unity Estate",
        status: "In Progress",
        startDate: "2026-01-02",
        targetDate: "",
        notes: "Private contact information must not be imported",
      }],
    });

    expect(plan.regions).toEqual([{ name: "Unity Estate" }]);
    expect(plan.projects).toEqual([{
      legacyId: "project-1",
      code: "LEG-PROJECT-PROJECT-1",
      name: "Unity Project",
      status: "ACTIVE",
      regionName: "Unity Estate",
      startDate: "2026-01-02",
      targetDate: null,
    }]);
    expect(plan.assets.map(({ type }) => type)).toEqual(["POP", "FDT", "FAT", "CLOSURE"]);
    expect(plan.skipped).toEqual({ coreDevices: 1 });
    expect(plan.assets[0].properties).not.toHaveProperty("notes");
    expect(plan.assets[2].properties).toMatchObject({
      parentFdtName: "FDT 1",
      splitterRatio: 8,
      feedingPort: 2,
      portCapacity: 2,
      occupiedPorts: 1,
      availablePorts: 1,
    });
    expect(JSON.stringify(plan)).not.toContain("PRIVATE-CUSTOMER");
    expect(JSON.stringify(plan)).not.toContain("10.0.0.1");
    expect(JSON.stringify(plan)).not.toContain("Private contact");
  });

  it("skips invalid or missing coordinates rather than inventing locations", () => {
    const plan = buildLegacyImportPlan({
      estates: [],
      sites: [{ id: "outside", name: "Invalid", lat: 91, lng: 3 }],
      coreDevices: [],
      fdts: [],
      fats: [],
      domes: [],
      projects: [],
    });

    expect(plan.assets).toEqual([]);
    expect(plan.skipped).toEqual({ sites: 1 });
  });
});
