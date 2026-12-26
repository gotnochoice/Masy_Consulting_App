import { test, expect } from "@playwright/test";
import { OPS_LOGIN, findSeededRole, cleanupZzTestCandidates, pool } from "./helpers";

async function cleanupZzTestTaskQuestions(roleId: string) {
  await pool.query(
    `DELETE FROM "RoleQuestion" WHERE "openRoleId" = $1 AND "formType" = 'TASK' AND label LIKE 'ZZTEST%'`,
    [roleId],
  );
}

// Questions in a deleted section fall back to ungrouped rather than being deleted (DB
// onDelete: SetNull), so questions must be cleaned up before the section they're grouped under.
async function cleanupZzTestTaskSections(roleId: string) {
  await pool.query(
    `DELETE FROM "QuestionSection" WHERE "openRoleId" = $1 AND "formType" = 'TASK' AND title LIKE 'ZZTEST%'`,
    [roleId],
  );
}

test.beforeEach(async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill(OPS_LOGIN.email);
  await page.getByLabel("Password", { exact: true }).fill(OPS_LOGIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/ops\/overview/);
});

test("filtering task: Ops sets it up, moving to Screening sends it, candidate submits it, answers show up", async ({
  page,
  context,
}) => {
  const role = await findSeededRole();
  await cleanupZzTestCandidates(role.id);
  await cleanupZzTestTaskQuestions(role.id);

  await page.goto(`/ops/recruitment/${role.id}`);

  // Add a question to the "Filtering task" form -- a separate set from "Application questions".
  const taskSection = page.locator("details", { hasText: "Filtering task" });
  await taskSection.locator("summary").click();
  await page.locator("#taskLabel").fill("ZZTEST Task Question");
  await taskSection.getByRole("button", { name: "Add question" }).click();
  await expect(taskSection.getByText("ZZTEST Task Question").first()).toBeVisible();

  // Add a candidate with an email, then move them to Screening -- that should auto-send the
  // task invite (checked via the DB; RESEND_API_KEY isn't set in this sandbox, so the send
  // itself no-ops, but the token/sentAt bookkeeping still happens exactly as it would in prod).
  await page.getByText("+ Add a candidate manually").click();
  await page.getByLabel("Name").fill("ZZTEST Task Candidate");
  await page.getByLabel("Email (optional)").fill("zztest-task@example.com");
  await page.getByRole("button", { name: "Add candidate" }).click();
  await expect(page.getByRole("button", { name: "ZZTEST Task Candidate" })).toBeVisible();

  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM "Candidate" WHERE "openRoleId" = $1 AND name = $2`,
    [role.id, "ZZTEST Task Candidate"],
  );
  const candidateId = rows[0].id;

  await page.locator(`#candidate-${candidateId}`).locator('select[name="stage"]').selectOption("SCREENING");
  await page.waitForLoadState("networkidle");

  const afterMove = await pool.query<{ taskToken: string | null; taskInviteSentAt: Date | null }>(
    `SELECT "taskToken", "taskInviteSentAt" FROM "Candidate" WHERE id = $1`,
    [candidateId],
  );
  expect(afterMove.rows[0].taskToken).not.toBeNull();
  expect(afterMove.rows[0].taskInviteSentAt).not.toBeNull();
  const taskToken = afterMove.rows[0].taskToken!;

  // The card shows the invite was sent, and the role page's own Screening column surfaces it too.
  await expect(page.locator(`#candidate-${candidateId}`).getByText("Resend task invite")).toBeVisible();
  await expect(page.locator(`#candidate-${candidateId}`).getByText("Not submitted yet")).toBeVisible();

  // Candidate follows the link (a fresh, unauthenticated browser context -- this is a public page).
  const candidatePage = await context.newPage();
  await candidatePage.goto(`/task/${taskToken}`);
  await expect(candidatePage.getByText("ZZTEST Task Question")).toBeVisible();
  await candidatePage.locator('textarea[name^="answer_"], input[name^="answer_"]').first().fill("My task answer");
  await candidatePage.getByRole("button", { name: "Submit" }).click();
  await expect(candidatePage.getByText("Task submitted")).toBeVisible();

  const answer = await pool.query<{ value: string }>(
    `SELECT ca.value FROM "CandidateAnswer" ca
     JOIN "RoleQuestion" rq ON rq.id = ca."roleQuestionId"
     WHERE ca."candidateId" = $1 AND rq.label = 'ZZTEST Task Question'`,
    [candidateId],
  );
  expect(answer.rows).toHaveLength(1);
  expect(answer.rows[0].value).toBe("My task answer");

  // Visiting the link again shows the "already submitted" state rather than the form again.
  await candidatePage.goto(`/task/${taskToken}`);
  await expect(candidatePage.getByText(/already submitted/)).toBeVisible();
  await candidatePage.close();

  // Back in Ops, the card now shows it was submitted, and the answer shows up on the candidate.
  await page.reload();
  await expect(page.locator(`#candidate-${candidateId}`).getByText("Submitted", { exact: true })).toBeVisible();
  await page.locator(`#candidate-${candidateId}`).getByRole("button", { name: "ZZTEST Task Candidate" }).click();
  await expect(page.getByText("Filtering task answers")).toBeVisible();
  await expect(page.getByText("My task answer")).toBeVisible();

  await cleanupZzTestCandidates(role.id);
  await cleanupZzTestTaskQuestions(role.id);
});

