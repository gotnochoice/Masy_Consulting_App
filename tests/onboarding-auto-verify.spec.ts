import { test, expect } from "@playwright/test";
import { createOnboardingTestEmployee, cleanupOnboardingTestEmployees, ZZTEST_ONBOARDING_PASSWORD, pool } from "./helpers";

// There's no HR review step anymore -- each step auto-verifies itself the instant it's
// submitted (autoVerifyStep), and once every step in ONBOARDING_STEP_ORDER is VERIFIED, the
// whole process auto-completes too (completeOnboardingIfReady), with no one at Ops touching
// anything. This exercises that end to end, through the real actions rather than seeded rows.
async function clearOrgContent(clientOrgId: string) {
  await pool.query(
    `UPDATE "ClientOrg" SET "employmentAgreementTemplate" = NULL, "handbookText" = NULL, "privacyNoticeText" = NULL,
     "onboardingContentReviewedAt" = now(), "onboardingContentReviewedById" = 'zztest' WHERE id = $1`,
    [clientOrgId],
  );
}

async function resetOrgContent(clientOrgId: string) {
  await pool.query(
    `UPDATE "ClientOrg" SET "onboardingContentReviewedAt" = NULL, "onboardingContentReviewedById" = NULL WHERE id = $1`,
    [clientOrgId],
  );
}

test.afterEach(cleanupOnboardingTestEmployees);

test("onboarding auto-completes with no Ops involvement once every step is submitted", async ({ page }) => {
  const { rows } = await pool.query<{ id: string }>(`SELECT id FROM "ClientOrg" WHERE slug = 'lagos-bites-catering'`);
  const clientOrgId = rows[0].id;
  await clearOrgContent(clientOrgId);
  try {
    const email = "zztest.autoverify@example.com";
    // Personal details and identity documents are seeded as already VERIFIED -- this test is
    // about the last step (acknowledgments) auto-verifying itself and, since it's the final one
    // outstanding, auto-completing the whole process. The other two steps' own auto-verify path
    // is covered by their own tests (onboarding-personal-details.spec.ts, etc.).
    const employeeId = await createOnboardingTestEmployee(email, {
      PERSONAL_DETAILS: "VERIFIED",
      IDENTITY_DOCUMENTS: "VERIFIED",
    });

    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(ZZTEST_ONBOARDING_PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL(/\/me\/onboarding/);

    await page.goto("/me/onboarding/acknowledgments");
    // Nothing is set up for this client, so the flow goes straight to key terms.
    await expect(page.getByText("Acknowledgment of key terms")).toBeVisible();
    const checkboxes = page.locator('input[type="checkbox"]');
    const count = await checkboxes.count();
    for (let i = 0; i < count; i++) await checkboxes.nth(i).check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForTimeout(1000);

    // Completing the step auto-verifies it and, since it's the last one outstanding,
    // auto-completes the whole process in the same server action -- by the time the client
    // navigates to the overview, the overview itself immediately redirects to /me/profile
    // (an OnboardingProcess with completedAt set has nothing left to show there).
    await expect(page.getByText("This page couldn't load")).toHaveCount(0);
    await page.waitForURL(/\/me\/profile/);

    const { rows: stepRows } = await pool.query<{ status: string; verifiedById: string | null }>(
      `SELECT status, "verifiedById" FROM "OnboardingStep" WHERE "stepType" = 'ACKNOWLEDGMENTS' AND "onboardingProcessId" = (SELECT id FROM "OnboardingProcess" WHERE "employeeId" = $1)`,
      [employeeId],
    );
    expect(stepRows[0].status).toBe("VERIFIED");
    // No one at Ops reviewed this -- verifiedById stays null for an auto-verified step.
    expect(stepRows[0].verifiedById).toBeNull();

    const { rows: processRows } = await pool.query<{ completedAt: Date | null; completedById: string | null }>(
      `SELECT "completedAt", "completedById" FROM "OnboardingProcess" WHERE "employeeId" = $1`,
      [employeeId],
    );
    expect(processRows[0].completedAt).not.toBeNull();
    expect(processRows[0].completedById).toBeNull();

    const { rows: taskRows } = await pool.query<{ label: string }>(`SELECT label FROM "OnboardingTask" WHERE "employeeId" = $1 ORDER BY label`, [employeeId]);
    expect(taskRows.map((t) => t.label).sort()).toEqual(["Day 30 review", "Day 60 review", "Day 90 review"]);

    // The onboarding record was generated with no Ops user to attribute it to -- it falls back
    // to the employee's own login rather than leaving the required generatedById unset.
    const { rows: recordRows } = await pool.query<{ generatedById: string }>(
      `SELECT "generatedById" FROM "OnboardingRecord" WHERE "employeeId" = $1`,
      [employeeId],
    );
    expect(recordRows).toHaveLength(1);
    const { rows: userRows } = await pool.query<{ id: string }>(`SELECT id FROM "User" WHERE "employeeId" = $1`, [employeeId]);
    expect(recordRows[0].generatedById).toBe(userRows[0].id);

    // The employee's dashboard is unlocked immediately -- no Ops queue, no wait.
    await page.goto("/me/attendance");
    await expect(page).not.toHaveURL(/\/me\/onboarding/);
  } finally {
    await resetOrgContent(clientOrgId);
  }
});
