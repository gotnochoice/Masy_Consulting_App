"use server";

import { randomBytes } from "crypto";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/rbac";
import { generateTemporaryPassword } from "@/lib/password";
import { slugify } from "@/lib/slug";
import { DEFAULT_ONBOARDING_TASKS, MAX_ONBOARDING_QUESTION_FILE_LABEL } from "@/lib/onboarding";
import { createOnboardingProcess } from "@/lib/onboarding-process";
import { getOrigin } from "@/lib/url";
import { uploadEmployeePhoto } from "@/lib/photo";
import { uploadEmployeeDocumentFile } from "@/lib/employee-documents-server";
import { notifyEmployeeDocumentsShared } from "@/lib/notify-document";
import mammoth from "mammoth";
import { extractOnboardingQuestionsFromDocument, draftContractLetter, transcribeDocumentText, type SuggestedOnboardingQuestion } from "@/lib/ai";
import { getContractLetterTemplate, saveContractLetterTemplate, removeContractLetterTemplate } from "@/lib/contract-letter-template";
import { MAX_TEMPLATE_FILE_BYTES, MAX_TEMPLATE_FILE_LABEL } from "@/lib/contract-letter-template-constants";
import { encryptSensitive } from "@/lib/encryption";
import { deleteIdentityDocumentsNow } from "@/lib/data-retention";

const baseFields = {
  clientOrgId: z.string().min(1, "Organization is required"),
  roleTitle: z.string().min(1, "Role is required"),
  dateOfBirth: z.string().optional(),
  phone: z.string().optional(),
  whatsappNumber: z.string().optional(),
  staffId: z.string().optional(),
  department: z.string().optional(),
  gender: z.enum(["MALE", "FEMALE", "OTHER"]).optional(),
  address: z.string().optional(),
  emergencyContactName: z.string().optional(),
  emergencyContactPhone: z.string().optional(),
  salary: z.coerce.number().min(0, "Salary can't be negative").optional(),
  dataAllowance: z.coerce.number().min(0, "Data allowance can't be negative").optional(),
  bankAccountNumber: z.string().optional(),
  bankName: z.string().optional(),
  bankAccountHolderName: z.string().optional(),
};

const leaveBalanceField = { leaveBalanceDays: z.coerce.number().int().min(0, "Leave balance can't be negative") };

// Not confirmed yet -- Ops can add just a role and organization and leave name, email, and
// start date blank; the new hire fills those in themselves via their onboarding link.
const createSchema = z.object({
  ...baseFields,
  name: z.string().optional(),
  email: z.string().email("Valid email required").optional().or(z.literal("")),
  startDate: z.string().optional(),
  ...leaveBalanceField,
});
const updateSchema = z.object({
  ...baseFields,
  name: z.string().min(1, "Name is required"),
  email: z.string().email("Valid email required"),
  startDate: z.string().min(1, "Start date is required"),
  ...leaveBalanceField,
  status: z.enum(["PENDING", "ACTIVE", "ON_LEAVE", "OFFBOARDED"]),
  nin: z.string().regex(/^\d{11}$/, "NIN must be exactly 11 digits").optional().or(z.literal("")),
});

