import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/rbac";
import { db } from "@/lib/db";
import { calculateProratedPay, payPeriodFor, currentMonthValue } from "@/lib/payroll";

function csvEscape(value: string) {
  if (/[",\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export async function GET(request: NextRequest) {
  await requireRole("MASY_OPS");

  const monthValue = request.nextUrl.searchParams.get("month") || currentMonthValue();
  const { periodStart, periodEndExclusive } = payPeriodFor(monthValue);

  // Same eligibility as the payroll page: anyone whose employment overlapped this period at
  // all, PENDING excluded since they haven't actually started.
  const employees = await db.employee.findMany({
    where: {
      status: { not: "PENDING" },
      startDate: { lt: periodEndExclusive },
      OR: [{ offboardedAt: null }, { offboardedAt: { gte: periodStart } }],
    },
    orderBy: [{ clientOrg: { name: "asc" } }, { name: "asc" }],
    include: { clientOrg: true },
  });

  const headers = [
    "Organization",
    "Name",
    "Role",
    "Days paid",
    "Total days in period",
    "Salary",
    "Full monthly salary",
    "Data allowance",
    "Full monthly data allowance",
    "Total pay",
    "Bank",
    "Account name",
    "Account number",
  ];

  const rows = employees.map((e) => {
    const pay = calculateProratedPay(
      Number(e.salary ?? 0),
      Number(e.dataAllowance ?? 0),
      periodStart,
      periodEndExclusive,
      e.startDate,
      e.offboardedAt,
    );
    return [
      e.clientOrg.name,
      e.name,
      e.roleTitle,
      pay.daysPaid.toString(),
      pay.totalDays.toString(),
      pay.proratedSalary.toString(),
      e.salary?.toString() ?? "",
      pay.proratedDataAllowance.toString(),
      e.dataAllowance?.toString() ?? "",
      pay.totalPay.toString(),
      e.bankName ?? "",
      e.bankAccountHolderName || e.name,
      e.bankAccountNumber ?? "",
    ];
  });

  const csv = [headers, ...rows]
    .map((row) => row.map((v) => csvEscape(String(v))).join(","))
    .join("\n");

  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="payroll-${monthValue}.csv"`,
    },
  });
}
