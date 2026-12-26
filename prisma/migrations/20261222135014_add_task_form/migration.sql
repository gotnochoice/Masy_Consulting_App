-- CreateEnum
CREATE TYPE "QuestionFormType" AS ENUM ('APPLICATION', 'TASK');

-- AlterTable
ALTER TABLE "Candidate" ADD COLUMN     "taskInviteSentAt" TIMESTAMP(3),
ADD COLUMN     "taskSubmittedAt" TIMESTAMP(3),
ADD COLUMN     "taskToken" TEXT;

-- AlterTable
ALTER TABLE "QuestionSection" ADD COLUMN     "formType" "QuestionFormType" NOT NULL DEFAULT 'APPLICATION';

-- AlterTable
ALTER TABLE "RoleQuestion" ADD COLUMN     "formType" "QuestionFormType" NOT NULL DEFAULT 'APPLICATION';

-- CreateIndex
CREATE UNIQUE INDEX "Candidate_taskToken_key" ON "Candidate"("taskToken");

