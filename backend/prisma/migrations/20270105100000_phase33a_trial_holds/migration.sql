-- CreateTable
CREATE TABLE "TrialCreditHold" (
    "userId" UUID NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrialCreditHold_pkey" PRIMARY KEY ("userId","idempotencyKey")
);

-- AddForeignKey
ALTER TABLE "TrialCreditHold" ADD CONSTRAINT "TrialCreditHold_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
