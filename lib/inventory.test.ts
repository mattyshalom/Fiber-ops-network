import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { formatInventoryQuantity } from "@/lib/inventory";

describe("inventory quantity formatting", () => {
  it("preserves integer zeros and trims only fractional zeros", () => {
    expect(formatInventoryQuantity(new Prisma.Decimal("100"))).toBe("100");
    expect(formatInventoryQuantity(new Prisma.Decimal("10.5"))).toBe("10.5");
    expect(formatInventoryQuantity(new Prisma.Decimal("0.120"))).toBe("0.12");
    expect(formatInventoryQuantity(new Prisma.Decimal("0.001"))).toBe("0.001");
  });
});
