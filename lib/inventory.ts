import { Prisma } from "@prisma/client";

export function formatInventoryQuantity(value: Prisma.Decimal) {
  return value.toFixed(3).replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "");
}
