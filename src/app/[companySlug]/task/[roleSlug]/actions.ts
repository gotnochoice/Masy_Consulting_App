"use server";

import { z } from "zod";
import { db } from "@/lib/db";
import { getOrigin } from "@/lib/url";
import { sendOpsNotification } from "@/lib/email";
import { uploadEmployeePhoto } from "@/lib/photo";

export type RoleTaskSubmitState = { error?: string; success?: boolean; name?: string };

const baseSchema = z.object({
  name: z.string().min(1, "Name is required"),
  email: z.string().email("Enter a valid email"),
});

export async function submitRoleTask(
  companySlug: string,
  roleSlug: string,
  _prevState: RoleTaskSubmitState,
  formData: FormData,
): Promise<RoleTaskSubmitState> {
  // Honeypot, same idea as the public application form.
  if (formData.get("hp_gate")) {
    return { success: true };
  }

  const role = await db.openRole.findFirst({
    where: { slug: roleSlug, clientOrg: { slug: companySlug } },
    include: { clientOrg: true, questions: { where: { formType: "TASK" }, orderBy: { order: "asc" } } },
  });
  if (!role || role.questions.length === 0) {
    return { error: "This link isn't set up yet." };
  }

  const parsed = baseSchema.safeParse({ name: formData.get("name"), email: formData.get("email") });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Please check your answers." };
  }

  const answers: { roleQuestionId: string; value: string }[] = [];
  for (const q of role.questions) {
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

  // Match against an existing applicant by email first (case-insensitive) so someone who
  // already applied through the normal form doesn't end up as a second, duplicate candidate --
  // only create a new one when nobody on file shares this email for this role.
  const existing = await db.candidate.findFirst({
    where: { openRoleId: role.id, email: { equals: parsed.data.email, mode: "insensitive" } },
    orderBy: { createdAt: "desc" },
    select: { id: true, stage: true },
  });

  const candidateId = await db.$transaction(async (tx) => {
    const candidate = existing
      ? await tx.candidate.update({
          where: { id: existing.id },
          data: {
            taskSubmittedAt: new Date(),
            // Same reasoning as the per-candidate task link: completing the task moves them
            // past "applied", but never pulls someone back from further along in the pipeline.
            stage: existing.stage === "APPLIED" ? "SCREENING" : undefined,
          },
        })
      : await tx.candidate.create({
          data: {
            openRoleId: role.id,
            name: parsed.data.name,
            email: parsed.data.email,
            source: "MASY_SOURCED",
            stage: "SCREENING",
            taskSubmittedAt: new Date(),
          },
        });

    for (const a of answers) {
      await tx.candidateAnswer.upsert({
        where: { candidateId_roleQuestionId: { candidateId: candidate.id, roleQuestionId: a.roleQuestionId } },
        create: { candidateId: candidate.id, roleQuestionId: a.roleQuestionId, value: a.value },
        update: { value: a.value },
      });
    }

    return candidate.id;
  });

  const origin = await getOrigin();
  await sendOpsNotification(
    `Task submitted: ${parsed.data.name} for ${role.title}`,
    `${parsed.data.name} (${parsed.data.email}) submitted the filtering task for ${role.title} (${role.clientOrg.name}).\n\n` +
      `View: ${origin}/ops/recruitment/${role.id}#candidate-${candidateId}`,
  );

  return { success: true, name: parsed.data.name };
}