test("filtering task: Ops can grab the link themselves for a candidate with no email on file", async ({ page }) => {
  const role = await findSeededRole();
  await cleanupZzTestCandidates(role.id);
  await cleanupZzTestTaskQuestions(role.id);

  await page.goto(`/ops/recruitment/${role.id}`);

  const taskSection = page.locator("details", { hasText: "Filtering task" });
  await taskSection.locator("summary").click();
  await page.locator("#taskLabel").fill("ZZTEST Task Question");
  await taskSection.getByRole("button", { name: "Add question" }).click();
  await expect(taskSection.getByText("ZZTEST Task Question").first()).toBeVisible();

  // No email on file -- the automated invite can't be sent, but the link should still be
  // gettable for Ops to paste into a WhatsApp message or wherever else they reach this candidate.
  await page.getByText("+ Add a candidate manually").click();
  await page.getByLabel("Name").fill("ZZTEST No Email Candidate");
  await page.getByRole("button", { name: "Add candidate" }).click();
  await expect(page.getByRole("button", { name: "ZZTEST No Email Candidate" })).toBeVisible();

  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM "Candidate" WHERE "openRoleId" = $1 AND name = $2`,
    [role.id, "ZZTEST No Email Candidate"],
  );
  const candidateId = rows[0].id;

  await page.locator(`#candidate-${candidateId}`).locator('select[name="stage"]').selectOption("SCREENING");
  await page.waitForLoadState("networkidle");

  const card = page.locator(`#candidate-${candidateId}`);
  await expect(card.getByText(/No email on file/)).toBeVisible();
  await card.getByRole("button", { name: "Get task link to send myself" }).click();
  await expect(card.getByRole("button", { name: "Copy link" })).toBeVisible();

  const afterGet = await pool.query<{ taskToken: string | null }>(
    `SELECT "taskToken" FROM "Candidate" WHERE id = $1`,
    [candidateId],
  );
  expect(afterGet.rows[0].taskToken).not.toBeNull();

  await cleanupZzTestCandidates(role.id);
  await cleanupZzTestTaskQuestions(role.id);
});

