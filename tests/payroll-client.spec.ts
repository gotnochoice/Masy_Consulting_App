import { test, expect } from "@playwright/test";
import { CLIENT_LOGIN, pool } from "./helpers";

// Mirrors tests/payroll-ops.spec.ts for the client-facing read-only view: same eligibility rules
// (calendar-day proration, offboarded-within-the-last-week still shown for their final pay),
// just no edit controls or CSV export. Fixed to February 2021 (28 calendar days, and long enough
// ago that anyone "offboarded" there is well past the one-week grace period regardless of when
// this suite runs) so the fractions come out clean.

async function makeEmployee(opts: { name: string; status: "ACTIVE" | "OFFBOARDED"; startDate: string; offboardedAt?: string; salary: number; dataAllowance: number }) {
  const { rows: orgRows } = await pool.query<{ id: string }>(`SELECT id FROM "ClientOrg" WHERE slug = 'lagos-bites-catering'`);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO "Employee" (id, "clientOrgId", name, "roleTitle", email, "startDate", status, "offboardedAt", salary, "dataAllowance", "bankAccountNumber", "createdAt", "updatedAt")
     VALUES (gen_random_uuid()::text, $1, $2, 'ZZTEST Role', $3, $4::date, $5, $6::date, $7, $8, '0123456789', now(), now())
     RETURNING id`,
    [
      orgRows[0].id,
      opts.name,
      `zztest-payroll-client-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
      opts.startDate,
      opts.status,
      opts.offboardedAt ?? null,
      opts.salary,
      opts.dataAllowance,
    ],
  );
  return rows[0].id;
}

async function cleanup() {
  await pool.query(`DELETE FROM "Employee" WHERE name LIKE 'ZZTEST%'`);
}

test.afterEach(cleanup);

test("client payroll page prorates salary and data allowance for the selected month, scoped to their own org", async ({ page }) => {
  await makeEmployee({ name: "ZZTEST Full Month", status: "ACTIVE", startDate: "2019-01-01", salary: 100_000, dataAllowance: 10_000 });
  // Starts Feb 15 -- the last 14 of 28 calendar days, exactly half the month.
  await makeEmployee({ name: "ZZTEST New Hire", status: "ACTIVE", startDate: "2021-02-15", salary: 100_000, dataAllowance: 10_000 });
  // Left in January -- shouldn't appear in February's payroll at all.
  await makeEmployee({ name: "ZZTEST Past Leaver", status: "OFFBOARDED", startDate: "2019-01-01", offboardedAt: "2021-01-15", salary: 100_000, dataAllowance: 10_000 });
  // Worked part of February 2021, but years before "now" -- past the one-week grace period,
  // so this doesn't show even though their employment did overlap this period.
  await makeEmployee({ name: "ZZTEST Old Leaver", status: "OFFBOARDED", startDate: "2019-01-01", offboardedAt: "2021-02-14", salary: 100_000, dataAllowance: 10_000 });

  await page.goto("/login");
  await page.getByLabel("Email").fill(CLIENT_LOGIN.email);
  await page.getByLabel("Password", { exact: true }).fill(CLIENT_LOGIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/client/);

  await page.goto("/client/payroll?month=2021-02");
  await page.waitForLoadState("networkidle");

  await expect(page.getByText("ZZTEST Past Leaver")).toHaveCount(0);
  await expect(page.getByText("ZZTEST Old Leaver")).toHaveCount(0);

  const fullMonthRow = page.locator("tr", { has: page.getByText("ZZTEST Full Month", { exact: true }) });
  await expect(fullMonthRow.getByText("28/28")).toBeVisible();
  await expect(fullMonthRow.getByText("Prorated")).toHaveCount(0);
  await expect(fullMonthRow.getByText(/110,000/)).toBeVisible(); // total pay, unprorated

  const newHireRow = page.locator("tr", { has: page.getByText("ZZTEST New Hire", { exact: true }) });
  await expect(newHireRow.getByText("14/28")).toBeVisible();
  await expect(newHireRow.getByText("Prorated")).toBeVisible();
  await expect(newHireRow.getByText(/55,000/)).toBeVisible(); // prorated total pay

  const totalCard = page.locator("div.min-w-0", { has: page.getByText("Payroll for February 2021") });
  await expect(totalCard.getByText(/165,000/)).toBeVisible(); // 110,000 + 55,000
});
