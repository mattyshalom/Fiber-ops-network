import type { Prisma } from "@prisma/client";

/**
 * Hand a plain value to a Prisma Json column. Prisma serializes it with
 * JSON.stringify (Dates become ISO strings), exactly as before; this only
 * replaces scattered `as any` casts with one typed, documented one.
 */
export function toJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}