test("Ops can move every still-Applied candidate to Screening in one go", async ({ page }) => {
  const role = await findSeededRole();
  await cleanupZzTestCandidates(role.id);
  await cleanupZzTestTaskQuestions(role.id);

  await page.goto(`/ops/recruitment/${role.id}`);

  const taskSection = page.locator("details", { hasText: "Filtering task" });
  await taskSection.locator("summary").click();
  await page.locator("#taskLabel").fill("ZZTEST Task Question");
  await taskSection.getByRole("button", { name: "Add question" }).click();
  await expect(taskSection.getByText("ZZTEST Task Question").first()).toBeVisible();

  await page.getByText("+ Add a candidate manually").click();
  await page.getByLabel("Name").fill("ZZTEST Bulk With Email");
  await page.getByLabel("Email (optional)").fill("zztest-bulk-email@example.com");
  await page.getByRole("button", { name: "Add candidate" }).click();
  await expect(page.getByRole("button", { name: "ZZTEST Bulk With Email" })).toBeVisible();

  // The "+ Add a candidate manually" details block is already open from the add above --
  // clicking it again would toggle it closed instead of opening it.
  await page.getByLabel("Name").fill("ZZTEST Bulk No Email");
  await page.getByRole("button", { name: "Add candidate" }).click();
  await expect(page.getByRole("button", { name: "ZZTEST Bulk No Email" })).toBeVisible();

  // This moves EVERY still-Applied candidate for the role, seeded ones included -- snapshot
  // what else that is before clicking, so it can all be put back afterward (stage, and the
  // task-invite bookkeeping the bulk move would also set) instead of left shuffled.
  const otherApplied = await pool.query<{ id: string; stage: string; taskInviteSentAt: Date | null; taskToken: string | null }>(
    `SELECT id, stage, "taskInviteSentAt", "taskToken" FROM "Candidate"
     WHERE "openRoleId" = $1 AND stage = 'APPLIED' AND name NOT LIKE 'ZZTEST%'`,
    [role.id],
  );

  // Everything from here on touches real, shared seed data (every other still-Applied
  // candidate gets moved too) -- restoring it in `finally` means a failed assertion below
  // can't leave it shuffled for every other test that relies on the seed being as-seeded.
  try {
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: /^Move all \d+ applied to Screening$/ }).click();
    // The button only shows while there's still someone Applied -- its disappearance means
    // the bulk move (and the page's revalidation) has actually gone through, not just clicked.
    await expect(page.getByRole("button", { name: /^Move all \d+ applied to Screening$/ })).not.toBeVisible();

    const { rows } = await pool.query<{ name: string; stage: string; taskInviteSentAt: Date | null }>(
      `SELECT name, stage, "taskInviteSentAt" FROM "Candidate"
       WHERE "openRoleId" = $1 AND name IN ('ZZTEST Bulk With Email', 'ZZTEST Bulk No Email')`,
      [role.id],
    );
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.stage).toBe("SCREENING");
    }
    expect(rows.find((r) => r.name === "ZZTEST Bulk With Email")!.taskInviteSentAt).not.toBeNull();
    expect(rows.find((r) => r.name === "ZZTEST Bulk No Email")!.taskInviteSentAt).toBeNull();
  } finally {
    for (const r of otherApplied.rows) {
      await pool.query(
        `UPDATE "Candidate" SET stage = $2, "taskInviteSentAt" = $3, "taskToken" = $4 WHERE id = $1`,
        [r.id, r.stage, r.taskInviteSentAt, r.taskToken],
      );
    }
    await cleanupZzTestCandidates(role.id);
    await cleanupZzTestTaskQuestions(role.id);
  }
});

