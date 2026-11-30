import { test, expect } from "@playwright/test";
import { calculateProratedPay, payPeriodFor } from "@/lib/payroll";

// Pure logic, no server/DB/browser needed -- these don't take a `page` fixture.
// February 2021 is used throughout: 28 days, starts on a Monday and ends on a Sunday, so it's
// exactly 4 full weeks (20 weekdays, 8 weekend days) with no partial week to complicate the math.

test("payPeriodFor parses a YYYY-MM value into UTC period boundaries", () => {
  const { periodStart, periodEndExclusive } = payPeriodFor("2021-02");
  expect(periodStart.toISOString()).toBe("2021-02-01T00:00:00.000Z");
  expect(periodEndExclusive.toISOString()).toBe("2021-03-01T00:00:00.000Z");
});

test("a full month, active the whole time, is paid in full with no proration", () => {
  const { periodStart, periodEndExclusive } = payPeriodFor("2021-02");
  const pay = calculateProratedPay(100_000, periodStart, periodEndExclusive, new Date("2020-01-01"), null);
  expect(pay.totalWorkingDays).toBe(20);
  expect(pay.workingDaysPaid).toBe(20);
  expect(pay.isProrated).toBe(false);
  expect(pay.proratedSalary).toBe(100_000);
});

test("a new hire starting mid-month is paid only for the weekdays from their start date", () => {
  const { periodStart, periodEndExclusive } = payPeriodFor("2021-02");
  // Starts Monday Feb 22 -- the last full working week of the month (Mon-Fri, 5 weekdays).
  const pay = calculateProratedPay(100_000, periodStart, periodEndExclusive, new Date("2021-02-22"), null);
  expect(pay.totalWorkingDays).toBe(20);
  expect(pay.workingDaysPaid).toBe(5);
  expect(pay.isProrated).toBe(true);
  expect(pay.proratedSalary).toBe(25_000);
});

test("someone offboarded mid-month is paid only for the weekdays up to their last day", () => {
  const { periodStart, periodEndExclusive } = payPeriodFor("2021-02");
  // Employed well before the period; offboarded Friday Feb 5 -- the first working week only.
  const pay = calculateProratedPay(100_000, periodStart, periodEndExclusive, new Date("2019-01-01"), new Date("2021-02-05"));
  expect(pay.totalWorkingDays).toBe(20);
  expect(pay.workingDaysPaid).toBe(5);
  expect(pay.isProrated).toBe(true);
  expect(pay.proratedSalary).toBe(25_000);
});

test("a weekend start date doesn't cost the employee a weekday's pay", () => {
  const { periodStart, periodEndExclusive } = payPeriodFor("2021-02");
  // Starts Saturday Feb 20 -- the following work week (Mon 22 - Fri 26) is still a full 5 days.
  const pay = calculateProratedPay(100_000, periodStart, periodEndExclusive, new Date("2021-02-20"), null);
  expect(pay.workingDaysPaid).toBe(5);
  expect(pay.proratedSalary).toBe(25_000);
});

test("employment that doesn't actually overlap the period pays nothing, not a negative or NaN", () => {
  const { periodStart, periodEndExclusive } = payPeriodFor("2021-02");
  const pay = calculateProratedPay(100_000, periodStart, periodEndExclusive, new Date("2021-03-01"), null);
  expect(pay.activeInPeriod).toBe(false);
  expect(pay.workingDaysPaid).toBe(0);
  expect(pay.proratedSalary).toBe(0);
});

test("someone who both started and left within the same month is paid for just that window", () => {
  const { periodStart, periodEndExclusive } = payPeriodFor("2021-02");
  // Mon Feb 8 through Fri Feb 12 -- one full working week, started and ended inside the month.
  const pay = calculateProratedPay(100_000, periodStart, periodEndExclusive, new Date("2021-02-08"), new Date("2021-02-12"));
  expect(pay.workingDaysPaid).toBe(5);
  expect(pay.isProrated).toBe(true);
  expect(pay.proratedSalary).toBe(25_000);
});

test("a null/zero salary prorates to zero rather than crashing", () => {
  const { periodStart, periodEndExclusive } = payPeriodFor("2021-02");
  const pay = calculateProratedPay(0, periodStart, periodEndExclusive, new Date("2021-02-22"), null);
  expect(pay.proratedSalary).toBe(0);
});