export async function createEmployee(formData: FormData) {
  const session = await requireRole("MASY_OPS");

  const parsed = createSchema.safeParse({
    clientOrgId: formData.get("clientOrgId"),
    name: formData.get("name"),
    roleTitle: formData.get("roleTitle"),
    email: formData.get("email"),
    startDate: formData.get("startDate"),
    dateOfBirth: formData.get("dateOfBirth") || undefined,
    phone: formData.get("phone") || undefined,
    whatsappNumber: formData.get("whatsappNumber") || undefined,
    staffId: formData.get("staffId") || undefined,
    department: formData.get("department") || undefined,
    gender: formData.get("gender") || undefined,
    address: formData.get("address") || undefined,
    emergencyContactName: formData.get("emergencyContactName") || undefined,
    emergencyContactPhone: formData.get("emergencyContactPhone") || undefined,
    salary: formData.get("salary") || undefined,
    dataAllowance: formData.get("dataAllowance") || undefined,
    bankAccountNumber: formData.get("bankAccountNumber") || undefined,
    bankName: formData.get("bankName") || undefined,
    bankAccountHolderName: formData.get("bankAccountHolderName") || undefined,
    leaveBalanceDays: formData.get("leaveBalanceDays"),
  });
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid employee data");
  }

  const {
    dateOfBirth,
    phone,
    whatsappNumber,
    staffId,
    department,
    gender,
    address,
    emergencyContactName,
    emergencyContactPhone,
    salary,
    dataAllowance,
    ...rest
  } = parsed.data;

  let photoUrl: string | null = null;
  const photoFile = formData.get("photo");
  if (photoFile instanceof File && photoFile.size > 0) {
    const result = await uploadEmployeePhoto(photoFile);
    if ("error" in result) throw new Error(result.error);
    photoUrl = result.url;
  }

  // Not confirmed yet: Ops can leave name/email/start date blank. Placeholders stand in
  // until the new hire sets their real ones via their onboarding link.
  const name = rest.name?.trim() || rest.roleTitle;
  const email = rest.email?.trim() || `pending.${randomBytes(6).toString("hex")}@placeholder.masyconsulting.com`;
  const startDate = rest.startDate?.trim() ? new Date(rest.startDate) : new Date();

  const employee = await db.employee.create({
    data: {
      ...rest,
      name,
      email,
      startDate,
      status: "PENDING",
      dateOfBirth: dateOfBirth ? new Date(dateOfBirth) : null,
      phone: phone ?? null,
      whatsappNumber: whatsappNumber ?? null,
      staffId: staffId ?? null,
      department: department ?? null,
      gender: gender ?? null,
      address: address ?? null,
      emergencyContactName: emergencyContactName ?? null,
      emergencyContactPhone: emergencyContactPhone ?? null,
      salary: salary ?? null,
      dataAllowance: dataAllowance ?? null,
      photoUrl,
    },
  });

  await db.onboardingTask.createMany({
    data: DEFAULT_ONBOARDING_TASKS.map((label) => ({ employeeId: employee.id, label })),
  });
  await createOnboardingProcess(employee.id, startDate);

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "employee.create",
      targetType: "Employee",
      targetId: employee.id,
    },
  });

  revalidatePath("/ops/employees");
}

export async function updateEmployee(employeeId: string, formData: FormData) {
  const session = await requireRole("MASY_OPS");

  const parsed = updateSchema.safeParse({
    clientOrgId: formData.get("clientOrgId"),
    name: formData.get("name"),
    roleTitle: formData.get("roleTitle"),
    email: formData.get("email"),
    startDate: formData.get("startDate"),
    dateOfBirth: formData.get("dateOfBirth") || undefined,
    phone: formData.get("phone") || undefined,
    whatsappNumber: formData.get("whatsappNumber") || undefined,
    staffId: formData.get("staffId") || undefined,
    department: formData.get("department") || undefined,
    gender: formData.get("gender") || undefined,
    address: formData.get("address") || undefined,
    emergencyContactName: formData.get("emergencyContactName") || undefined,
    emergencyContactPhone: formData.get("emergencyContactPhone") || undefined,
    salary: formData.get("salary") || undefined,
    dataAllowance: formData.get("dataAllowance") || undefined,
    bankAccountNumber: formData.get("bankAccountNumber") || undefined,
    bankName: formData.get("bankName") || undefined,
    bankAccountHolderName: formData.get("bankAccountHolderName") || undefined,
    status: formData.get("status"),
    leaveBalanceDays: formData.get("leaveBalanceDays"),
    nin: formData.get("nin") || undefined,
  });
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid employee data");
  }

  const {
    dateOfBirth,
    phone,
    whatsappNumber,
    staffId,
    department,
    gender,
    address,
    emergencyContactName,
    emergencyContactPhone,
    salary,
    dataAllowance,
    bankAccountNumber,
    bankName,
    bankAccountHolderName,
    nin,
    ...rest
  } = parsed.data;

  const existingUser = await db.user.findUnique({ where: { employeeId } });
  const existingEmployee = await db.employee.findUnique({ where: { id: employeeId }, select: { status: true } });

  let photoUrl: string | undefined;
  const photoFile = formData.get("photo");
  if (photoFile instanceof File && photoFile.size > 0) {
    const result = await uploadEmployeePhoto(photoFile);
    if ("error" in result) throw new Error(result.error);
    photoUrl = result.url;
  }

  await db.employee.update({
    where: { id: employeeId },
    data: {
      ...rest,
      startDate: new Date(parsed.data.startDate),
      dateOfBirth: dateOfBirth ? new Date(dateOfBirth) : null,
      phone: phone ?? null,
      whatsappNumber: whatsappNumber ?? null,
      staffId: staffId ?? null,
      department: department ?? null,
      gender: gender ?? null,
      address: address ?? null,
      emergencyContactName: emergencyContactName ?? null,
      emergencyContactPhone: emergencyContactPhone ?? null,
      salary: salary ?? null,
      dataAllowance: dataAllowance ?? null,
      bankAccountNumber: bankAccountNumber ?? null,
      bankName: bankName ?? null,
      bankAccountHolderName: bankAccountHolderName ?? null,
      nin: nin ? encryptSensitive(nin) : null,
      ...(photoUrl ? { photoUrl } : {}),
      // The retention clock for identity documents starts here, not at updatedAt (which any
      // later edit would bump) -- only touch it exactly on a transition into or out of OFFBOARDED.
      ...(parsed.data.status === "OFFBOARDED" && existingEmployee?.status !== "OFFBOARDED" ? { offboardedAt: new Date() } : {}),
      ...(parsed.data.status !== "OFFBOARDED" && existingEmployee?.status === "OFFBOARDED" ? { offboardedAt: null } : {}),
    },
  });

  if (existingUser && existingUser.email !== parsed.data.email) {
    await db.user.update({ where: { id: existingUser.id }, data: { email: parsed.data.email } });
  }

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "employee.update",
      targetType: "Employee",
      targetId: employeeId,
    },
  });

  revalidatePath("/ops/employees");
  redirect("/ops/employees");
}