test("shareable task link: a new visitor creates a candidate, an existing applicant's email attaches instead", async ({
  page,
  context,
}) => {
  const role = await findSeededRole();
  await cleanupZzTestCandidates(role.id);
  await cleanupZzTestTaskQuestions(role.id);

  await page.goto(`/ops/recruitment/${role.id}`);

  const taskSection = page.locator("details", { hasText: "Filtering task" });
  await taskSection.locator("summary").click();
  await page.locator("#taskLabel").fill("ZZTEST Task Question");
  await taskSection.getByRole("button", { name: "Add question" }).click();
  await expect(taskSection.getByText("ZZTEST Task Question").first()).toBeVisible();

  // An existing applicant, added before this test, who never went near the task flow yet.
  await page.getByText("+ Add a candidate manually").click();
  await page.getByLabel("Name").fill("ZZTEST Existing Applicant");
  await page.getByLabel("Email (optional)").fill("zztest-existing@example.com");
  await page.getByRole("button", { name: "Add candidate" }).click();
  await expect(page.getByRole("button", { name: "ZZTEST Existing Applicant" })).toBeVisible();

  const before = await pool.query<{ id: string }>(
    `SELECT id FROM "Candidate" WHERE "openRoleId" = $1 AND name = $2`,
    [role.id, "ZZTEST Existing Applicant"],
  );
  const existingCandidateId = before.rows[0].id;

  // Grab the shareable link shown in the Filtering task section.
  const copyButton = taskSection.getByRole("button", { name: "Copy link" });
  await expect(copyButton).toBeVisible();

  // A brand new visitor, not on file at all yet.
  const newVisitorPage = await context.newPage();
  await newVisitorPage.goto(`/${role.companySlug}/task/${role.slug}`);
  await newVisitorPage.getByLabel("Full name").fill("ZZTEST New Visitor");
  await newVisitorPage.getByLabel("Email").fill("zztest-new-visitor@example.com");
  await newVisitorPage.locator('textarea[name^="answer_"], input[name^="answer_"]').first().fill("New visitor answer");
  await newVisitorPage.getByRole("button", { name: "Submit" }).click();
  await expect(newVisitorPage.getByText("Task submitted")).toBeVisible();
  await newVisitorPage.close();

  const created = await pool.query<{ id: string; stage: string; source: string }>(
    `SELECT id, stage, source FROM "Candidate" WHERE "openRoleId" = $1 AND email = $2`,
    [role.id, "zztest-new-visitor@example.com"],
  );
  expect(created.rows).toHaveLength(1);
  expect(created.rows[0].stage).toBe("SCREENING");
  expect(created.rows[0].source).toBe("MASY_SOURCED");

  // The existing applicant uses the same link with their own email -- answers attach to their
  // existing record rather than creating a duplicate candidate.
  const existingVisitorPage = await context.newPage();
  await existingVisitorPage.goto(`/${role.companySlug}/task/${role.slug}`);
  await existingVisitorPage.getByLabel("Full name").fill("ZZTEST Existing Applicant");
  await existingVisitorPage.getByLabel("Email").fill("zztest-existing@example.com");
  await existingVisitorPage
    .locator('textarea[name^="answer_"], input[name^="answer_"]')
    .first()
    .fill("Existing applicant answer");
  await existingVisitorPage.getByRole("button", { name: "Submit" }).click();
  await expect(existingVisitorPage.getByText("Task submitted")).toBeVisible();
  await existingVisitorPage.close();

  const stillOne = await pool.query<{ id: string }>(
    `SELECT id FROM "Candidate" WHERE "openRoleId" = $1 AND email = $2`,
    [role.id, "zztest-existing@example.com"],
  );
  expect(stillOne.rows).toHaveLength(1);
  expect(stillOne.rows[0].id).toBe(existingCandidateId);

  const answer = await pool.query<{ value: string }>(
    `SELECT ca.value FROM "CandidateAnswer" ca
     JOIN "RoleQuestion" rq ON rq.id = ca."roleQuestionId"
     WHERE ca."candidateId" = $1 AND rq.label = 'ZZTEST Task Question'`,
    [existingCandidateId],
  );
  expect(answer.rows).toHaveLength(1);
  expect(answer.rows[0].value).toBe("Existing applicant answer");

  await cleanupZzTestCandidates(role.id);
  await cleanupZzTestTaskQuestions(role.id);
});

test("shareable task link: shows a live countdown, and the window expires after 48 hours", async ({ page }) => {
  const role = await findSeededRole();
  await cleanupZzTestCandidates(role.id);
  await cleanupZzTestTaskQuestions(role.id);

  await page.goto(`/ops/recruitment/${role.id}`);
  const taskSection = page.locator("details", { hasText: "Filtering task" });
  await taskSection.locator("summary").click();
  await page.locator("#taskLabel").fill("ZZTEST Task Question");
  await taskSection.getByRole("button", { name: "Add question" }).click();
  await expect(taskSection.getByText("ZZTEST Task Question").first()).toBeVisible();

  await page.goto(`/${role.companySlug}/task/${role.slug}`);
  await expect(page.getByText(/Time remaining:/)).toBeVisible();
  await expect(page.getByLabel("Full name")).toBeVisible();

  // Simulate this browser having first opened the link 49 hours ago -- past the 48-hour window.
  const storageKey = `masy-task-opened:${role.companySlug}/${role.slug}`;
  await page.evaluate((key) => {
    window.localStorage.setItem(key, String(Date.now() - 49 * 60 * 60 * 1000));
  }, storageKey);
  await page.reload();

  await expect(page.getByText(/window has passed/)).toBeVisible();
  await expect(page.getByLabel("Full name")).not.toBeVisible();

  await cleanupZzTestCandidates(role.id);
  await cleanupZzTestTaskQuestions(role.id);
});

