import { db } from "@/lib/db";
import { ONBOARDING_STEP_ORDER } from "@/lib/onboarding";
import { notifyOnboardingComplete } from "@/lib/onboarding-notify";
import { generateOnboardingRecordPdf } from "@/lib/onboarding-record-pdf";

// The shared tail end of completing an onboarding process -- the post-start checklist, the
// notification, and the record PDF. completedById is null when nobody at Ops reviewed
// anything (every step auto-verified itself -- see autoVerifyStep below) and a real user id
// when Ops clicked "Mark onboarding complete" directly. generatedById on OnboardingRecord is
// required, so an auto-completed process falls back to the employee's own login for it.
export async function finishOnboardingProcess(processId: string, employeeId: string, completedById: string | null): Promise<void> {
  await db.$transaction([
    db.onboardingProcess.update({ where: { id: processId }, data: { completedAt: new Date(), completedById } }),
    db.onboardingTask.createMany({ data: [30, 60, 90].map((days) => ({ employeeId, label: `Day ${days} review` })) }),
  ]);

  await notifyOnboardingComplete(employeeId);

  try {
    const generatedById = completedById ?? (await db.user.findUnique({ where: { employeeId }, select: { id: true } }))?.id;
    if (generatedById) await generateOnboardingRecordPdf(employeeId, generatedById);
  } catch (err) {
    // Same reasoning as the old completeOnboarding: completion itself already succeeded, so a
    // PDF hiccup shouldn't block it or get silently retried.
    console.error("[finishOnboardingProcess] failed to generate onboarding record PDF:", err);
  }
}

// Finishes the process the moment every step in ONBOARDING_STEP_ORDER is VERIFIED, with no one
// at Ops needing to click anything. No-ops if a step is still missing or the process is already
// complete (e.g. Ops completed it manually in the same moment).
export async function completeOnboardingIfReady(employeeId: string): Promise<void> {
  const process = await db.onboardingProcess.findUnique({ where: { employeeId }, include: { steps: true } });
  if (!process || process.completedAt) return;

  const missing = ONBOARDING_STEP_ORDER.filter(
    (stepType) => process.steps.find((s) => s.stepType === stepType)?.status !== "VERIFIED",
  );
  if (missing.length > 0) return;

  await finishOnboardingProcess(process.id, employeeId, null);
}

// There's no HR review step anymore -- the employee's own submission is treated as final the
// moment they send it. Jumps the step straight to VERIFIED (skipping SUBMITTED entirely) and
// finishes the whole process in turn if that was the last one outstanding.
export async function autoVerifyStep(
  employeeId: string,
  stepType: (typeof ONBOARDING_STEP_ORDER)[number],
): Promise<void> {
  const process = await db.onboardingProcess.findUnique({ where: { employeeId } });
  if (!process) return;

  await db.onboardingStep.update({
    where: { onboardingProcessId_stepType: { onboardingProcessId: process.id, stepType } },
    data: { status: "VERIFIED", submittedAt: new Date(), verifiedAt: new Date(), verifiedById: null, correctionReason: null },
  });

  await completeOnboardingIfReady(employeeId);
}