export type InviteEmployeeState = { email: string; password: string } | { error: string } | undefined;

const invitePasswordSchema = z.string().trim().min(6, "Password must be at least 6 characters").optional().or(z.literal(""));

// useActionState requires this exact (state, formData) signature.
export async function inviteEmployeeUser(
  employeeId: string,
  prevState: InviteEmployeeState,
  formData: FormData,
): Promise<InviteEmployeeState> {
  const session = await requireRole("MASY_OPS");

  const employee = await db.employee.findUnique({ where: { id: employeeId } });
  if (!employee) return { error: "Employee not found" };

  const existingUser = await db.user.findUnique({ where: { email: employee.email } });
  if (existingUser) return { error: "A login with that email already exists" };

  const parsedPassword = invitePasswordSchema.safeParse(formData.get("password") || undefined);
  if (!parsedPassword.success) {
    return { error: parsedPassword.error.issues[0]?.message ?? "Invalid password" };
  }

  const password = parsedPassword.data || generateTemporaryPassword();
  const passwordHash = await bcrypt.hash(password, 10);

  const user = await db.user.create({
    data: {
      email: employee.email,
      passwordHash,
      role: "EMPLOYEE",
      clientOrgId: employee.clientOrgId,
      employeeId: employee.id,
    },
  });

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "user.invite_employee",
      targetType: "User",
      targetId: user.id,
    },
  });

  // Deliberately no revalidatePath here: it would immediately re-render this row from the
  // server as "Active," wiping the one-time password display before it's ever seen. The
  // next real navigation to this page picks up the change.
  return { email: employee.email, password };
}

export type OnboardingLinkState = { link: string } | { error: string } | undefined;

export async function generateOnboardingLink(
  employeeId: string,
  _prevState: OnboardingLinkState,
): Promise<OnboardingLinkState> {
  await requireRole("MASY_OPS");

  const employee = await db.employee.findUnique({ where: { id: employeeId } });
  if (!employee) return { error: "Employee not found" };

  const existingUser = await db.user.findUnique({ where: { email: employee.email } });
  if (existingUser) return { error: "This employee already has a login." };

  // Prefixed with the role so the link reads as something ("company-driver-...") instead of
  // a bare hex blob -- the random half after it still carries full 128 bits of entropy, so
  // this doesn't weaken the token at all, it's just not the *only* thing in the URL.
  const token = `${slugify(employee.roleTitle)}-${randomBytes(16).toString("hex")}`;
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

  await db.onboardingInvite.upsert({
    where: { employeeId },
    create: { employeeId, token, expiresAt },
    update: { token, expiresAt, completedAt: null },
  });

  const origin = await getOrigin();
  return { link: `${origin}/onboard/${token}` };
}

