-- P5 slice 4: per-project ROI forecast assumptions (nullable; null = defaults).
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "roiAssumptions" JSONB;
