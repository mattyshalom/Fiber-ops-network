import { describe, expect, it } from "vitest";
import { ENTITY_COLUMNS as E, SENSOR_COLUMNS as S, hottest, parseEntities, parseTemperatures, ponCapacity, type Rows } from "@/lib/nms/olt-dashboard";

const rows = (data: Record<number, Record<number, unknown>>): Rows => new Map(Object.entries(data).map(([i, cols]) => [Number(i), new Map(Object.entries(cols).map(([c, v]) => [Number(c), v]))]));
const b = (s: string) => Buffer.from(s);

describe("OLT parts (ENTITY-MIB)", () => {
  // Shaped like a Huawei MA5800's table: frame, slot (container), GPON board, its optic (port).
  const entities = rows({
    36: { [E.class]: 9, [E.name]: b("H901FMLA"), [E.model]: b("H901FMLA"), [E.descr]: b(""), [E.software]: b("0125") },
    26460720: { [E.class]: 11, [E.name]: b("RACK-300"), [E.model]: b("RACK-300"), [E.descr]: b("RACK-300") },
    26512200: { [E.class]: 3, [E.name]: b("H901BPIB"), [E.model]: b("FRAME-300"), [E.descr]: b("Manufactured Board,SmartAX MA5800,H901BPIB"), [E.serial]: b("2102350SSFN0K5000133"), [E.containedIn]: 26460720 },
    26513760: { [E.class]: 5, [E.name]: b("SLOT-300"), [E.descr]: b("SLOT-300") },
    26516100: { [E.class]: 9, [E.name]: b("H901GPHF"), [E.model]: b("H901GPHF"), [E.descr]: b("16-port Advanced GPON OLT Interface Board"), [E.serial]: b("022SQWDMHA601244"), [E.software]: b("272(2019-3-18)"), [E.containedIn]: 26513760 },
    26516101: { [E.class]: 10, [E.name]: b("GPON_UNI"), [E.model]: b("OPTIC"), [E.serial]: b("032MGA6TH8200929") },
    26516102: { [E.class]: 10, [E.name]: b("GPON_UNI") },
    99: { [E.class]: 9, [E.name]: b(""), [E.descr]: b("") },
    100: { [E.class]: 9, [E.name]: Buffer.from([0x01, 0x02, 0xff]) },
  });

  it("lists chassis, boards and stacks with serials and versions; counts ports; skips slots and empty rows", () => {
    const { items, ports } = parseEntities(entities);
    expect(ports).toBe(2);
    expect(items.map((i) => [i.kind, i.name])).toEqual([["Board", "H901FMLA"], ["Stack", "RACK-300"], ["Chassis", "H901BPIB"], ["Board", "H901GPHF"]]);
    expect(items.find((i) => i.name === "H901GPHF")).toMatchObject({ serial: "022SQWDMHA601244", software: "272(2019-3-18)", parent: 26513760, description: "16-port Advanced GPON OLT Interface Board" });
    expect(items[0].description).toBeNull();
  });

  it("an OLT without the table lists nothing", () => {
    expect(parseEntities(new Map())).toEqual({ items: [], ports: 0 });
  });
});

describe("OLT temperatures (ENTITY-SENSOR-MIB)", () => {
  const entities = rows({ 5: { [E.class]: 8, [E.name]: b("Board 0 temperature") }, 6: { [E.class]: 8, [E.name]: b("Fan speed") } });
  it("reads celsius sensors with their scale and precision, by name, hottest first", () => {
    const sensors = rows({
      5: { [S.type]: 8, [S.scale]: 9, [S.precision]: 1, [S.value]: 455, [S.status]: 1 },
      6: { [S.type]: 10, [S.scale]: 9, [S.precision]: 0, [S.value]: 4200, [S.status]: 1 }, // rpm: not a temperature
      7: { [S.type]: 8, [S.scale]: 8, [S.precision]: 0, [S.value]: 61000, [S.status]: 1 }, // milli-degrees
      8: { [S.type]: 8, [S.scale]: 9, [S.precision]: 0, [S.value]: 70, [S.status]: 2 }, // unavailable
      9: { [S.type]: 8, [S.scale]: 9, [S.precision]: 0, [S.value]: 900, [S.status]: 1 }, // implausible
    });
    const t = parseTemperatures(sensors, entities);
    expect(t).toEqual([{ index: 7, name: "Sensor 7", value: 61 }, { index: 5, name: "Board 0 temperature", value: 45.5 }]);
    expect(hottest({ temperatures: t })).toBe(61);
    expect(hottest({ temperatures: [] })).toBeNull();
  });
});

describe("PON port limits", () => {
  it("GPON ports carry 128 ONUs, EPON 64", () => {
    expect(ponCapacity("GPON0/1")).toBe(128);
    expect(ponCapacity("0/1/0 GPON")).toBe(128);
    expect(ponCapacity("EPON0/3")).toBe(64);
    expect(ponCapacity("PON 4194312192")).toBe(128);
  });
});