export async function offboardEmployee(employeeId: string) {
  const session = await requireRole("MASY_OPS");

  await db.employee.update({ where: { id: employeeId }, data: { status: "OFFBOARDED", offboardedAt: new Date() } });

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "employee.offboard",
      targetType: "Employee",
      targetId: employeeId,
    },
  });

  revalidatePath("/ops/employees");
  revalidatePath("/ops/overview");
  revalidatePath("/client/staff");
}

export async function reactivateEmployee(employeeId: string) {
  const session = await requireRole("MASY_OPS");

  await db.employee.update({ where: { id: employeeId }, data: { status: "ACTIVE" } });

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "employee.reactivate",
      targetType: "Employee",
      targetId: employeeId,
    },
  });

  revalidatePath("/ops/employees");
  revalidatePath("/ops/overview");
  revalidatePath("/client/staff");
}

const uploadDocumentSchema = z.object({
  label: z.string().min(1, "Give the document a label"),
  category: z.enum(["EMPLOYMENT_LETTER", "ONBOARDING", "IDENTIFICATION", "CONTRACT", "OTHER"]),
});

export async function uploadEmployeeDocument(employeeId: string, formData: FormData) {
  const session = await requireRole("MASY_OPS");

  const parsed = uploadDocumentSchema.safeParse({
    label: formData.get("label"),
    category: formData.get("category"),
  });
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid document details");
  }

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    throw new Error("Choose a file to upload");
  }

  const result = await uploadEmployeeDocumentFile(file);
  if ("error" in result) throw new Error(result.error);

  const document = await db.employeeDocument.create({
    data: {
      employeeId,
      label: parsed.data.label,
      category: parsed.data.category,
      fileUrl: result.url,
      fileName: file.name,
      uploadedById: session.user.id,
    },
  });

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "employee_document.upload",
      targetType: "EmployeeDocument",
      targetId: document.id,
    },
  });

  await notifyEmployeeDocumentsShared([employeeId], parsed.data.label);

  revalidatePath(`/ops/employees/${employeeId}/edit`);
  revalidatePath("/me/documents");
}

export async function deleteEmployeeDocument(documentId: string, employeeId: string) {
  const session = await requireRole("MASY_OPS");

  await db.employeeDocument.delete({ where: { id: documentId } });

  await db.auditLog.create({
    data: {
      actorId: session.user.id,
      action: "employee_document.delete",
      targetType: "EmployeeDocument",
      targetId: documentId,
    },
  });

  revalidatePath(`/ops/employees/${employeeId}/edit`);
  revalidatePath("/me/documents");
}

const ONBOARDING_QUESTION_TYPES = ["SHORT_TEXT", "LONG_TEXT", "LINK", "MULTIPLE_CHOICE", "CHECKBOXES", "PHOTO"] as const;

const addOnboardingQuestionSchema = z.object({
  label: z.string().min(1, "Question is required"),
  type: z.enum(ONBOARDING_QUESTION_TYPES),
  required: z.boolean(),
  options: z.string().optional(),
});

function parseOnboardingOptions(type: (typeof ONBOARDING_QUESTION_TYPES)[number], raw: string | undefined) {
  if (type !== "MULTIPLE_CHOICE" && type !== "CHECKBOXES") return [];
  return (raw ?? "")
    .split("\n")
    .map((o) => o.trim())
    .filter(Boolean);
}

export async function addOnboardingQuestion(employeeId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const parsed = addOnboardingQuestionSchema.safeParse({
    label: formData.get("label"),
    type: formData.get("type"),
    required: formData.get("required") === "on",
    options: formData.get("options") || undefined,
  });
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid question");
  }

  const last = await db.onboardingQuestion.findFirst({
    where: { employeeId },
    orderBy: { order: "desc" },
    select: { order: true },
  });

  await db.onboardingQuestion.create({
    data: {
      employeeId,
      label: parsed.data.label,
      type: parsed.data.type,
      required: parsed.data.required,
      options: parseOnboardingOptions(parsed.data.type, parsed.data.options),
      order: (last?.order ?? -1) + 1,
    },
  });

  revalidatePath(`/ops/employees/${employeeId}/edit`);
}

