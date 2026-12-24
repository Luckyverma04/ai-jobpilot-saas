-- Phase 34A: Admin-editable plan pricing catalog
CREATE TABLE "PlanPrice" (
    "id" UUID NOT NULL,
    "planCode" VARCHAR(24) NOT NULL,
    "billingInterval" VARCHAR(24) NOT NULL,
    "amountPaise" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "updatedByAdminId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlanPrice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PlanPrice_planCode_billingInterval_key" ON "PlanPrice"("planCode", "billingInterval");

ALTER TABLE "PlanPrice" ADD CONSTRAINT "PlanPrice_updatedByAdminId_fkey" FOREIGN KEY ("updatedByAdminId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
