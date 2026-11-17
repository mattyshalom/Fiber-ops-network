import { describe, expect, it } from "vitest";
import { parseCoordinates } from "./coordinates";

describe("parseCoordinates", () => {
  it("parses decimal latitude and longitude", () => {
    expect(parseCoordinates("6.6918, 3.5912")).toEqual({ latitude: 6.6918, longitude: 3.5912 });
    expect(parseCoordinates("6.6918 3.5912")).toEqual({ latitude: 6.6918, longitude: 3.5912 });
    expect(parseCoordinates("-33.86, 151.21")).toEqual({ latitude: -33.86, longitude: 151.21 });
  });

  it("honours hemisphere letters and order", () => {
    expect(parseCoordinates("6.69N 3.59E")).toEqual({ latitude: 6.69, longitude: 3.59 });
    expect(parseCoordinates("3.59E 6.69N")).toEqual({ latitude: 6.69, longitude: 3.59 });
    expect(parseCoordinates("33.86S 151.21W")).toEqual({ latitude: -33.86, longitude: -151.21 });
  });

  it("parses degrees, minutes and seconds", () => {
    const result = parseCoordinates("6°41'30\"N 3°35'24\"E");
    expect(result?.latitude).toBeCloseTo(6.69167, 4);
    expect(result?.longitude).toBeCloseTo(3.59, 4);
  });

  it("rejects out-of-range values and plain addresses", () => {
    expect(parseCoordinates("95, 3")).toBeNull();
    expect(parseCoordinates("6, 200")).toBeNull();
    expect(parseCoordinates("Alagbole, Ogun")).toBeNull();
    expect(parseCoordinates("12 Allen Avenue")).toBeNull();
  });
});