export async function updateOnboardingQuestion(questionId: string, employeeId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const parsed = addOnboardingQuestionSchema.safeParse({
    label: formData.get("label"),
    type: formData.get("type"),
    required: formData.get("required") === "on",
    options: formData.get("options") || undefined,
  });
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid question");
  }

  await db.onboardingQuestion.update({
    where: { id: questionId },
    data: {
      label: parsed.data.label,
      type: parsed.data.type,
      required: parsed.data.required,
      options: parseOnboardingOptions(parsed.data.type, parsed.data.options),
    },
  });

  revalidatePath(`/ops/employees/${employeeId}/edit`);
}

export async function markAllOnboardingQuestionsRequired(employeeId: string) {
  await requireRole("MASY_OPS");

  await db.onboardingQuestion.updateMany({ where: { employeeId }, data: { required: true } });

  revalidatePath(`/ops/employees/${employeeId}/edit`);
}

export async function bulkAddOnboardingQuestions(employeeId: string, formData: FormData) {
  await requireRole("MASY_OPS");

  const raw = (formData.get("bulkLabels") as string | null) ?? "";
  const lines = raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return;

  const last = await db.onboardingQuestion.findFirst({
    where: { employeeId },
    orderBy: { order: "desc" },
    select: { order: true },
  });
  const start = (last?.order ?? -1) + 1;

  // A leading "?" marks a field optional (e.g. "? Spouse's phone number"); everything
  // else is a required short-answer field -- enough for pasting a long form's field list
  // in one go without a type/required picker per line.
  await db.onboardingQuestion.createMany({
    data: lines.map((line, i) => {
      const optional = line.startsWith("?");
      const label = optional ? line.slice(1).trim() : line;
      return {
        employeeId,
        label,
        type: "SHORT_TEXT" as const,
        required: !optional,
        options: [],
        order: start + i,
      };
    }),
  });

  revalidatePath(`/ops/employees/${employeeId}/edit`);
}

export async function deleteOnboardingQuestion(questionId: string, employeeId: string) {
  await requireRole("MASY_OPS");

  await db.onboardingQuestion.delete({ where: { id: questionId } });

  revalidatePath(`/ops/employees/${employeeId}/edit`);
}

const MAX_ONBOARDING_QUESTION_FILE_BYTES = 8 * 1024 * 1024;

export type ExtractOnboardingQuestionsState =
  | { suggestions: SuggestedOnboardingQuestion[] }
  | { error: string }
  | undefined;

export async function extractOnboardingQuestionsFromFile(
  employeeId: string,
  _prevState: ExtractOnboardingQuestionsState,
  formData: FormData,
): Promise<ExtractOnboardingQuestionsState> {
  await requireRole("MASY_OPS");

  const file = formData.get("document");
  if (!(file instanceof File) || file.size === 0) {
    return { error: "Choose a document to upload first." };
  }
  if (file.size > MAX_ONBOARDING_QUESTION_FILE_BYTES) {
    return { error: `That file is too large. Please keep it under ${MAX_ONBOARDING_QUESTION_FILE_LABEL}.` };
  }

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    const name = file.name.toLowerCase();

    let suggestions: SuggestedOnboardingQuestion[];
    if (name.endsWith(".docx")) {
      const { value: text } = await mammoth.extractRawText({ buffer });
      if (!text.trim()) return { error: "Couldn't find any text in that document." };
      suggestions = await extractOnboardingQuestionsFromDocument({ text });
    } else if (name.endsWith(".pdf") || file.type === "application/pdf") {
      suggestions = await extractOnboardingQuestionsFromDocument({
        file: { mimeType: "application/pdf", data: buffer.toString("base64") },
      });
    } else {
      const text = buffer.toString("utf-8");
      if (!text.trim()) return { error: "Couldn't find any text in that file." };
      suggestions = await extractOnboardingQuestionsFromDocument({ text });
    }

    if (suggestions.length === 0) {
      return { error: "Couldn't find any questions in that document. Try a different file, or add questions manually below." };
    }
    return { suggestions };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Something went wrong reading that document." };
  }
}

