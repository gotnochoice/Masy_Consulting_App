import type { Prisma } from "@/generated/prisma/client";

// Pro-rates salary and data allowance for a pay period an employee's own employment window
// (startDate to offboardedAt, or still active) only partially overlaps -- a new hire who started
// mid-month, or someone offboarded mid-month, rather than paying a full month either way. Both
// amounts are prorated the same way, based on calendar days in the month (including weekends),
// not working days.
// Deliberately scoped to that partial-period case for now, not day-to-day attendance or
// unpaid-leave deductions for someone active the whole period -- the system doesn't yet
// distinguish paid from unpaid leave, so that's a separate feature.

function toUtcDate(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function countDays(startInclusive: Date, endInclusive: Date): number {
  if (startInclusive > endInclusive) return 0;
  return Math.round((endInclusive.getTime() - startInclusive.getTime()) / 86_400_000) + 1;
}

function prorateAmount(amount: number, daysPaid: number, totalDays: number, isProrated: boolean): number {
  return isProrated ? Math.round((amount * daysPaid) / totalDays * 100) / 100 : amount;
}

export type ProratedPay = {
  totalDays: number;
  daysPaid: number;
  proratedSalary: number;
  proratedDataAllowance: number;
  totalPay: number;
  isProrated: boolean;
  // False when the employee's employment window doesn't actually overlap this period at all
  // (e.g. they start next month, or were offboarded before this one began) -- shouldn't happen
  // if the caller already filtered to employees active during the period, but kept honest.
  activeInPeriod: boolean;
};

export function calculateProratedPay(
  salary: number,
  dataAllowance: number,
  periodStart: Date, // first calendar day of the pay period, inclusive
  periodEndExclusive: Date, // first calendar day after the period (e.g. the 1st of next month)
  employeeStartDate: Date,
  employeeEndDate: Date | null, // offboardedAt (their last day), or null if still active
): ProratedPay {
  const start = toUtcDate(periodStart);
  const lastDayOfPeriod = toUtcDate(new Date(periodEndExclusive.getTime() - 86_400_000));
  const totalDays = countDays(start, lastDayOfPeriod);

  const empStart = toUtcDate(employeeStartDate);
  const empEnd = employeeEndDate ? toUtcDate(employeeEndDate) : null;

  const overlapStart = empStart > start ? empStart : start;
  const overlapEnd = empEnd && empEnd < lastDayOfPeriod ? empEnd : lastDayOfPeriod;

  if (overlapStart > overlapEnd || totalDays === 0) {
    return {
      totalDays,
      daysPaid: 0,
      proratedSalary: 0,
      proratedDataAllowance: 0,
      totalPay: 0,
      isProrated: true,
      activeInPeriod: false,
    };
  }

  const daysPaid = countDays(overlapStart, overlapEnd);
  const isProrated = daysPaid < totalDays;
  const proratedSalary = prorateAmount(salary, daysPaid, totalDays, isProrated);
  const proratedDataAllowance = prorateAmount(dataAllowance, daysPaid, totalDays, isProrated);

  return {
    totalDays,
    daysPaid,
    proratedSalary,
    proratedDataAllowance,
    totalPay: Math.round((proratedSalary + proratedDataAllowance) * 100) / 100,
    isProrated,
    activeInPeriod: true,
  };
}

// Parses the "YYYY-MM" value from a <input type="month"> into the pay period's start (1st,
// inclusive) and end (1st of the next month, exclusive) -- UTC throughout, matching how
// startDate/offboardedAt are stored.
export function payPeriodFor(monthValue: string): { periodStart: Date; periodEndExclusive: Date } {
  const [year, monthNum] = monthValue.split("-").map(Number);
  return {
    periodStart: new Date(Date.UTC(year, monthNum - 1, 1)),
    periodEndExclusive: new Date(Date.UTC(year, monthNum, 1)),
  };
}

export function currentMonthValue(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

const PAYROLL_GRACE_PERIOD_DAYS = 7;

// Who shows up on payroll for a given period, shared by the Ops page, the client page, and the
// CSV export so the three can't drift. PENDING is always excluded -- they haven't actually
// started (see the PENDING -> ACTIVE transition in onboard/[token]/actions.ts). Someone
// offboarded partway through the period still shows, for their prorated final pay, but only for
// about a week after the fact -- past that, or as soon as Ops clicks "Remove from payroll" on
// them (removedFromPayrollAt), they drop off regardless of which period is being viewed.
export function payrollEligibilityWhere(periodStart: Date, periodEndExclusive: Date): Prisma.EmployeeWhereInput {
  const graceCutoff = new Date(Date.now() - PAYROLL_GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000);
  return {
    status: { not: "PENDING" },
    removedFromPayrollAt: null,
    startDate: { lt: periodEndExclusive },
    AND: [
      { OR: [{ offboardedAt: null }, { offboardedAt: { gte: periodStart } }] },
      { OR: [{ offboardedAt: null }, { offboardedAt: { gte: graceCutoff } }] },
    ],
  };
}
