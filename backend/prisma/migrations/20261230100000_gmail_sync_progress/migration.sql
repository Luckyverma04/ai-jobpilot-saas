-- Career sites such as SuccessFactors send for many companies from one address.
DROP INDEX "RecruitmentSource_userId_senderEmail_key";

-- Never written by any released code: emails are listed by date instead.
ALTER TABLE "GmailConnection" DROP COLUMN "historyId";

ALTER TABLE "IngestionSettings" ADD COLUMN "lastDigestAt" TIMESTAMP(3);

ALTER TABLE "JobEmailReference" ADD COLUMN "detailsCheckedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "RecruitmentSource_userId_senderEmail_companyName_key" ON "RecruitmentSource"("userId", "senderEmail", "companyName");