const suggestedOnboardingQuestionsSchema = z.array(
  z.object({
    label: z.string().min(1),
    type: z.enum(ONBOARDING_QUESTION_TYPES),
    required: z.boolean(),
    options: z.array(z.string()),
  }),
);

export async function addSuggestedOnboardingQuestions(employeeId: string, questions: SuggestedOnboardingQuestion[]) {
  await requireRole("MASY_OPS");

  const parsed = suggestedOnboardingQuestionsSchema.safeParse(questions);
  if (!parsed.success || parsed.data.length === 0) return;

  const last = await db.onboardingQuestion.findFirst({
    where: { employeeId },
    orderBy: { order: "desc" },
    select: { order: true },
  });
  const start = (last?.order ?? -1) + 1;

  await db.onboardingQuestion.createMany({
    data: parsed.data.map((q, i) => ({
      employeeId,
      label: q.label,
      type: q.type,
      required: q.required,
      options: q.type === "MULTIPLE_CHOICE" || q.type === "CHECKBOXES" ? q.options : [],
      order: start + i,
    })),
  });

  revalidatePath(`/ops/employees/${employeeId}/edit`);
}

export type DraftContractLetterResult = { letter: string } | { error: string };

export async function draftEmployeeContractLetter(employeeId: string): Promise<DraftContractLetterResult> {
  await requireRole("MASY_OPS");

  const employee = await db.employee.findUnique({
    where: { id: employeeId },
    include: { clientOrg: { select: { id: true, name: true } } },
  });
  if (!employee) return { error: "Employee not found" };

  try {
    const template = await getContractLetterTemplate(employee.clientOrg.id);
    const letter = await draftContractLetter({
      employeeName: employee.name,
      roleTitle: employee.roleTitle,
      companyName: employee.clientOrg.name,
      startDate: employee.startDate.toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" }),
      salary: employee.salary ? employee.salary.toString() : null,
      template: template?.text ?? null,
    });
    return { letter };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Something went wrong drafting the letter." };
  }
}

export async function saveEmployeeContractLetterDraft(employeeId: string, letter: string) {
  await requireRole("MASY_OPS");
  await db.employee.update({ where: { id: employeeId }, data: { contractLetterDraft: letter } });
  revalidatePath(`/ops/employees/${employeeId}/edit`);
}

export type UploadContractLetterTemplateState = { fileName: string } | { error: string } | undefined;

export async function uploadContractLetterTemplate(
  employeeId: string,
  _prevState: UploadContractLetterTemplateState,
  formData: FormData,
): Promise<UploadContractLetterTemplateState> {
  await requireRole("MASY_OPS");

  const employee = await db.employee.findUnique({ where: { id: employeeId }, select: { clientOrgId: true } });
  if (!employee) return { error: "Employee not found" };

  const file = formData.get("template");
  if (!(file instanceof File) || file.size === 0) {
    return { error: "Choose a document to upload first." };
  }
  if (file.size > MAX_TEMPLATE_FILE_BYTES) {
    return { error: `That file is too large. Please keep it under ${MAX_TEMPLATE_FILE_LABEL}.` };
  }

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    const name = file.name.toLowerCase();

    let text: string;
    if (name.endsWith(".docx")) {
      const { value } = await mammoth.extractRawText({ buffer });
      text = value;
    } else if (name.endsWith(".pdf") || file.type === "application/pdf") {
      text = await transcribeDocumentText({ mimeType: "application/pdf", data: buffer.toString("base64") });
    } else {
      text = buffer.toString("utf-8");
    }

    if (!text.trim()) return { error: "Couldn't find any text in that document." };

    await saveContractLetterTemplate(employee.clientOrgId, text, file.name);
    revalidatePath(`/ops/employees/${employeeId}/edit`);
    return { fileName: file.name };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Something went wrong reading that document." };
  }
}

export async function removeEmployeeContractLetterTemplate(employeeId: string) {
  await requireRole("MASY_OPS");
  const employee = await db.employee.findUnique({ where: { id: employeeId }, select: { clientOrgId: true } });
  if (!employee) return;
  await removeContractLetterTemplate(employee.clientOrgId);
  revalidatePath(`/ops/employees/${employeeId}/edit`);
}

export type AddCompanyAssetState = { error: string } | undefined;

