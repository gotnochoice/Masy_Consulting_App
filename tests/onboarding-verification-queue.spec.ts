import { test, expect } from "@playwright/test";
import { createOnboardingTestEmployee, cleanupOnboardingTestEmployees, ZZTEST_ONBOARDING_PASSWORD, OPS_LOGIN, pool } from "./helpers";

test.afterEach(cleanupOnboardingTestEmployees);

async function loginAsOps(page: import("@playwright/test").Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OPS_LOGIN.email);
  await page.getByLabel("Password", { exact: true }).fill(OPS_LOGIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/ops/);
}

test("verification queue: HR verifies simple steps and completes onboarding", async ({ page }) => {
  const email = "zztest.queue@example.com";
  const employeeId = await createOnboardingTestEmployee(email, {
    PERSONAL_DETAILS: "SUBMITTED",
    IDENTITY_DOCUMENTS: "SUBMITTED",
    ACKNOWLEDGMENTS: "SUBMITTED",
    PROPERTY_HANDOVER: "SUBMITTED",
  });

  await pool.query(
    `INSERT INTO "CompanyAsset" (id, "employeeId", "itemType", status, "createdById", "createdAt", "updatedAt")
     VALUES (gen_random_uuid()::text, $1, 'ZZTEST Laptop', 'ISSUED', $1, now(), now())`,
    [employeeId],
  );

  await loginAsOps(page);
  await page.goto("/ops/onboarding");
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("ZZTEST Onboarding Hire")).toBeVisible();

  // Simple steps: verify them one at a time. Property handover, guarantors, and signature are
  // currently out of the active sequence (see ONBOARDING_STEP_ORDER), so Ops never sees any of
  // them here.
  for (const stepType of ["PERSONAL_DETAILS", "IDENTITY_DOCUMENTS", "ACKNOWLEDGMENTS"]) {
    const row = page.locator(`div[data-step="${stepType}"]`);
    await row.getByRole("button", { name: "Mark verified" }).click();
    await page.waitForTimeout(500);
  }

  // All steps verified -- complete onboarding.
  await page.getByRole("button", { name: "Mark onboarding complete" }).click();
  await page.waitForTimeout(800);
  await expect(page.getByText("This page couldn't load")).toHaveCount(0);

  const { rows: processRows } = await pool.query<{ completedAt: Date | null }>(
    `SELECT "completedAt" FROM "OnboardingProcess" WHERE "employeeId" = $1`,
    [employeeId],
  );
  expect(processRows[0].completedAt).not.toBeNull();

  const { rows: taskRows } = await pool.query<{ label: string }>(`SELECT label FROM "OnboardingTask" WHERE "employeeId" = $1 ORDER BY label`, [employeeId]);
  expect(taskRows.map((t) => t.label).sort()).toEqual(["Day 30 review", "Day 60 review", "Day 90 review"]);

  // The employee's dashboard is now unlocked.
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(ZZTEST_ONBOARDING_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/me\/profile/);
});

test("onboarding completes without ever touching property handover, when no equipment was ever recorded", async ({ page }) => {
  const email = "zztest.queue.noequip@example.com";
  const employeeId = await createOnboardingTestEmployee(email, {
    PERSONAL_DETAILS: "VERIFIED",
    IDENTITY_DOCUMENTS: "VERIFIED",
    ACKNOWLEDGMENTS: "VERIFIED",
    SIGNATURE: "VERIFIED",
    // PROPERTY_HANDOVER left at its default NOT_STARTED -- no CompanyAsset row of any kind
    // (not even the "no equipment" sentinel) exists for this employee, matching a role no one
    // at Ops has ever touched the equipment question for.
  });

  await loginAsOps(page);
  await page.goto("/ops/onboarding");
  const card = page.locator("div.rounded-card").filter({ has: page.locator(`a[href="/ops/employees/${employeeId}/edit"]`) });
  await card.getByRole("button", { name: "Mark onboarding complete" }).click();
  await page.waitForTimeout(800);
  await expect(page.getByText("This page couldn't load")).toHaveCount(0);
  await expect(page.getByText(/every step must be verified first/i)).toHaveCount(0);

  const { rows: processRows } = await pool.query<{ completedAt: Date | null }>(
    `SELECT "completedAt" FROM "OnboardingProcess" WHERE "employeeId" = $1`,
    [employeeId],
  );
  expect(processRows[0].completedAt).not.toBeNull();

  const { rows: stepRows } = await pool.query<{ status: string }>(
    `SELECT status FROM "OnboardingStep" WHERE "stepType" = 'PROPERTY_HANDOVER' AND "onboardingProcessId" = (SELECT id FROM "OnboardingProcess" WHERE "employeeId" = $1)`,
    [employeeId],
  );
  expect(stepRows[0].status).toBe("NOT_STARTED");
});

test("bulk-verify catch-up clears a legacy SUBMITTED step and completes onboarding, leaving GUARANTORS alone", async ({ page }) => {
  const email = "zztest.bulkverify@example.com";
  // PERSONAL_DETAILS mimics a step submitted before auto-verify shipped and never reviewed;
  // GUARANTORS mimics an out-of-sequence step that still goes through its own real review and
  // must not get swept up by this catch-up button.
  const employeeId = await createOnboardingTestEmployee(email, {
    PERSONAL_DETAILS: "SUBMITTED",
    IDENTITY_DOCUMENTS: "VERIFIED",
    ACKNOWLEDGMENTS: "VERIFIED",
    GUARANTORS: "SUBMITTED",
  });

  await loginAsOps(page);
  await page.goto("/ops/onboarding");
  await page.waitForLoadState("networkidle");
  await expect(page.getByText(/1 step submitted before auto-verify shipped/i)).toBeVisible();

  await page.getByRole("button", { name: "Verify all pending steps" }).click();
  await page.waitForTimeout(800);
  await expect(page.getByText("This page couldn't load")).toHaveCount(0);
  await expect(page.getByText("Verified 1 step, completed onboarding for 1 person.")).toBeVisible();

  const { rows: stepRows } = await pool.query<{ stepType: string; status: string; verifiedById: string | null }>(
    `SELECT "stepType", status, "verifiedById" FROM "OnboardingStep" WHERE "onboardingProcessId" = (SELECT id FROM "OnboardingProcess" WHERE "employeeId" = $1)`,
    [employeeId],
  );
  const personalDetails = stepRows.find((s) => s.stepType === "PERSONAL_DETAILS")!;
  expect(personalDetails.status).toBe("VERIFIED");
  expect(personalDetails.verifiedById).toBeNull();
  // Untouched -- out of the compulsory sequence, still needs its own real verification.
  expect(stepRows.find((s) => s.stepType === "GUARANTORS")!.status).toBe("SUBMITTED");

  const { rows: processRows } = await pool.query<{ completedAt: Date | null }>(
    `SELECT "completedAt" FROM "OnboardingProcess" WHERE "employeeId" = $1`,
    [employeeId],
  );
  expect(processRows[0].completedAt).not.toBeNull();

  // Nothing left pending -- a fresh load of the page confirms it, and clicking again is a no-op.
  await page.reload();
  await expect(page.getByText(/nothing is waiting on the old manual review/i)).toBeVisible();
  await page.getByRole("button", { name: "Verify all pending steps" }).click();
  await page.waitForTimeout(500);
  await expect(page.getByText(/nothing pending/i)).toBeVisible();
});
