-- CreateEnum
CREATE TYPE "MatchEngineMode" AS ENUM ('AI_STRUCTURED', 'DETERMINISTIC_FALLBACK');

-- AlterTable
ALTER TABLE "JobMatch" ADD COLUMN     "engineMode" "MatchEngineMode" NOT NULL DEFAULT 'DETERMINISTIC_FALLBACK',
ADD COLUMN     "inputHash" TEXT,
ADD COLUMN     "matchedSkills" TEXT[] DEFAULT ARRAY[]::TEXT[];
