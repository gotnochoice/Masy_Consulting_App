"use server";

import { z } from "zod";
import { randomBytes } from "crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import type { QuestionFormType } from "@/generated/prisma/client";
import { requireRole } from "@/lib/rbac";
import { uniqueRoleSlug } from "@/lib/slug";
import { generateShortCode } from "@/lib/short-code";
import { suggestRoleQuestions, rankCandidates, draftJobDescription, draftRoleFromWorkReq, type SuggestedQuestion, type RoleDraft } from "@/lib/ai";
import {
  sendRejectionEmailCore,
  sendInterviewInviteEmailCore,
  sendOfferEmailCore,
  sendTaskInviteEmailCore,
  autoSendStageEmail,
} from "@/lib/candidate-emails";
import { DEFAULT_ONBOARDING_TASKS, ONBOARDING_STEP_ORDER } from "@/lib/onboarding";

const ROLE_STAGES = ["SOURCING", "INTERVIEWING", "OFFER", "FILLED"] as const;
const CANDIDATE_STAGES = ["APPLIED", "SCREENING", "INTERVIEWING", "OFFER", "HIRED", "REJECTED"] as const;
const QUESTION_TYPES = ["SHORT_TEXT", "LONG_TEXT", "LINK", "MULTIPLE_CHOICE", "CHECKBOXES", "PHOTO"] as const;

const createRoleSchema = z.object({
  clientOrgId: z.string().min(1, "Company is required"),
  title: z.string().min(1, "Role title is required"),
  mode: z.enum(["FORMAL", "INFORMAL"]).default("FORMAL"),
});

export async function createRole(formData: FormData) {
  const session = await requireRole("MASY_OPS");

  const parsed = createRoleSchema.safeParse({
    clientOrgId: formData.get("clientOrgId"),
    title: formData.get("title"),
    mode: formData.get("mode") || undefined,
  });
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid role data");
  }

  const role = await db.openRole.create({
    data: { ...parsed.data, slug: await uniqueRoleSlug(parsed.data.title, parsed.data.clientOrgId) },
  });

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "role.create",
      targetType: "OpenRole",
      targetId: role.id,
    },
  });

  revalidatePath("/ops/recruitment");
}

export async function deleteRole(roleId: string) {
  const session = await requireRole("MASY_OPS");

  await db.$transaction([
    db.candidate.deleteMany({ where: { openRoleId: roleId } }),
    db.openRole.delete({ where: { id: roleId } }),
  ]);

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "role.delete",
      targetType: "OpenRole",
      targetId: roleId,
    },
  });

  revalidatePath("/ops/recruitment");
}

const ROLE_LIST_ORDER = [
  { displayOrder: "asc" as const },
  { clientOrg: { name: "asc" as const } },
  { createdAt: "desc" as const },
];

export async function moveRole(roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const direction = formData.get("direction");
  if (direction !== "up" && direction !== "down") throw new Error("Invalid direction");

  const roles = await db.openRole.findMany({ orderBy: ROLE_LIST_ORDER, select: { id: true } });
  const index = roles.findIndex((r) => r.id === roleId);
  const swapIndex = direction === "up" ? index - 1 : index + 1;
  if (index === -1 || swapIndex < 0 || swapIndex >= roles.length) return;

  // Swap the two positions, then rewrite everyone's displayOrder to their index in
  // the resulting list. This assigns real, distinct values the first time it's used
  // (when every role still shares the default 0) and just as correctly re-sequences
  // an already-ordered list on every move after that.
  const order = roles.map((r) => r.id);
  [order[index], order[swapIndex]] = [order[swapIndex], order[index]];

  await db.$transaction(order.map((id, i) => db.openRole.update({ where: { id }, data: { displayOrder: i } })));

  revalidatePath("/ops/recruitment");
  revalidatePath("/careers");
}

