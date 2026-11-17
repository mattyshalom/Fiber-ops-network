import { describe, expect, it } from "vitest";
import { parseOtdrText } from "@/lib/otdr/parse-text";
import { OtdrParseError } from "@/lib/otdr/types";

describe("parseOtdrText", () => {
  it("reads the spec's space-separated table with a # header", () => {
    const trace = parseOtdrText([
      "# OTDR Trace",
      "# wavelength_nm: 1550",
      "# Event Type  Distance(m)  Loss(dB)  Width(pns)  FiberType",
      "splice      12.3         0.45      150       SMF",
      "connector   45.7         0.35      10        SMF",
      "fault       78.2         1.20      500       SMF",
    ].join("\n"));
    expect(trace.wavelengthNm).toBe(1550);
    expect(trace.events.map((e) => [e.type, e.distanceM, e.lossDb])).toEqual([["splice", 12.3, 0.45], ["connector", 45.7, 0.35], ["fault", 78.2, 1.2]]);
    expect(trace.fiberEndM).toBeNull();
    expect(trace.warnings[0]).toMatch(/No end-of-fiber event/);
  });

  it("reads CSV in kilometres and converts to metres", () => {
    const trace = parseOtdrText("Type,Distance (km),Loss (dB),Reflectance (dB)\r\nlaunch,0,,\r\nsplice,1.2305,0.08,\r\nconnector,4.57,0.35,-45\r\nend,9.0152,,-14\r\n");
    expect(trace.events.map((e) => e.distanceM)).toEqual([0, 1230.5, 4570, 9015.2]);
    expect(trace.events[2].reflectanceDb).toBe(-45);
    expect(trace.events[1].lossDb).toBe(0.08);
    expect(trace.events[0].lossDb).toBeNull();
    expect(trace.fiberEndM).toBe(9015.2);
  });

  it("handles a spaced unit header, multi-word types and dash for missing loss", () => {
    const trace = parseOtdrText("Type   Distance (m)   Loss (dB)\nfusion splice   100   0.05\nfiber end   850   -\n");
    expect(trace.events.map((e) => [e.type, e.rawType, e.distanceM, e.lossDb])).toEqual([["splice", "fusion splice", 100, 0.05], ["end", "fiber end", 850, null]]);
  });

  it("maps event type names", () => {
    const trace = parseOtdrText("type\tdistance_m\tloss\nBreak\t1\t\nMacrobend\t2\t0.4\nReflective event\t3\t0.2\nmystery\t4\t0\n");
    expect(trace.events.map((e) => e.type)).toEqual(["break", "bend", "reflective", "other"]);
  });

  it("requires the distance unit", () => {
    expect(() => parseOtdrText("Type,Distance,Loss\nsplice,100,0.1")).toThrow(/must state its unit/);
  });

  it("rejects distances that go backwards, with the line number", () => {
    try {
      parseOtdrText("Type,Distance(m),Loss\nsplice,100,0.1\nsplice,90,0.1");
      throw new Error("expected a parse error");
    } catch (error) {
      expect(error).toBeInstanceOf(OtdrParseError);
      expect((error as OtdrParseError).line).toBe(3);
      expect((error as Error).message).toMatch(/^Line 3: .*less than the previous event/);
    }
  });

  it("rejects bad numbers, missing header and empty tables", () => {
    expect(() => parseOtdrText("Type,Distance(m),Loss\nsplice,abc,0.1")).toThrow(/Line 2: Distance "abc" is not a number/);
    expect(() => parseOtdrText("Type,Distance(m),Loss\nsplice,10,x")).toThrow(/Loss "x" is not a number/);
    expect(() => parseOtdrText("just some text\n1 2 3")).toThrow(/No header row/);
    expect(() => parseOtdrText("Type,Distance(m)\n# nothing\n")).toThrow(/no events/);
  });

  it("warns when there is no loss column", () => {
    expect(parseOtdrText("Type,Distance(m)\nend,10").warnings.join(" ")).toMatch(/No loss column/);
  });
});