test("shareable task link groups questions by section, same as the application form does", async ({ page }) => {
  const role = await findSeededRole();
  await cleanupZzTestCandidates(role.id);
  await cleanupZzTestTaskQuestions(role.id);
  await cleanupZzTestTaskSections(role.id);

  await page.goto(`/ops/recruitment/${role.id}`);
  const taskSection = page.locator("details", { hasText: "Filtering task" });
  await taskSection.locator("summary").click();

  await page.locator("#taskSectionTitle").fill("ZZTEST Task Section");
  await taskSection.getByRole("button", { name: "Add section" }).click();
  await expect(taskSection.getByText("ZZTEST Task Section").first()).toBeVisible();

  // One ungrouped question, and one inside the new section.
  await page.locator("#taskLabel").fill("ZZTEST Ungrouped Question");
  await taskSection.getByRole("button", { name: "Add question" }).click();
  await expect(taskSection.getByText("ZZTEST Ungrouped Question").first()).toBeVisible();

  await page.locator("#taskLabel").fill("ZZTEST Grouped Question");
  await page.locator("#taskSectionId").selectOption({ label: "ZZTEST Task Section" });
  await taskSection.getByRole("button", { name: "Add question" }).click();
  await expect(taskSection.getByText("ZZTEST Grouped Question").first()).toBeVisible();

  await page.goto(`/${role.companySlug}/task/${role.slug}`);
  await expect(page.getByText("ZZTEST Task Section")).toBeVisible();
  await expect(page.getByText("ZZTEST Ungrouped Question")).toBeVisible();
  await expect(page.getByText("ZZTEST Grouped Question")).toBeVisible();

  // The grouped question's heading should actually come after the section label in the DOM,
  // not just appear somewhere on the page -- loosely checks the grouping rendered correctly.
  // Lowercased because the section heading is styled with CSS text-transform: uppercase, which
  // `innerText` reflects (unlike Playwright's own text-matching locators).
  const bodyText = (await page.locator("body").innerText()).toLowerCase();
  const sectionIndex = bodyText.indexOf("zztest task section");
  const groupedIndex = bodyText.indexOf("zztest grouped question");
  expect(sectionIndex).toBeGreaterThan(-1);
  expect(groupedIndex).toBeGreaterThan(sectionIndex);

  await cleanupZzTestCandidates(role.id);
  await cleanupZzTestTaskQuestions(role.id);
  await cleanupZzTestTaskSections(role.id);
});

