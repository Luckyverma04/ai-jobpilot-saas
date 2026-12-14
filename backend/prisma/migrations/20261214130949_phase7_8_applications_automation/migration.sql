-- AlterTable
ALTER TABLE "Application" ADD COLUMN     "coverLetter" TEXT,
ADD COLUMN     "engineMode" "MatchEngineMode" NOT NULL DEFAULT 'DETERMINISTIC_FALLBACK',
ADD COLUMN     "screenshotKey" TEXT,
ADD COLUMN     "submissionMode" "SubmissionMode" NOT NULL DEFAULT 'SEARCH_ONLY',
ADD COLUMN     "tailoredSummary" TEXT;