export async function cloneRole(roleId: string) {
  const session = await requireRole("MASY_OPS");

  const source = await db.openRole.findUnique({
    where: { id: roleId },
    include: {
      questionSections: { orderBy: { order: "asc" } },
      questions: { orderBy: { order: "asc" } },
    },
  });
  if (!source) throw new Error("Role not found");

  const newTitle = `${source.title} (Copy)`;
  const newSlug = await uniqueRoleSlug(newTitle, source.clientOrgId);
  const newRoleId = await db.$transaction(async (tx) => {
    const newRole = await tx.openRole.create({
      data: {
        clientOrgId: source.clientOrgId,
        title: newTitle,
        slug: newSlug,
        description: source.description,
        location: source.location,
        acceptingApplications: true,
        askYearsExperience: source.askYearsExperience,
        askExpectedPay: source.askExpectedPay,
        askHowHeard: source.askHowHeard,
        askResumeLink: source.askResumeLink,
        askApplicantLocation: source.askApplicantLocation,
      },
    });

    const sectionIdMap = new Map<string, string>();
    for (const section of source.questionSections) {
      const newSection = await tx.questionSection.create({
        data: { openRoleId: newRole.id, formType: section.formType, title: section.title, order: section.order },
      });
      sectionIdMap.set(section.id, newSection.id);
    }

    for (const question of source.questions) {
      await tx.roleQuestion.create({
        data: {
          openRoleId: newRole.id,
          formType: question.formType,
          sectionId: question.sectionId ? (sectionIdMap.get(question.sectionId) ?? null) : null,
          label: question.label,
          type: question.type,
          options: question.options,
          required: question.required,
          order: question.order,
        },
      });
    }

    return newRole.id;
  });

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "role.clone",
      targetType: "OpenRole",
      targetId: newRoleId,
    },
  });

  revalidatePath("/ops/recruitment");
  redirect(`/ops/recruitment/${newRoleId}`);
}

export async function updateRoleStage(roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const stage = z.enum(ROLE_STAGES).safeParse(formData.get("stage"));
  if (!stage.success) throw new Error("Invalid stage");

  await db.openRole.update({ where: { id: roleId }, data: { stage: stage.data } });

  revalidatePath(`/ops/recruitment/${roleId}`);
  revalidatePath("/ops/recruitment");
}