test("submitting the task auto-advances an Applied candidate to Screening, but never pulls someone back", async ({
  page,
  context,
}) => {
  const role = await findSeededRole();
  await cleanupZzTestCandidates(role.id);
  await cleanupZzTestTaskQuestions(role.id);

  await page.goto(`/ops/recruitment/${role.id}`);
  const taskSection = page.locator("details", { hasText: "Filtering task" });
  await taskSection.locator("summary").click();
  await page.locator("#taskLabel").fill("ZZTEST Task Question");
  await taskSection.getByRole("button", { name: "Add question" }).click();
  await expect(taskSection.getByText("ZZTEST Task Question").first()).toBeVisible();

  await page.getByText("+ Add a candidate manually").click();
  await page.getByLabel("Name").fill("ZZTEST Still Applied");
  await page.getByLabel("Email (optional)").fill("zztest-still-applied@example.com");
  await page.getByRole("button", { name: "Add candidate" }).click();
  await expect(page.getByRole("button", { name: "ZZTEST Still Applied" })).toBeVisible();

  const { rows } = await pool.query<{ id: string; stage: string }>(
    `SELECT id, stage FROM "Candidate" WHERE "openRoleId" = $1 AND name = 'ZZTEST Still Applied'`,
    [role.id],
  );
  expect(rows[0].stage).toBe("APPLIED");
  const candidateId = rows[0].id;

  // Someone handed them a personal task link directly (e.g. via "Get task link") without first
  // moving them to Screening through the pipeline -- simulated here by setting the token
  // straight in the DB, since the UI only offers that button once already in Screening.
  const token = `zztest-token-${candidateId}`;
  await pool.query(`UPDATE "Candidate" SET "taskToken" = $2 WHERE id = $1`, [candidateId, token]);

  const candidatePage = await context.newPage();
  await candidatePage.goto(`/task/${token}`);
  await candidatePage.locator('textarea[name^="answer_"], input[name^="answer_"]').first().fill("Still applied answer");
  await candidatePage.getByRole("button", { name: "Submit" }).click();
  await expect(candidatePage.getByText("Task submitted")).toBeVisible();
  await candidatePage.close();

  const afterSubmit = await pool.query<{ stage: string }>(`SELECT stage FROM "Candidate" WHERE id = $1`, [candidateId]);
  expect(afterSubmit.rows[0].stage).toBe("SCREENING");

  // Someone already further along (e.g. Offer) submitting a stray/late task link must not be
  // pulled backward to Screening.
  await pool.query(`UPDATE "Candidate" SET stage = 'OFFER', "taskSubmittedAt" = NULL WHERE id = $1`, [candidateId]);
  const candidatePage2 = await context.newPage();
  await candidatePage2.goto(`/task/${token}`);
  await candidatePage2.locator('textarea[name^="answer_"], input[name^="answer_"]').first().fill("Resubmitted answer");
  await candidatePage2.getByRole("button", { name: "Submit" }).click();
  await expect(candidatePage2.getByText("Task submitted")).toBeVisible();
  await candidatePage2.close();

  const afterResubmit = await pool.query<{ stage: string }>(`SELECT stage FROM "Candidate" WHERE id = $1`, [candidateId]);
  expect(afterResubmit.rows[0].stage).toBe("OFFER");

  await cleanupZzTestCandidates(role.id);
  await cleanupZzTestTaskQuestions(role.id);
});

