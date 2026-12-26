"use server";

import { db } from "@/lib/db";
import { getOrigin } from "@/lib/url";
import { sendOpsNotification } from "@/lib/email";
import { uploadEmployeePhoto } from "@/lib/photo";

export type TaskSubmitState = { error?: string; success?: boolean };

export async function submitTask(
  token: string,
  _prevState: TaskSubmitState,
  formData: FormData,
): Promise<TaskSubmitState> {
  // Honeypot, same idea as the public application form.
  if (formData.get("hp_gate")) {
    return { success: true };
  }

  const candidate = await db.candidate.findUnique({
    where: { taskToken: token },
    include: {
      openRole: {
        include: { clientOrg: true, questions: { where: { formType: "TASK" }, orderBy: { order: "asc" } } },
      },
    },
  });
  if (!candidate) return { error: "This link isn't valid." };
  if (candidate.taskSubmittedAt) return { success: true };

  const answers: { roleQuestionId: string; value: string }[] = [];
  for (const q of candidate.openRole.questions) {
    let value: string;
    if (q.type === "CHECKBOXES") {
      const selected = formData.getAll(`answer_${q.id}`).filter((v): v is string => typeof v === "string");
      const invalid = selected.find((v) => !q.options.includes(v));
      if (invalid) return { error: `"${q.label}" has an invalid answer.` };
      value = selected.join(", ");
    } else if (q.type === "PHOTO") {
      const raw = formData.get(`answer_${q.id}`);
      if (raw instanceof File && raw.size > 0) {
        const result = await uploadEmployeePhoto(raw);
        if ("error" in result) return { error: `"${q.label}": ${result.error}` };
        value = result.url;
      } else {
        value = "";
      }
    } else {
      const raw = formData.get(`answer_${q.id}`);
      value = typeof raw === "string" ? raw.trim() : "";
      if (q.type === "MULTIPLE_CHOICE" && value && !q.options.includes(value)) {
        return { error: `"${q.label}" has an invalid answer.` };
      }
    }
    if (q.required && !value) return { error: `"${q.label}" is required.` };
    if (value) answers.push({ roleQuestionId: q.id, value });
  }

  await db.$transaction([
    db.candidate.update({
      where: { id: candidate.id },
      data: {
        taskSubmittedAt: new Date(),
        // Completing the filtering task means they've moved past the bare "applied" stage,
        // even if whoever sent them this link didn't move them to Screening first -- but never
        // pull someone BACK from further along (Interviewing, Offer, etc.) just because they
        // got around to submitting a task late.
        stage: candidate.stage === "APPLIED" ? "SCREENING" : undefined,
      },
    }),
    ...answers.map((a) =>
      db.candidateAnswer.upsert({
        where: { candidateId_roleQuestionId: { candidateId: candidate.id, roleQuestionId: a.roleQuestionId } },
        create: { candidateId: candidate.id, roleQuestionId: a.roleQuestionId, value: a.value },
        update: { value: a.value },
      }),
    ),
  ]);

  const origin = await getOrigin();
  await sendOpsNotification(
    `Task submitted: ${candidate.name} for ${candidate.openRole.title}`,
    `${candidate.name} submitted their filtering task for ${candidate.openRole.title} (${candidate.openRole.clientOrg.name}).\n\n` +
      `View: ${origin}/ops/recruitment/${candidate.openRoleId}#candidate-${candidate.id}`,
  );

  return { success: true };
}
