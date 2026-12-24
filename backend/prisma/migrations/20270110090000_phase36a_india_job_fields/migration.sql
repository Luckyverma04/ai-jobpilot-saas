-- Phase 36A: India job fields and preferences
ALTER TABLE "JobPreference"
  ADD COLUMN "minCtcLpa" INTEGER,
  ADD COLUMN "noticePeriodDays" INTEGER,
  ADD COLUMN "fresherOnly" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Job"
  ADD COLUMN "noticePeriodDays" INTEGER,
  ADD COLUMN "fresherFriendly" BOOLEAN,
  ADD COLUMN "campusDrive" BOOLEAN;

CREATE INDEX "Job_noticePeriodDays_idx" ON "Job"("noticePeriodDays");
CREATE INDEX "Job_fresherFriendly_idx" ON "Job"("fresherFriendly");
CREATE INDEX "Job_campusDrive_idx" ON "Job"("campusDrive");
CREATE INDEX "Job_salaryMinInrYearly_salaryMaxInrYearly_idx" ON "Job"("salaryMinInrYearly", "salaryMaxInrYearly");