test("the applicant detail page separates original application answers from filtering task answers", async ({
  page,
  context,
}) => {
  const role = await findSeededRole();
  await cleanupZzTestCandidates(role.id);
  await cleanupZzTestTaskQuestions(role.id);

  await page.goto(`/ops/recruitment/${role.id}`);
  const taskSection = page.locator("details", { hasText: "Filtering task" });
  await taskSection.locator("summary").click();
  await page.locator("#taskLabel").fill("ZZTEST Task Question");
  await taskSection.getByRole("button", { name: "Add question" }).click();
  await expect(taskSection.getByText("ZZTEST Task Question").first()).toBeVisible();

  await page.getByText("+ Add a candidate manually").click();
  await page.getByLabel("Name").fill("ZZTEST Detail Page Candidate");
  await page.getByLabel("Email (optional)").fill("zztest-detail-page@example.com");
  await page.getByLabel("Notes (optional)").fill("ZZTEST notes about them");
  await page.getByRole("button", { name: "Add candidate" }).click();
  await expect(page.getByRole("button", { name: "ZZTEST Detail Page Candidate" })).toBeVisible();

  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM "Candidate" WHERE "openRoleId" = $1 AND name = 'ZZTEST Detail Page Candidate'`,
    [role.id],
  );
  const candidateId = rows[0].id;

  const token = `zztest-detail-token-${candidateId}`;
  await pool.query(`UPDATE "Candidate" SET "taskToken" = $2 WHERE id = $1`, [candidateId, token]);
  const candidatePage = await context.newPage();
  await candidatePage.goto(`/task/${token}`);
  await candidatePage.locator('textarea[name^="answer_"], input[name^="answer_"]').first().fill("My task submission");
  await candidatePage.getByRole("button", { name: "Submit" }).click();
  await expect(candidatePage.getByText("Task submitted")).toBeVisible();
  await candidatePage.close();

  await page.goto(`/ops/applicants/${candidateId}`);
  await expect(page.getByText("Application", { exact: true })).toBeVisible();
  await expect(page.getByText("ZZTEST notes about them")).toBeVisible();
  await expect(page.getByText("Filtering task answers")).toBeVisible();
  await expect(page.getByText("My task submission")).toBeVisible();

  // The notes (application-side) must appear before the task-answers heading in the DOM.
  const bodyText = await page.locator("body").innerText();
  const notesIndex = bodyText.indexOf("ZZTEST notes about them");
  const taskHeadingIndex = bodyText.toLowerCase().indexOf("filtering task answers");
  expect(notesIndex).toBeGreaterThan(-1);
  expect(taskHeadingIndex).toBeGreaterThan(notesIndex);

  await cleanupZzTestCandidates(role.id);
  await cleanupZzTestTaskQuestions(role.id);
});

test("the Applicants page can filter to everyone who has (or hasn't) done the filtering task", async ({ page }) => {
  const role = await findSeededRole();
  await cleanupZzTestCandidates(role.id);

  await pool.query(
    `INSERT INTO "Candidate" (id, "openRoleId", name, email, stage, source, "taskInviteSentAt", "taskSubmittedAt", "createdAt", "updatedAt")
     VALUES
       (gen_random_uuid()::text, $1, 'ZZTEST Task Not Sent', 'zztest-not-sent@example.com', 'APPLIED', 'WEBSITE', NULL, NULL, now(), now()),
       (gen_random_uuid()::text, $1, 'ZZTEST Task Sent Only', 'zztest-sent-only@example.com', 'SCREENING', 'WEBSITE', now(), NULL, now(), now()),
       (gen_random_uuid()::text, $1, 'ZZTEST Task Submitted', 'zztest-submitted@example.com', 'SCREENING', 'WEBSITE', now(), now(), now(), now())`,
    [role.id],
  );

  await page.goto(`/ops/applicants?q=ZZTEST+Task&task=submitted`);
  await expect(page.getByText("ZZTEST Task Submitted").last()).toBeVisible();
  await expect(page.getByText("ZZTEST Task Sent Only")).not.toBeVisible();
  await expect(page.getByText("ZZTEST Task Not Sent")).not.toBeVisible();

  await page.goto(`/ops/applicants?q=ZZTEST+Task&task=sent`);
  await expect(page.getByText("ZZTEST Task Sent Only").last()).toBeVisible();
  await expect(page.getByText("ZZTEST Task Submitted")).not.toBeVisible();
  await expect(page.getByText("ZZTEST Task Not Sent")).not.toBeVisible();

  await page.goto(`/ops/applicants?q=ZZTEST+Task&task=not_sent`);
  await expect(page.getByText("ZZTEST Task Not Sent").last()).toBeVisible();
  await expect(page.getByText("ZZTEST Task Sent Only")).not.toBeVisible();
  await expect(page.getByText("ZZTEST Task Submitted")).not.toBeVisible();

  await cleanupZzTestCandidates(role.id);
});

test("the Applicants page can bulk-move everyone who's done the task but is still stuck at Applied", async ({
  page,
}) => {
  const role = await findSeededRole();
  await cleanupZzTestCandidates(role.id);

  const before = await pool.query<{ count: string }>(
    `SELECT count(*) FROM "Candidate" WHERE "taskSubmittedAt" IS NOT NULL AND stage = 'APPLIED'`,
  );
  expect(before.rows[0].count).toBe("0");

  await pool.query(
    `INSERT INTO "Candidate" (id, "openRoleId", name, email, stage, source, "taskInviteSentAt", "taskSubmittedAt", "createdAt", "updatedAt")
     VALUES (gen_random_uuid()::text, $1, 'ZZTEST Stuck At Applied', 'zztest-stuck@example.com', 'APPLIED', 'WEBSITE', now(), now(), now(), now())`,
    [role.id],
  );

  await page.goto("/ops/applicants");
  const bulkButton = page.getByRole("button", { name: "Move 1 task-done to Screening" });
  await expect(bulkButton).toBeVisible();

  page.once("dialog", (dialog) => dialog.accept());
  await bulkButton.click();
  await expect(bulkButton).not.toBeVisible();

  const after = await pool.query<{ stage: string }>(
    `SELECT stage FROM "Candidate" WHERE "openRoleId" = $1 AND name = 'ZZTEST Stuck At Applied'`,
    [role.id],
  );
  expect(after.rows[0].stage).toBe("SCREENING");

  await cleanupZzTestCandidates(role.id);
});
