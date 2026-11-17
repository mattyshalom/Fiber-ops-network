import { PrismaClient } from "@prisma/client";
import { mergeTopLevelProperties } from "../lib/properties-merge";
import { toJson } from "../lib/json";
import { normalizeClosureProfile, CLOSURE_INSPECTION_CADENCE_DAYS } from "../lib/closure";
import { defaultChecklistInstance, POP_SITE_TYPES } from "../lib/pop";

const prisma = new PrismaClient();

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

async function main() {
  let popUpdated = 0, popSkipped = 0, closureUpdated = 0, closureSkipped = 0;

  const pops = await prisma.asset.findMany({ where: { type: "POP" } });
  for (const asset of pops) {
    const props = isPlainObject(asset.properties) ? asset.properties : {};
    const existingPop = isPlainObject(props.pop) ? props.pop : {};
    const needsReview = !existingPop.siteType;
    const siteType = (POP_SITE_TYPES as readonly unknown[]).includes(existingPop.siteType) ? existingPop.siteType : "SECONDARY_POP";
    const checklist = Array.isArray(existingPop.checklist) && existingPop.checklist.length ? existingPop.checklist : defaultChecklistInstance();
    const popProfile = {
      siteCode: existingPop.siteCode ?? asset.code,
      siteName: existingPop.siteName ?? asset.name,
      needsReview: existingPop.needsReview ?? needsReview,
      checklistTemplateId: existingPop.checklistTemplateId ?? "default",
      checklistTemplateVersion: existingPop.checklistTemplateVersion ?? 1,
      capacity: isPlainObject(existingPop.capacity) ? existingPop.capacity : {},
      ...existingPop,
      siteType, // enforce confirmed default/mapping
      checklist,
    };
    const merged = mergeTopLevelProperties(props, { pop: popProfile });
    if (JSON.stringify(merged) === JSON.stringify(props)) { popSkipped++; continue; }
    await prisma.asset.update({ where: { id: asset.id }, data: { properties: toJson(merged) } });
    popUpdated++;
  }

  const closures = await prisma.asset.findMany({ where: { type: "CLOSURE" } });
  for (const asset of closures) {
    const props = isPlainObject(asset.properties) ? asset.properties : {};
    const normalized = normalizeClosureProfile(isPlainObject(props.closure) ? props.closure : {});
    const merged = mergeTopLevelProperties(props, { closure: normalized });
    if (JSON.stringify(merged) === JSON.stringify(props)) { closureSkipped++; continue; }
    await prisma.asset.update({ where: { id: asset.id }, data: { properties: toJson(merged) } });
    closureUpdated++;
  }

  console.log(JSON.stringify({ popUpdated, popSkipped, closureUpdated, closureSkipped }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(async () => { await prisma.$disconnect(); });
