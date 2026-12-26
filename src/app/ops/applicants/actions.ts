"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/rbac";
import { deleteCandidate } from "../recruitment/actions";

export async function deleteCandidateAndRedirect(candidateId: string, roleId: string) {
  await deleteCandidate(candidateId, roleId);
  redirect("/ops/applicants");
}

// Catches up anyone who completed the filtering task before a candidate's stage auto-advanced
// on submission (or whose task was marked submitted some other way) and is still sitting at
// Applied -- a one-off correction across every role at once, not an email resend: they've
// already done the task, so this only fixes the stage, nothing gets sent to them again.
export async function moveAllTaskSubmittedToScreening() {
  await requireRole("MASY_OPS");

  await db.candidate.updateMany({
    where: { taskSubmittedAt: { not: null }, stage: "APPLIED" },
    data: { stage: "SCREENING" },
  });

  revalidatePath("/ops/applicants");
  revalidatePath("/ops/recruitment");
}
