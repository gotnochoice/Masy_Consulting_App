import { test, expect } from "@playwright/test";
import { OPS_LOGIN, pool } from "./helpers";

// Fixed to February 2021 throughout (28 calendar days, so fractions come out clean) so the
// expected day counts don't depend on whatever "today" happens to be when this suite runs --
// see tests/payroll.spec.ts for the underlying calculateProratedPay unit tests this exercises
// end to end, through the real page and CSV export.

async function makeEmployee(opts: {
  name: string;
  status: "ACTIVE" | "OFFBOARDED";
  startDate: string;
  offboardedAt?: string;
  salary: number;
  dataAllowance: number;
}) {
  const { rows: orgRows } = await pool.query<{ id: string }>(`SELECT id FROM "ClientOrg" WHERE slug = 'lagos-bites-catering'`);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO "Employee" (id, "clientOrgId", name, "roleTitle", email, "startDate", status, "offboardedAt", salary, "dataAllowance", "bankAccountNumber", "createdAt", "updatedAt")
     VALUES (gen_random_uuid()::text, $1, $2, 'ZZTEST Role', $3, $4::date, $5, $6::date, $7, $8, '0123456789', now(), now())
     RETURNING id`,
    [
      orgRows[0].id,
      opts.name,
      `zztest-payroll-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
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

test("payroll for a given month prorates salary and data allowance together, and includes anyone offboarded during it", async ({ page }) => {
  await makeEmployee({ name: "ZZTEST Full Month", status: "ACTIVE", startDate: "2019-01-01", salary: 100_000, dataAllowance: 10_000 });
  // Starts Feb 15 -- the last 14 of 28 calendar days, exactly half the month.
  await makeEmployee({ name: "ZZTEST New Hire", status: "ACTIVE", startDate: "2021-02-15", salary: 100_000, dataAllowance: 10_000 });
  // Employed well before the period; offboarded Feb 14 -- the first 14 of 28 calendar days.
  await makeEmployee({ name: "ZZTEST Leaver", status: "OFFBOARDED", startDate: "2019-01-01", offboardedAt: "2021-02-14", salary: 100_000, dataAllowance: 10_000 });
  // Left in January -- shouldn't appear in February's payroll at all.
  await makeEmployee({ name: "ZZTEST Past Leaver", status: "OFFBOARDED", startDate: "2019-01-01", offboardedAt: "2021-01-15", salary: 100_000, dataAllowance: 10_000 });

  await page.goto("/login");
  await page.getByLabel("Email").fill(OPS_LOGIN.email);
  await page.getByLabel("Password", { exact: true }).fill(OPS_LOGIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/ops/);

  await page.goto("/ops/payroll?month=2021-02");
  await page.waitForLoadState("networkidle");

  await expect(page.getByText("ZZTEST Past Leaver")).toHaveCount(0);

  // "10,000" and "5,000" are also substrings of "110,000" and "55,000" respectively, so these
  // are anchored to digit boundaries to land on the one cell they're meant to, not both.
  const tenThousand = /(?<!\d)10,000(?!\d)/;
  const fiveThousand = /(?<!\d)5,000(?!\d)/;

  const fullMonthRow = page.locator("tr", { has: page.getByText("ZZTEST Full Month", { exact: true }) });
  await expect(fullMonthRow.getByText("28/28")).toBeVisible();
  await expect(fullMonthRow.getByText("Prorated")).toHaveCount(0);
  await expect(fullMonthRow.getByText(/100,000/)).toBeVisible(); // salary
  await expect(fullMonthRow.getByText(tenThousand)).toBeVisible(); // data allowance
  await expect(fullMonthRow.getByText(/110,000/)).toBeVisible(); // total pay

  const newHireRow = page.locator("tr", { has: page.getByText("ZZTEST New Hire", { exact: true }) });
  await expect(newHireRow.getByText("14/28")).toBeVisible();
  await expect(newHireRow.getByText("Prorated")).toBeVisible();
  await expect(newHireRow.getByText(/50,000/)).toBeVisible(); // prorated salary
  await expect(newHireRow.getByText(fiveThousand)).toBeVisible(); // prorated data allowance
  await expect(newHireRow.getByText(/55,000/)).toBeVisible(); // prorated total pay

  const leaverRow = page.locator("tr", { has: page.getByText("ZZTEST Leaver", { exact: true }) });
  await expect(leaverRow.getByText("14/28")).toBeVisible();
  await expect(leaverRow.getByText("Prorated")).toBeVisible();
  await expect(leaverRow.getByText(/50,000/)).toBeVisible();
  await expect(leaverRow.getByText(fiveThousand)).toBeVisible();
  await expect(leaverRow.getByText(/55,000/)).toBeVisible();

  // Total payroll for the month is the sum of each row's prorated total pay, not three full
  // salaries. Seeded fixture employees have no salary/allowance set, so they contribute nothing.
  const totalCard = page.locator("div.min-w-0", { has: page.getByText("Payroll for February 2021") });
  await expect(totalCard.getByText(/220,000/)).toBeVisible();

  const csv = await page.request.get("/ops/payroll/export?month=2021-02");
  expect(csv.status()).toBe(200);
  const body = await csv.text();
  expect(body).toContain("ZZTEST Full Month");
  expect(body).not.toContain("ZZTEST Past Leaver");
  expect(body).toMatch(/ZZTEST New Hire,ZZTEST Role,14,28,50000,100000,5000,10000,55000/);
  expect(body).toMatch(/ZZTEST Leaver,ZZTEST Role,14,28,50000,100000,5000,10000,55000/);
});