const NO_EQUIPMENT_ITEM_TYPE = "NO_EQUIPMENT_ISSUED";

export async function addCompanyAsset(
  employeeId: string,
  _prevState: AddCompanyAssetState,
  formData: FormData,
): Promise<AddCompanyAssetState> {
  const session = await requireRole("MASY_OPS");

  const itemType = (formData.get("itemType") as string)?.trim();
  if (!itemType) return { error: "Item type is required." };

  const accessories = (formData.get("accessories") as string)
    ?.split(",")
    .map((a) => a.trim())
    .filter(Boolean) ?? [];

  let conditionPhotoUrl: string | undefined;
  const photo = formData.get("conditionPhoto");
  if (photo instanceof File && photo.size > 0) {
    const result = await uploadEmployeeDocumentFile(photo);
    if ("error" in result) return { error: result.error };
    conditionPhotoUrl = result.url;
  }

  const issueDate = formData.get("issueDate") as string;

  await db.companyAsset.create({
    data: {
      employeeId,
      itemType,
      brand: (formData.get("brand") as string) || null,
      model: (formData.get("model") as string) || null,
      serialOrImei: (formData.get("serialOrImei") as string) || null,
      accessories,
      conditionNotes: (formData.get("conditionNotes") as string) || null,
      conditionPhotoUrls: conditionPhotoUrl ? [conditionPhotoUrl] : [],
      issueDate: issueDate ? new Date(issueDate) : null,
      createdById: session.user.id,
    },
  });

  revalidatePath(`/ops/employees/${employeeId}/edit`);
}

// No equipment is being issued for this role -- closes the step immediately since there's
// nothing for the employee to review, verify, or sign.
export async function markNoEquipmentIssued(employeeId: string, formData: FormData) {
  const session = await requireRole("MASY_OPS");

  const reason = (formData.get("reason") as string)?.trim() || "No equipment required for this role";

  await db.$transaction(async (tx) => {
    await tx.companyAsset.create({
      data: {
        employeeId,
        itemType: NO_EQUIPMENT_ITEM_TYPE,
        conditionNotes: reason,
        status: "ISSUED",
        createdById: session.user.id,
      },
    });

    // Property handover is currently out of the active onboarding sequence (see
    // ONBOARDING_STEP_ORDER), so a process created since then has no such step row to update --
    // only update one if it actually exists (an older process from before that change).
    const process = await tx.onboardingProcess.findUnique({
      where: { employeeId },
      include: { steps: { where: { stepType: "PROPERTY_HANDOVER" } } },
    });
    if (process && process.steps[0]) {
      await tx.onboardingStep.update({
        where: { onboardingProcessId_stepType: { onboardingProcessId: process.id, stepType: "PROPERTY_HANDOVER" } },
        data: { status: "SUBMITTED", submittedAt: new Date() },
      });
    }
  });

  revalidatePath(`/ops/employees/${employeeId}/edit`);
}

export async function verifyCompanyAsset(assetId: string, employeeId: string) {
  const session = await requireRole("MASY_OPS");
  await db.companyAsset.update({ where: { id: assetId }, data: { verifiedAt: new Date(), verifiedById: session.user.id } });
  revalidatePath(`/ops/employees/${employeeId}/edit`);
}

export async function approveCompanyAssetRelease(assetId: string, employeeId: string) {
  const session = await requireRole("MASY_OPS");
  await db.companyAsset.update({
    where: { id: assetId },
    data: { managementApprovedAt: new Date(), managementApprovedById: session.user.id },
  });
  revalidatePath(`/ops/employees/${employeeId}/edit`);
}

export async function deleteCompanyAsset(assetId: string, employeeId: string) {
  await requireRole("MASY_OPS");
  await db.companyAsset.delete({ where: { id: assetId } });
  revalidatePath(`/ops/employees/${employeeId}/edit`);
}

// Deletion-on-request: deletes this employee's identity documents (ID, NIN slip, proof of
// address) right away, ahead of the normal 1-year-after-exit retention schedule.
export async function requestIdentityDocumentDeletion(employeeId: string) {
  const session = await requireRole("MASY_OPS");
  await deleteIdentityDocumentsNow(employeeId, session.user.id);
  revalidatePath(`/ops/employees/${employeeId}/edit`);
}
