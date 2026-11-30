-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "discountPercent" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "discountReason" TEXT,
ADD COLUMN     "discountUntil" TIMESTAMP(3),
ADD COLUMN     "termMonths" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "LedgerEntry" ADD COLUMN     "docNumber" INTEGER,
ADD COLUMN     "vatPercent" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "SupportTicket" ADD COLUMN     "appliedAt" TIMESTAMP(3),
ADD COLUMN     "meta" JSONB;

-- CreateTable
CREATE TABLE "BillingDocCounter" (
    "organizationId" UUID NOT NULL,
    "docType" TEXT NOT NULL,
    "next" INTEGER NOT NULL,

    CONSTRAINT "BillingDocCounter_pkey" PRIMARY KEY ("organizationId","docType")
);


-- Terms: only 1, 3 or 12 months; discounts 0-100 %.
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_termMonths_check" CHECK ("termMonths" IN (1, 3, 12));
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_discountPercent_check" CHECK ("discountPercent" >= 0 AND "discountPercent" <= 100);

-- Invoice and receipt numbers (T9): one gap-free sequence per organization and type, assigned at
-- insert in the same transaction (a rolled-back entry gives its number back).
CREATE OR REPLACE FUNCTION "ledger_doc_number"() RETURNS trigger AS $$
DECLARE t text; n integer;
BEGIN
  IF NEW."docNumber" IS NOT NULL THEN RETURN NEW; END IF;
  IF NEW."kind" IN ('RENEWAL', 'FEE') THEN t := 'INV';
  ELSIF NEW."kind" = 'PAYMENT' THEN t := 'RCT';
  ELSE RETURN NEW;
  END IF;
  INSERT INTO "BillingDocCounter" ("organizationId", "docType", "next") VALUES (NEW."organizationId", t, 2)
  ON CONFLICT ("organizationId", "docType") DO UPDATE SET "next" = "BillingDocCounter"."next" + 1
  RETURNING "next" - 1 INTO n;
  NEW."docNumber" := n;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "LedgerEntry_doc_number" BEFORE INSERT ON "LedgerEntry" FOR EACH ROW EXECUTE FUNCTION "ledger_doc_number"();

-- Existing entries are numbered in the order they were made.
UPDATE "LedgerEntry" l SET "docNumber" = r.n
FROM (SELECT id, row_number() OVER (PARTITION BY "organizationId", CASE WHEN "kind" = 'PAYMENT' THEN 'RCT' ELSE 'INV' END ORDER BY id) AS n
      FROM "LedgerEntry" WHERE "kind" IN ('RENEWAL', 'FEE', 'PAYMENT')) r
WHERE l.id = r.id;
INSERT INTO "BillingDocCounter" ("organizationId", "docType", "next")
SELECT "organizationId", CASE WHEN "kind" = 'PAYMENT' THEN 'RCT' ELSE 'INV' END, max("docNumber") + 1
FROM "LedgerEntry" WHERE "docNumber" IS NOT NULL GROUP BY 1, 2
ON CONFLICT DO NOTHING;
CREATE UNIQUE INDEX "LedgerEntry_doc_number_key" ON "LedgerEntry" ("organizationId", (CASE WHEN "kind" = 'PAYMENT' THEN 'RCT' ELSE 'INV' END), "docNumber") WHERE "docNumber" IS NOT NULL;

-- VAT of past renewals, from their plan.
UPDATE "LedgerEntry" l SET "vatPercent" = p."vatPercent"
FROM "Subscription" s JOIN "BillingPlan" p ON p.id = s."planId"
WHERE l."subscriptionId" = s.id AND l."kind" = 'RENEWAL' AND l."vatPercent" IS NULL;
