import { Wallet, Users } from "lucide-react";
import { requireRole } from "@/lib/rbac";
import { db } from "@/lib/db";
import { formatNaira } from "@/lib/currency";
import { StatCard } from "@/components/stat-card";
import { EmployeeAvatar } from "@/components/employee-avatar";
import { calculateProratedPay, payPeriodFor, currentMonthValue } from "@/lib/payroll";
import { monthLabelFor } from "@/lib/monthly-report";
import { inputClass, labelClass, buttonClass } from "@/lib/form-styles";

export default async function ClientPayrollPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>;
}) {
  const session = await requireRole("CLIENT");
  const { month } = await searchParams;
  const monthValue = month || currentMonthValue();
  const { periodStart, periodEndExclusive } = payPeriodFor(monthValue);

  // Same eligibility as the Ops payroll page: anyone whose employment overlapped this period at
  // all, including someone offboarded partway through it who still earned pay for the days
  // before that. PENDING is excluded regardless of dates -- they haven't actually started.
  const employees = await db.employee.findMany({
    where: {
      clientOrgId: session.user.clientOrgId ?? "__none__",
      status: { not: "PENDING" },
      startDate: { lt: periodEndExclusive },
      OR: [{ offboardedAt: null }, { offboardedAt: { gte: periodStart } }],
    },
    orderBy: { name: "asc" },
  });

  const rows = employees.map((employee) => ({
    employee,
    pay: calculateProratedPay(
      Number(employee.salary ?? 0),
      Number(employee.dataAllowance ?? 0),
      periodStart,
      periodEndExclusive,
      employee.startDate,
      employee.offboardedAt,
    ),
  }));

  const totalPayroll = rows.reduce((sum, r) => sum + r.pay.totalPay, 0);

  return (
    <div className="space-y-8">
      <div>
        <span className="mb-2 block h-1 w-9 rounded-full bg-orange" />
        <h1 className="text-2xl font-bold tracking-tight text-ink">Payroll</h1>
        <p className="text-sm text-slate">
          Pay for {monthLabelFor(monthValue)}, prorated by calendar days for anyone who started or left partway
          through it. Not visible to staff themselves.
        </p>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-4">
        <div>
          <label className={labelClass} htmlFor="month">Pay period</label>
          <input id="month" name="month" type="month" defaultValue={monthValue} className={inputClass} />
        </div>
        <button type="submit" className={buttonClass}>View</button>
      </form>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <StatCard label={`Payroll for ${monthLabelFor(monthValue)}`} value={formatNaira(totalPayroll)} icon={Wallet} />
        <StatCard label="Staff on payroll" value={rows.length} icon={Users} />
      </div>

      <div className="overflow-x-auto rounded-card border border-border bg-paper">
        <table className="min-w-full divide-y divide-border text-xs">
          <thead className="bg-paper-2">
            <tr>
              <th className="px-4 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Name</th>
              <th className="px-4 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Role</th>
              <th className="px-4 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Days paid</th>
              <th className="px-4 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Salary</th>
              <th className="px-4 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Data allowance</th>
              <th className="px-4 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Total pay</th>
              <th className="px-4 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Bank</th>
              <th className="px-4 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Account name</th>
              <th className="px-4 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Account number</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map(({ employee, pay }) => (
              <tr key={employee.id} className="hover:bg-paper-2">
                <td className="px-4 py-2.5">
                  <div className="flex items-center gap-3">
                    <EmployeeAvatar name={employee.name} photoUrl={employee.photoUrl} />
                    <span className="font-medium text-ink">{employee.name}</span>
                  </div>
                </td>
                <td className="px-4 py-2.5 text-slate">{employee.roleTitle}</td>
                <td className="px-4 py-2.5 text-slate">
                  {pay.daysPaid}/{pay.totalDays}
                  {pay.isProrated && (
                    <span className="ml-1.5 rounded-btn bg-orange-light/40 px-1.5 py-0.5 text-[10px] font-medium text-orange">
                      Prorated
                    </span>
                  )}
                </td>
                <td className="px-4 py-2.5 text-slate">
                  {formatNaira(pay.proratedSalary)}
                  {pay.isProrated && (
                    <span className="block text-[10px] text-slate-light">of {formatNaira(employee.salary)}/mo</span>
                  )}
                </td>
                <td className="px-4 py-2.5 text-slate">
                  {formatNaira(pay.proratedDataAllowance)}
                  {pay.isProrated && (
                    <span className="block text-[10px] text-slate-light">of {formatNaira(employee.dataAllowance)}/mo</span>
                  )}
                </td>
                <td className="px-4 py-2.5 font-medium text-ink">{formatNaira(pay.totalPay)}</td>
                <td className="px-4 py-2.5 text-slate">{employee.bankName || "-"}</td>
                <td className="px-4 py-2.5 text-slate">{employee.bankAccountHolderName || employee.name}</td>
                <td className="px-4 py-2.5 text-slate">{employee.bankAccountNumber || "-"}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={9} className="px-5 py-8 text-center text-sm text-slate-light">
                  No one was on payroll for {monthLabelFor(monthValue)}.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
