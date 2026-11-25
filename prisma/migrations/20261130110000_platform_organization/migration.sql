-- The platform owner's organization: only its operators reach the platform console.
ALTER TABLE "Organization" ADD COLUMN     "isPlatform" BOOLEAN NOT NULL DEFAULT false;
