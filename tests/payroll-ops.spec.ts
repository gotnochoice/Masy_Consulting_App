import { test, expect } from "@playwright/test";
import { OPS_LOGIN, pool } from "./helpers";

// Fixed to February 2021 throughout (28 days, starts on a Monday) so the expected working-day
// counts don't depend on whatever "today" happens to be when this suite runs -- see
// tests/payroll.spec.ts for the underlying calculateProratedPay unit tests this exercises
// end to end, through the real page and CSV export.

async function makeEmployee(opts: { name: string; status: "ACTIVE" | "OFFBOARDED"; startDate: string; offboardedAt?: string; salary: number }) {
  const { rows: orgRows } = await pool.query<{ id: string }>(`SELECT id FROM "ClientOrg" WHERE slug = 'lagos-bites-catering'`);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO "Employee" (id, "clientOrgId", name, "roleTitle", email, "startDate", status, "offboardedAt", salary, "bankAccountNumber", "createdAt", "updatedAt")
     VALUES (gen_random_uuid()::text, $1, $2, 'ZZTEST Role', $3, $4::date, $5, $6::date, $7, '0123456789', now(), now())
     RETURNING id`,
    [orgRows[0].id, opts.name, `zztest-payroll-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`, opts.startDate, opts.status, opts.offboardedAt ?? null, opts.salary],
  );
  return rows[0].id;
}

async function cleanup() {
  await pool.query(`DELETE FROM "Employee" WHERE name LIKE 'ZZTEST%'`);
}

test.afterEach(cleanup);

test("payroll for a given month prorates partial starts/leaves and includes anyone offboarded during it", async ({ page }) => {
  await makeEmployee({ name: "ZZTEST Full Month", status: "ACTIVE", startDate: "2019-01-01", salary: 100_000 });
  // Starts Monday Feb 22, 2021 -- the last full working week of the month (5 weekdays).
  await makeEmployee({ name: "ZZTEST New Hire", status: "ACTIVE", startDate: "2021-02-22", salary: 100_000 });
  // Employed well before the period; offboarded Friday Feb 5, 2021 -- the first working week.
  await makeEmployee({ name: "ZZTEST Leaver", status: "OFFBOARDED", startDate: "2019-01-01", offboardedAt: "2021-02-05", salary: 100_000 });
  // Left in January -- shouldn't appear in February's payroll at all.
  await makeEmployee({ name: "ZZTEST Past Leaver", status: "OFFBOARDED", startDate: "2019-01-01", offboardedAt: "2021-01-15", salary: 100_000 });

  await page.goto("/login");
  await page.getByLabel("Email").fill(OPS_LOGIN.email);
  await page.getByLabel("Password", { exact: true }).fill(OPS_LOGIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/ops/);

  await page.goto("/ops/payroll?month=2021-02");
  await page.waitForLoadState("networkidle");

  await expect(page.getByText("ZZTEST Past Leaver")).toHaveCount(0);

  const fullMonthRow = page.locator("tr", { has: page.getByText("ZZTEST Full Month", { exact: true }) });
  await expect(fullMonthRow.getByText("20/20")).toBeVisible();
  await expect(fullMonthRow.getByText("Prorated")).toHaveCount(0);
  await expect(fullMonthRow.getByText(/100,000/)).toBeVisible();

  const newHireRow = page.locator("tr", { has: page.getByText("ZZTEST New Hire", { exact: true }) });
  await expect(newHireRow.getByText("5/20")).toBeVisible();
  await expect(newHireRow.getByText("Prorated")).toBeVisible();
  await expect(newHireRow.getByText(/25,000/)).toBeVisible();

  const leaverRow = page.locator("tr", { has: page.getByText("ZZTEST Leaver", { exact: true }) });
  await expect(leaverRow.getByText("5/20")).toBeVisible();
  await expect(leaverRow.getByText("Prorated")).toBeVisible();
  await expect(leaverRow.getByText(/25,000/)).toBeVisible();

  // Total payroll for the month is the sum of each row's prorated pay, not three full salaries.
  // Seeded fixture employees have no salary set, so they contribute nothing to this total.
  const totalCard = page.locator("div.min-w-0", { has: page.getByText("Payroll for February 2021") });
  await expect(totalCard.getByText(/150,000/)).toBeVisible();

  const csv = await page.request.get("/ops/payroll/export?month=2021-02");
  expect(csv.status()).toBe(200);
  const body = await csv.text();
  expect(body).toContain("ZZTEST Full Month");
  expect(body).not.toContain("ZZTEST Past Leaver");
  expect(body).toMatch(/ZZTEST New Hire,ZZTEST Role,5,20,25000/);
  expect(body).toMatch(/ZZTEST Leaver,ZZTEST Role,5,20,25000/);
});
