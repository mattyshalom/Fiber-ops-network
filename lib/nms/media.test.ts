import { describe, expect, it } from "vitest";

describe("ONUs listed as interfaces", () => {
  it("are ONT entries, not ports; the PON port itself stays a port", async () => {
    const { classifyMedia } = await import("./media");
    expect(classifyMedia({ ifType: 1, name: "GPON01ONU16" }).media).toBe("VIRTUAL");
    expect(classifyMedia({ ifType: 1, name: "GPON01ONU11 IFB221-ADEDAMOLA-OLAYEMI" }).detail).toBe("ONT on a PON port");
    expect(classifyMedia({ ifType: 1, name: "EPON2ONU3" }).media).toBe("VIRTUAL");
    expect(classifyMedia({ ifType: 1, name: "GPON0/1" }).media).toBe("OPTICAL");
    expect(classifyMedia({ ifType: 1, name: "gpon-olt_1/1/1" }).media).toBe("OPTICAL");
  });
});