export async function toggleAcceptingApplications(roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const accepting = formData.get("acceptingApplications") === "true";
  await db.openRole.update({ where: { id: roleId }, data: { acceptingApplications: accepting } });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

const updateDescriptionSchema = z.object({
  description: z.string().optional(),
});

export async function updateRoleDescription(roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const parsed = updateDescriptionSchema.safeParse({ description: formData.get("description") || undefined });
  if (!parsed.success) throw new Error("Invalid description");

  await db.openRole.update({ where: { id: roleId }, data: { description: parsed.data.description } });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

export type DraftDescriptionResult = { description: string } | { error: string };

export async function draftRoleDescription(roleId: string, brief: string): Promise<DraftDescriptionResult> {
  await requireRole("MASY_OPS");

  if (!brief.trim()) return { error: "Tell it a bit about the role first." };

  const role = await db.openRole.findUnique({ where: { id: roleId }, select: { title: true } });
  if (!role) return { error: "Role not found" };

  try {
    const description = await draftJobDescription(role.title, brief);
    return { description };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Something went wrong drafting the description." };
  }
}

export type RoleDraftResult = RoleDraft | { error: string };

// The combined "work req in, description + questions out" path -- one Claude call instead of
// drafting the description, saving it, then separately generating questions off of it.
export async function draftRoleFromBrief(roleId: string, workReq: string): Promise<RoleDraftResult> {
  await requireRole("MASY_OPS");

  if (!workReq.trim()) return { error: "Paste the work req first." };

  const role = await db.openRole.findUnique({ where: { id: roleId }, select: { title: true } });
  if (!role) return { error: "Role not found" };

  try {
    return await draftRoleFromWorkReq(role.title, workReq);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Something went wrong drafting the role." };
  }
}

const updateLocationSchema = z.object({
  location: z.string().optional(),
});

export async function updateRoleLocation(roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const parsed = updateLocationSchema.safeParse({ location: formData.get("location") || undefined });
  if (!parsed.success) throw new Error("Invalid location");

  await db.openRole.update({ where: { id: roleId }, data: { location: parsed.data.location } });

  revalidatePath(`/ops/recruitment/${roleId}`);
  revalidatePath("/ops/recruitment");
}

export async function updateRoleMode(roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const mode = z.enum(["FORMAL", "INFORMAL"]).safeParse(formData.get("mode"));
  if (!mode.success) throw new Error("Invalid recruitment type");

  await db.openRole.update({ where: { id: roleId }, data: { mode: mode.data } });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

export async function updateRoleWorkSampleLabel(roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const workSampleLabel = (formData.get("workSampleLabel") as string | null)?.trim() || null;

  await db.openRole.update({ where: { id: roleId }, data: { workSampleLabel } });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

const updateSchedulingLinkSchema = z.object({
  schedulingLink: z.string().url("Must be a valid URL").optional().or(z.literal("")),
});

export async function updateRoleSchedulingLink(roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const parsed = updateSchedulingLinkSchema.safeParse({ schedulingLink: formData.get("schedulingLink") || undefined });
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid link");

  await db.openRole.update({
    where: { id: roleId },
    data: { schedulingLink: parsed.data.schedulingLink || null },
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

export async function updateRoleCustomInterviewMessage(roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const customInterviewMessage = (formData.get("customInterviewMessage") as string | null)?.trim() || null;

  await db.openRole.update({
    where: { id: roleId },
    data: { customInterviewMessage },
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

export async function updateRoleCustomOfferMessage(roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const customOfferMessage = (formData.get("customOfferMessage") as string | null)?.trim() || null;

  await db.openRole.update({
    where: { id: roleId },
    data: { customOfferMessage },
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

const updateTitleSchema = z.object({
  title: z.string().min(1, "Role title is required"),
});

export async function updateRoleTitle(roleId: string, formData: FormData) {
  const session = await requireRole("MASY_OPS");

  const parsed = updateTitleSchema.safeParse({ title: formData.get("title") });
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid role title");

  await db.openRole.update({ where: { id: roleId }, data: { title: parsed.data.title } });

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "role.update_title",
      targetType: "OpenRole",
      targetId: roleId,
    },
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
  revalidatePath("/ops/recruitment");
}

export async function getShortLink(roleId: string) {
  const session = await requireRole("MASY_OPS");

  const role = await db.openRole.findUnique({ where: { id: roleId }, select: { shortCode: true } });
  if (!role) throw new Error("Role not found");

  if (!role.shortCode) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generateShortCode();
      try {
        await db.openRole.update({ where: { id: roleId }, data: { shortCode: code } });
        break;
      } catch (err) {
        if (attempt === 4) throw err;
      }
    }

    await db.auditLog.create({
      data: {
        actorId: session.user.id,
        action: "role.generate_short_link",
        targetType: "OpenRole",
        targetId: roleId,
      },
    });
  }

  revalidatePath(`/ops/recruitment/${roleId}`);
}

export async function enableGoogleFormIntake(roleId: string) {
  const session = await requireRole("MASY_OPS");

  await db.openRole.update({ where: { id: roleId }, data: { googleFormWebhookToken: randomBytes(24).toString("hex") } });

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "role.enable_google_form_intake",
      targetType: "OpenRole",
      targetId: roleId,
    },
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

const updateGoogleFormPublicUrlSchema = z.object({
  googleFormPublicUrl: z.string().url("Must be a valid URL").optional().or(z.literal("")),
});

export async function updateRoleGoogleFormPublicUrl(roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const parsed = updateGoogleFormPublicUrlSchema.safeParse({
    googleFormPublicUrl: formData.get("googleFormPublicUrl") || undefined,
  });
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid link");

  await db.openRole.update({
    where: { id: roleId },
    data: { googleFormPublicUrl: parsed.data.googleFormPublicUrl || null },
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

export async function disableGoogleFormIntake(roleId: string) {
  const session = await requireRole("MASY_OPS");

  await db.openRole.update({ where: { id: roleId }, data: { googleFormWebhookToken: null } });

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "role.disable_google_form_intake",
      targetType: "OpenRole",
      targetId: roleId,
    },
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

export async function regenerateRoleSlug(roleId: string) {
  const session = await requireRole("MASY_OPS");

  const role = await db.openRole.findUnique({ where: { id: roleId }, select: { title: true, clientOrgId: true } });
  if (!role) throw new Error("Role not found");

  await db.openRole.update({
    where: { id: roleId },
    data: { slug: await uniqueRoleSlug(role.title, role.clientOrgId) },
  });

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "role.regenerate_slug",
      targetType: "OpenRole",
      targetId: roleId,
    },
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
  revalidatePath("/ops/recruitment");
}

const updateCompanySchema = z.object({
  clientOrgId: z.string().min(1, "Company is required"),
});

export async function updateRoleCompany(roleId: string, formData: FormData) {
  const session = await requireRole("MASY_OPS");

  const parsed = updateCompanySchema.safeParse({ clientOrgId: formData.get("clientOrgId") });
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid company");

  const role = await db.openRole.findUnique({ where: { id: roleId }, select: { title: true } });
  if (!role) throw new Error("Role not found");

  await db.openRole.update({
    where: { id: roleId },
    data: {
      clientOrgId: parsed.data.clientOrgId,
      slug: await uniqueRoleSlug(role.title, parsed.data.clientOrgId),
    },
  });

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "role.update_company",
      targetType: "OpenRole",
      targetId: roleId,
    },
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
  revalidatePath("/ops/recruitment");
}

export async function updateRoleDefaultFields(roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  await db.openRole.update({
    where: { id: roleId },
    data: {
      askYearsExperience: formData.get("askYearsExperience") === "on",
      askExpectedPay: formData.get("askExpectedPay") === "on",
      askHowHeard: formData.get("askHowHeard") === "on",
      askResumeLink: formData.get("askResumeLink") === "on",
      askApplicantLocation: formData.get("askApplicantLocation") === "on",
    },
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

const addQuestionSchema = z.object({
  label: z.string().min(1, "Question is required"),
  type: z.enum(QUESTION_TYPES),
  required: z.boolean(),
  options: z.string().optional(),
  sectionId: z.string().optional(),
});

function parseOptions(type: (typeof QUESTION_TYPES)[number], raw: string | undefined) {
  if (type !== "MULTIPLE_CHOICE" && type !== "CHECKBOXES") return [];
  return (raw ?? "")
    .split("\n")
    .map((o) => o.trim())
    .filter(Boolean);
}

// Application questions and the post-application "task" questions share these two tables,
// tagged by formType, so sibling lookups (ordering, "next order") must always be scoped to
// the same formType -- otherwise the two question sets would interleave each other's order.
async function nextQuestionOrder(roleId: string, formType: QuestionFormType) {
  const last = await db.roleQuestion.findFirst({
    where: { openRoleId: roleId, formType },
    orderBy: { order: "desc" },
    select: { order: true },
  });
  return (last?.order ?? -1) + 1;
}

export async function addQuestion(roleId: string, formType: QuestionFormType, formData: FormData) {
  await requireRole("MASY_OPS");

  const parsed = addQuestionSchema.safeParse({
    label: formData.get("label"),
    type: formData.get("type"),
    required: formData.get("required") === "on",
    options: formData.get("options") || undefined,
    sectionId: formData.get("sectionId") || undefined,
  });
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid question");
  }

  await db.roleQuestion.create({
    data: {
      openRoleId: roleId,
      formType,
      label: parsed.data.label,
      type: parsed.data.type,
      required: parsed.data.required,
      options: parseOptions(parsed.data.type, parsed.data.options),
      sectionId: parsed.data.sectionId || null,
      order: await nextQuestionOrder(roleId, formType),
    },
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

export async function updateQuestion(questionId: string, roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const parsed = addQuestionSchema.safeParse({
    label: formData.get("label"),
    type: formData.get("type"),
    required: formData.get("required") === "on",
    options: formData.get("options") || undefined,
    sectionId: formData.get("sectionId") || undefined,
  });
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid question");
  }

  await db.roleQuestion.update({
    where: { id: questionId },
    data: {
      label: parsed.data.label,
      type: parsed.data.type,
      required: parsed.data.required,
      options: parseOptions(parsed.data.type, parsed.data.options),
      sectionId: parsed.data.sectionId || null,
    },
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

export async function deleteQuestion(questionId: string, roleId: string) {
  await requireRole("MASY_OPS");

  await db.roleQuestion.delete({ where: { id: questionId } });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

export async function moveQuestionToSection(questionId: string, roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const sectionId = formData.get("sectionId");
  await db.roleQuestion.update({
    where: { id: questionId },
    data: { sectionId: typeof sectionId === "string" && sectionId ? sectionId : null },
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

export async function moveQuestion(questionId: string, roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const direction = formData.get("direction");
  if (direction !== "up" && direction !== "down") throw new Error("Invalid direction");

  const moving = await db.roleQuestion.findUnique({ where: { id: questionId }, select: { sectionId: true, formType: true } });
  if (!moving) return;

  const siblings = await db.roleQuestion.findMany({
    where: { openRoleId: roleId, sectionId: moving.sectionId, formType: moving.formType },
    orderBy: { order: "asc" },
    select: { id: true, order: true },
  });
  const index = siblings.findIndex((q) => q.id === questionId);
  const swapIndex = direction === "up" ? index - 1 : index + 1;
  if (index === -1 || swapIndex < 0 || swapIndex >= siblings.length) return;

  const current = siblings[index];
  const swapWith = siblings[swapIndex];

  await db.$transaction([
    db.roleQuestion.update({ where: { id: current.id }, data: { order: swapWith.order } }),
    db.roleQuestion.update({ where: { id: swapWith.id }, data: { order: current.order } }),
  ]);

  revalidatePath(`/ops/recruitment/${roleId}`);
}

const sectionTitleSchema = z.object({
  title: z.string().min(1, "Section title is required"),
});

async function nextSectionOrder(roleId: string, formType: QuestionFormType) {
  const last = await db.questionSection.findFirst({
    where: { openRoleId: roleId, formType },
    orderBy: { order: "desc" },
    select: { order: true },
  });
  return (last?.order ?? -1) + 1;
}

export async function createQuestionSection(roleId: string, formType: QuestionFormType, formData: FormData) {
  await requireRole("MASY_OPS");

  const parsed = sectionTitleSchema.safeParse({ title: formData.get("title") });
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid section");
  }

  await db.questionSection.create({
    data: {
      openRoleId: roleId,
      formType,
      title: parsed.data.title,
      order: await nextSectionOrder(roleId, formType),
    },
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

export async function renameQuestionSection(sectionId: string, roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const parsed = sectionTitleSchema.safeParse({ title: formData.get("title") });
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid section");
  }

  await db.questionSection.update({ where: { id: sectionId }, data: { title: parsed.data.title } });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

export async function deleteQuestionSection(sectionId: string, roleId: string) {
  await requireRole("MASY_OPS");

  // Questions in this section fall back to ungrouped (sectionId set to null via the DB's
  // onDelete: SetNull), they are not deleted along with the section.
  await db.questionSection.delete({ where: { id: sectionId } });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

export async function moveQuestionSection(sectionId: string, roleId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const direction = formData.get("direction");
  if (direction !== "up" && direction !== "down") throw new Error("Invalid direction");

  const moving = await db.questionSection.findUnique({ where: { id: sectionId }, select: { formType: true } });
  if (!moving) return;

  const sections = await db.questionSection.findMany({
    where: { openRoleId: roleId, formType: moving.formType },
    orderBy: { order: "asc" },
    select: { id: true, order: true },
  });
  const index = sections.findIndex((s) => s.id === sectionId);
  const swapIndex = direction === "up" ? index - 1 : index + 1;
  if (index === -1 || swapIndex < 0 || swapIndex >= sections.length) return;

  const current = sections[index];
  const swapWith = sections[swapIndex];

  await db.$transaction([
    db.questionSection.update({ where: { id: current.id }, data: { order: swapWith.order } }),
    db.questionSection.update({ where: { id: swapWith.id }, data: { order: current.order } }),
  ]);

  revalidatePath(`/ops/recruitment/${roleId}`);
}

export type SuggestQuestionsState = { suggestions: SuggestedQuestion[] } | { error: string } | undefined;

// useActionState requires this exact (state, formData) signature, even though neither is read here.
export async function suggestQuestionsForRole(
  roleId: string,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  prevState: SuggestQuestionsState,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  formData: FormData,
): Promise<SuggestQuestionsState> {
  await requireRole("MASY_OPS");

  const role = await db.openRole.findUnique({ where: { id: roleId } });
  if (!role) return { error: "Role not found" };

  try {
    const suggestions = await suggestRoleQuestions(role.title, role.description);
    if (suggestions.length === 0) {
      return { error: "Couldn't generate suggestions. Try adding a role description first." };
    }
    return { suggestions };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Something went wrong generating suggestions." };
  }
}

const suggestedQuestionsSchema = z.array(
  z.object({
    label: z.string().min(1),
    type: z.enum(QUESTION_TYPES),
    required: z.boolean(),
  }),
);

export async function addSuggestedQuestions(roleId: string, questions: SuggestedQuestion[]) {
  await requireRole("MASY_OPS");

  const parsed = suggestedQuestionsSchema.safeParse(questions);
  if (!parsed.success || parsed.data.length === 0) return;

  const start = await nextQuestionOrder(roleId, "APPLICATION");

  await db.roleQuestion.createMany({
    data: parsed.data.map((q, i) => ({
      openRoleId: roleId,
      label: q.label,
      type: q.type,
      required: q.required,
      order: start + i,
    })),
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

const addCandidateSchema = z.object({
  name: z.string().min(1, "Candidate name is required"),
  email: z.string().email("Enter a valid email").optional().or(z.literal("")),
  phone: z.string().optional(),
  yearsExperience: z.string().optional(),
  location: z.string().optional(),
  notes: z.string().optional(),
});

export async function addCandidate(roleId: string, formData: FormData) {
  const session = await requireRole("MASY_OPS");

  const parsed = addCandidateSchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email") || "",
    phone: formData.get("phone") || undefined,
    yearsExperience: formData.get("yearsExperience") || undefined,
    location: formData.get("location") || undefined,
    notes: formData.get("notes") || undefined,
  });
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid candidate data");
  }

  const candidate = await db.candidate.create({
    data: {
      openRoleId: roleId,
      name: parsed.data.name,
      email: parsed.data.email || undefined,
      phone: parsed.data.phone,
      yearsExperience: parsed.data.yearsExperience,
      location: parsed.data.location,
      notes: parsed.data.notes,
      source: "MASY_SOURCED",
      stage: "APPLIED",
    },
  });

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "candidate.create",
      targetType: "Candidate",
      targetId: candidate.id,
    },
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

export async function updateCandidateStage(candidateId: string, roleId: string, formData: FormData) {
  const session = await requireRole("MASY_OPS");

  const stage = z.enum(CANDIDATE_STAGES).safeParse(formData.get("stage"));
  if (!stage.success) throw new Error("Invalid stage");

  const before = await db.candidate.findUnique({
    where: { id: candidateId },
    select: {
      email: true,
      rejectionEmailSentAt: true,
      interviewInviteSentAt: true,
      offerEmailSentAt: true,
      taskInviteSentAt: true,
    },
  });

  await db.candidate.update({ where: { id: candidateId }, data: { stage: stage.data } });
  await autoSendStageEmail(candidateId, session.user.id, stage.data, before ?? null);

  revalidatePath(`/ops/recruitment/${roleId}`);
  revalidatePath("/ops/applicants");
  revalidatePath(`/ops/applicants/${candidateId}`);
}

// For when Ops wants everyone who's applied to try the filtering task, not just whoever they
// get around to clicking into one at a time -- same per-candidate logic as updateCandidateStage
// above (so the auto-send-once-ever guard still applies), just looped over everyone still "Applied".
export async function moveAllAppliedToScreening(roleId: string) {
  const session = await requireRole("MASY_OPS");

  const candidates = await db.candidate.findMany({
    where: { openRoleId: roleId, stage: "APPLIED" },
    select: {
      id: true,
      email: true,
      rejectionEmailSentAt: true,
      interviewInviteSentAt: true,
      offerEmailSentAt: true,
      taskInviteSentAt: true,
    },
  });
  if (candidates.length === 0) return;

  await db.candidate.updateMany({
    where: { id: { in: candidates.map((c) => c.id) } },
    data: { stage: "SCREENING" },
  });

  for (const candidate of candidates) {
    await autoSendStageEmail(candidate.id, session.user.id, "SCREENING", candidate);
  }

  revalidatePath(`/ops/recruitment/${roleId}`);
  revalidatePath("/ops/applicants");
}

export async function deleteCandidate(candidateId: string, roleId: string) {
  await requireRole("MASY_OPS");

  await db.candidate.delete({ where: { id: candidateId } });

  revalidatePath(`/ops/recruitment/${roleId}`);
  revalidatePath("/ops/applicants");
}

export async function clearAllCandidates(roleId: string) {
  await requireRole("MASY_OPS");

  await db.candidate.deleteMany({ where: { openRoleId: roleId } });

  revalidatePath(`/ops/recruitment/${roleId}`);
}

// Finds candidates that share the same email (or phone, when there's no email) within a
// role and deletes every one but the earliest -- this is what a Google Form backfill
// (`importExistingResponses`) accidentally run more than once produces, since each run
// re-posts every historical response again with nothing to stop it being re-created.
export async function removeDuplicateCandidates(roleId: string) {
  await requireRole("MASY_OPS");

  // Scoped to GOOGLE_FORM only -- this exists to clean up the specific mess a re-run
  // "import existing responses" backfill makes. A candidate who applied directly through
  // the site's own apply form (or was sourced by Masy) must never be touched here, even if
  // they happen to share an email/phone with a Google Form entry -- that's two separate,
  // deliberate applications, not backfill noise, and this action has no business deleting one.
  const candidates = await db.candidate.findMany({
    where: { openRoleId: roleId, source: "GOOGLE_FORM" },
    select: { id: true, email: true, phone: true, createdAt: true, convertedEmployeeId: true },
    orderBy: { createdAt: "asc" },
  });

  // Group by email (or phone, when there's no email). Within a group, a candidate already
  // converted to an employee record is always kept, regardless of creation order -- deleting
  // it wouldn't touch the employee record itself, but it would wipe its application history.
  const groups = new Map<string, typeof candidates>();
  for (const c of candidates) {
    const key = c.email?.trim().toLowerCase() || c.phone?.trim() || null;
    if (!key) continue;
    const group = groups.get(key);
    if (group) group.push(c);
    else groups.set(key, [c]);
  }

  const toDelete: string[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const keep = group.find((c) => c.convertedEmployeeId) ?? group[0];
    for (const c of group) {
      if (c.id !== keep.id) toDelete.push(c.id);
    }
  }

  if (toDelete.length > 0) {
    await db.candidate.deleteMany({ where: { id: { in: toDelete } } });
  }

  revalidatePath(`/ops/recruitment/${roleId}`);
  revalidatePath("/ops/applicants");
}

export type RankCandidatesState = { ranked: number; remaining: number } | { error: string } | undefined;

const RANK_BATCH_SIZE = 20;

// Scores up to one batch of not-yet-scored Applied candidates at a time (keeps each call
// well within a serverless function's execution time, rather than one huge request for a
// large backlog). The returned `remaining` count tells the UI whether to offer "rank more."
export async function rankUnscoredCandidates(
  roleId: string,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  prevState: RankCandidatesState,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  formData: FormData,
): Promise<RankCandidatesState> {
  await requireRole("MASY_OPS");

  const role = await db.openRole.findUnique({ where: { id: roleId }, select: { title: true, description: true } });
  if (!role) return { error: "Role not found" };

  const unscored = await db.candidate.findMany({
    where: { openRoleId: roleId, stage: "APPLIED", aiScore: null },
    select: {
      id: true,
      name: true,
      yearsExperience: true,
      location: true,
      expectedPay: true,
      answers: { include: { roleQuestion: true } },
      generalAnswers: { include: { generalQuestion: true } },
    },
    orderBy: { createdAt: "asc" },
    take: RANK_BATCH_SIZE,
  });

  if (unscored.length === 0) return { ranked: 0, remaining: 0 };

  try {
    const rankings = await rankCandidates(
      { title: role.title, description: role.description },
      unscored.map((c) => ({
        id: c.id,
        name: c.name,
        yearsExperience: c.yearsExperience,
        location: c.location,
        expectedPay: c.expectedPay,
        answers: [
          ...c.generalAnswers.map((a) => ({ label: a.generalQuestion.label, value: a.value })),
          ...c.answers
            .filter((a) => a.roleQuestion.type !== "PHOTO")
            .map((a) => ({ label: a.roleQuestion.label, value: a.value })),
        ],
      })),
    );

    if (rankings.length > 0) {
      await db.$transaction(
        rankings.map((r) =>
          db.candidate.update({ where: { id: r.candidateId }, data: { aiScore: r.score, aiRationale: r.rationale } }),
        ),
      );
    }

    const remaining = await db.candidate.count({ where: { openRoleId: roleId, stage: "APPLIED", aiScore: null } });
    revalidatePath(`/ops/recruitment/${roleId}`);
    return { ranked: rankings.length, remaining };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Something went wrong ranking candidates." };
  }
}

export type ConvertToEmployeeState = { employeeId: string } | { error: string } | undefined;

const convertToEmployeeSchema = z.object({
  startDate: z.string().min(1, "Start date is required"),
  roleTitle: z.string().min(1, "Role title is required"),
  email: z.string().email("Valid email required"),
  phone: z.string().optional(),
  address: z.string().optional(),
});

export async function convertCandidateToEmployee(
  candidateId: string,
  roleId: string,
  _prevState: ConvertToEmployeeState,
  formData: FormData,
): Promise<ConvertToEmployeeState> {
  const session = await requireRole("MASY_OPS");

  const candidate = await db.candidate.findUnique({
    where: { id: candidateId },
    include: { openRole: true },
  });
  if (!candidate) return { error: "Candidate not found" };
  if (candidate.stage !== "HIRED") return { error: "Only hired candidates can be converted to an employee" };
  if (candidate.convertedEmployeeId) return { error: "Already converted to an employee" };

  const parsed = convertToEmployeeSchema.safeParse({
    startDate: formData.get("startDate"),
    roleTitle: formData.get("roleTitle"),
    email: formData.get("email"),
    phone: formData.get("phone") || undefined,
    address: formData.get("address") || undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid details" };
  }

  const existingUser = await db.user.findUnique({ where: { email: parsed.data.email } });
  if (existingUser) return { error: "That email already has a login on the platform. Use a different email." };

  const employee = await db.$transaction(async (tx) => {
    const created = await tx.employee.create({
      data: {
        clientOrgId: candidate.openRole.clientOrgId,
        name: candidate.name,
        roleTitle: parsed.data.roleTitle,
        email: parsed.data.email,
        phone: parsed.data.phone ?? null,
        address: parsed.data.address ?? null,
        startDate: new Date(parsed.data.startDate),
      },
    });

    await tx.onboardingTask.createMany({
      data: DEFAULT_ONBOARDING_TASKS.map((label) => ({ employeeId: created.id, label })),
    });
    await tx.onboardingProcess.create({
      data: {
        employeeId: created.id,
        commencementDate: created.startDate,
        steps: { create: ONBOARDING_STEP_ORDER.map((stepType) => ({ stepType })) },
      },
    });

    await tx.candidate.update({
      where: { id: candidateId },
      data: { convertedEmployeeId: created.id, convertedAt: new Date() },
    });

    return created;
  });

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "candidate.convert_to_employee",
      targetType: "Employee",
      targetId: employee.id,
    },
  });

  revalidatePath(`/ops/recruitment/${roleId}`);
  revalidatePath("/ops/employees");

  return { employeeId: employee.id };
}

export async function sendCandidateRejectionEmail(candidateId: string, roleId: string) {
  const session = await requireRole("MASY_OPS");
  await sendRejectionEmailCore(candidateId, session.user.id);
  revalidatePath(`/ops/recruitment/${roleId}`);
  revalidatePath(`/ops/applicants/${candidateId}`);
}

export async function sendCandidateInterviewInviteEmail(candidateId: string, roleId: string) {
  const session = await requireRole("MASY_OPS");
  await sendInterviewInviteEmailCore(candidateId, session.user.id);
  revalidatePath(`/ops/recruitment/${roleId}`);
  revalidatePath(`/ops/applicants/${candidateId}`);
}

export async function sendCandidateOfferEmail(candidateId: string, roleId: string) {
  const session = await requireRole("MASY_OPS");
  await sendOfferEmailCore(candidateId, session.user.id);
  revalidatePath(`/ops/recruitment/${roleId}`);
  revalidatePath(`/ops/applicants/${candidateId}`);
}

export async function sendCandidateTaskInviteEmail(candidateId: string, roleId: string) {
  const session = await requireRole("MASY_OPS");
  await sendTaskInviteEmailCore(candidateId, session.user.id);
  revalidatePath(`/ops/recruitment/${roleId}`);
  revalidatePath(`/ops/applicants/${candidateId}`);
}

// Generates (or reuses) the candidate's task-form token WITHOUT sending the automated email --
// for when Ops would rather paste the link into their own message than use the canned one.
export async function getCandidateTaskLink(candidateId: string, roleId: string) {
  await requireRole("MASY_OPS");

  const candidate = await db.candidate.findUnique({ where: { id: candidateId }, select: { taskToken: true } });
  if (!candidate) throw new Error("Candidate not found");

  if (!candidate.taskToken) {
    await db.candidate.update({
      where: { id: candidateId },
      data: { taskToken: randomBytes(24).toString("hex") },
    });
  }

  revalidatePath(`/ops/recruitment/${roleId}`);
  revalidatePath(`/ops/applicants/${candidateId}`);
}

