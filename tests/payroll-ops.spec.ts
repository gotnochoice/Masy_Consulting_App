import { test, expect } from "@playwright/test";
import { OPS_LOGIN, pool } from "./helpers";
import { currentMonthValue } from "@/lib/payroll";

// Fixed to February 2021 throughout (28 calendar days, so fractions come out clean) so the
// expected day counts don't depend on whatever "today" happens to be when this suite runs --
// see tests/payroll.spec.ts for the underlying calculateProratedPay unit tests this exercises
// end to end, through the real page and CSV export.

async function makeEmployee(opts: {
  name: string;
  status: "ACTIVE" | "OFFBOARDED";
  startDate: string;
  offboardedAt?: string | Date;
  salary: number;
  dataAllowance: number;
}) {
  const { rows: orgRows } = await pool.query<{ id: string }>(`SELECT id FROM "ClientOrg" WHERE slug = 'lagos-bites-catering'`);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO "Employee" (id, "clientOrgId", name, "roleTitle", email, "startDate", status, "offboardedAt", salary, "dataAllowance", "bankAccountNumber", "createdAt", "updatedAt")
     VALUES (gen_random_uuid()::text, $1, $2, 'ZZTEST Role', $3, $4::date, $5, $6, $7, $8, '0123456789', now(), now())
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

test("payroll for a given month prorates salary and data allowance together, and excludes anyone offboarded more than a week ago", async ({ page }) => {
  await makeEmployee({ name: "ZZTEST Full Month", status: "ACTIVE", startDate: "2019-01-01", salary: 100_000, dataAllowance: 10_000 });
  // Starts Feb 15 -- the last 14 of 28 calendar days, exactly half the month.
  await makeEmployee({ name: "ZZTEST New Hire", status: "ACTIVE", startDate: "2021-02-15", salary: 100_000, dataAllowance: 10_000 });
  // Worked part of February 2021, but that's years before "now" -- long past the one-week
  // grace period, so this no longer shows even though their employment overlapped this period.
  await makeEmployee({ name: "ZZTEST Old Leaver", status: "OFFBOARDED", startDate: "2019-01-01", offboardedAt: "2021-02-14", salary: 100_000, dataAllowance: 10_000 });
  // Left in January -- shouldn't appear in February's payroll at all (never overlapped it).
  await makeEmployee({ name: "ZZTEST Past Leaver", status: "OFFBOARDED", startDate: "2019-01-01", offboardedAt: "2021-01-15", salary: 100_000, dataAllowance: 10_000 });

  await page.goto("/login");
  await page.getByLabel("Email").fill(OPS_LOGIN.email);
  await page.getByLabel("Password", { exact: true }).fill(OPS_LOGIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/ops/);

  await page.goto("/ops/payroll?month=2021-02");
  await page.waitForLoadState("networkidle");

  await expect(page.getByText("ZZTEST Past Leaver")).toHaveCount(0);
  await expect(page.getByText("ZZTEST Old Leaver")).toHaveCount(0);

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

  // Total payroll for the month is just these two -- the leavers contribute nothing. Seeded
  // fixture employees have no salary/allowance set, so they contribute nothing either.
  const totalCard = page.locator("div.min-w-0", { has: page.getByText("Payroll for February 2021") });
  await expect(totalCard.getByText(/165,000/)).toBeVisible(); // 110,000 + 55,000

  const csv = await page.request.get("/ops/payroll/export?month=2021-02");
  expect(csv.status()).toBe(200);
  const body = await csv.text();
  expect(body).toContain("ZZTEST Full Month");
  expect(body).not.toContain("ZZTEST Past Leaver");
  expect(body).not.toContain("ZZTEST Old Leaver");
  expect(body).toMatch(/ZZTEST New Hire,ZZTEST Role,14,28,50000,100000,5000,10000,55000/);
});

test("someone offboarded within the last week still shows for their final pay, until Ops removes them", async ({ page }) => {
  const monthValue = currentMonthValue();
  await makeEmployee({
    name: "ZZTEST Recent Leaver",
    status: "OFFBOARDED",
    startDate: "2019-01-01",
    offboardedAt: new Date(), // today -- always within both the grace period and this period
    salary: 100_000,
    dataAllowance: 10_000,
  });

  await page.goto("/login");
  await page.getByLabel("Email").fill(OPS_LOGIN.email);
  await page.getByLabel("Password", { exact: true }).fill(OPS_LOGIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/ops/);

  await page.goto(`/ops/payroll?month=${monthValue}`);
  await page.waitForLoadState("networkidle");

  const row = page.locator("tr", { has: page.getByText("ZZTEST Recent Leaver", { exact: true }) });
  await expect(row).toBeVisible();

  // Ops decides their final pay has already gone out and clicks the row's remove button --
  // they drop off immediately, without waiting for the week to pass on its own.
  await row.getByRole("button", { name: "Remove from payroll" }).click();
  await page.waitForTimeout(500);
  await expect(page.getByText("ZZTEST Recent Leaver")).toHaveCount(0);

  // A fresh load confirms it stuck (removedFromPayrollAt persisted), not just a client-side hide.
  await page.reload();
  await expect(page.getByText("ZZTEST Recent Leaver")).toHaveCount(0);
});
