import { test, expect } from "@playwright/test";
import { calculateProratedPay, payPeriodFor } from "@/lib/payroll";

// Pure logic, no server/DB/browser needed -- these don't take a `page` fixture.
// February 2021 is used throughout: exactly 28 calendar days, which makes the fractions clean.

test("payPeriodFor parses a YYYY-MM value into UTC period boundaries", () => {
  const { periodStart, periodEndExclusive } = payPeriodFor("2021-02");
  expect(periodStart.toISOString()).toBe("2021-02-01T00:00:00.000Z");
  expect(periodEndExclusive.toISOString()).toBe("2021-03-01T00:00:00.000Z");
});

test("a full month, active the whole time, is paid in full with no proration", () => {
  const { periodStart, periodEndExclusive } = payPeriodFor("2021-02");
  const pay = calculateProratedPay(100_000, 10_000, periodStart, periodEndExclusive, new Date("2020-01-01"), null);
  expect(pay.totalDays).toBe(28);
  expect(pay.daysPaid).toBe(28);
  expect(pay.isProrated).toBe(false);
  expect(pay.proratedSalary).toBe(100_000);
  expect(pay.proratedDataAllowance).toBe(10_000);
  expect(pay.totalPay).toBe(110_000);
});

test("a new hire starting mid-month has both salary and data allowance prorated from their start date", () => {
  const { periodStart, periodEndExclusive } = payPeriodFor("2021-02");
  // Starts Feb 15 -- the last 14 of 28 calendar days, exactly half the month.
  const pay = calculateProratedPay(100_000, 10_000, periodStart, periodEndExclusive, new Date("2021-02-15"), null);
  expect(pay.totalDays).toBe(28);
  expect(pay.daysPaid).toBe(14);
  expect(pay.isProrated).toBe(true);
  expect(pay.proratedSalary).toBe(50_000);
  expect(pay.proratedDataAllowance).toBe(5_000);
  expect(pay.totalPay).toBe(55_000);
});

test("someone offboarded mid-month has both prorated only up to their last day", () => {
  const { periodStart, periodEndExclusive } = payPeriodFor("2021-02");
  // Employed well before the period; offboarded Feb 14 -- the first 14 of 28 calendar days.
  const pay = calculateProratedPay(100_000, 10_000, periodStart, periodEndExclusive, new Date("2019-01-01"), new Date("2021-02-14"));
  expect(pay.totalDays).toBe(28);
  expect(pay.daysPaid).toBe(14);
  expect(pay.isProrated).toBe(true);
  expect(pay.proratedSalary).toBe(50_000);
  expect(pay.proratedDataAllowance).toBe(5_000);
  expect(pay.totalPay).toBe(55_000);
});

test("employment that doesn't actually overlap the period pays nothing, not a negative or NaN", () => {
  const { periodStart, periodEndExclusive } = payPeriodFor("2021-02");
  const pay = calculateProratedPay(100_000, 10_000, periodStart, periodEndExclusive, new Date("2021-03-01"), null);
  expect(pay.activeInPeriod).toBe(false);
  expect(pay.daysPaid).toBe(0);
  expect(pay.proratedSalary).toBe(0);
  expect(pay.proratedDataAllowance).toBe(0);
  expect(pay.totalPay).toBe(0);
});

test("someone who both started and left within the same month is paid for just that window", () => {
  const { periodStart, periodEndExclusive } = payPeriodFor("2021-02");
  // Feb 8 through Feb 21 inclusive -- 14 of 28 calendar days, started and ended inside the month.
  const pay = calculateProratedPay(100_000, 10_000, periodStart, periodEndExclusive, new Date("2021-02-08"), new Date("2021-02-21"));
  expect(pay.daysPaid).toBe(14);
  expect(pay.isProrated).toBe(true);
  expect(pay.proratedSalary).toBe(50_000);
  expect(pay.proratedDataAllowance).toBe(5_000);
});

test("a null/zero salary and data allowance prorate to zero rather than crashing", () => {
  const { periodStart, periodEndExclusive } = payPeriodFor("2021-02");
  const pay = calculateProratedPay(0, 0, periodStart, periodEndExclusive, new Date("2021-02-15"), null);
  expect(pay.proratedSalary).toBe(0);
  expect(pay.proratedDataAllowance).toBe(0);
  expect(pay.totalPay).toBe(0);
});
