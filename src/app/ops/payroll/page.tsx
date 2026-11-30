import Link from "next/link";
import { Wallet, Users, AlertTriangle } from "lucide-react";
import { requireRole } from "@/lib/rbac";
import { db } from "@/lib/db";
import { formatNaira } from "@/lib/currency";
import { StatCard } from "@/components/stat-card";
import { EmployeeAvatar } from "@/components/employee-avatar";
import { calculateProratedPay, payPeriodFor, currentMonthValue } from "@/lib/payroll";
import { monthLabelFor } from "@/lib/monthly-report";
import { inputClass, labelClass, buttonClass } from "@/lib/form-styles";

export default async function OpsPayrollPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>;
}) {
  await requireRole("MASY_OPS");
  const { month } = await searchParams;
  const monthValue = month || currentMonthValue();
  const { periodStart, periodEndExclusive } = payPeriodFor(monthValue);

  const orgs = await db.clientOrg.findMany({
    orderBy: { name: "asc" },
    include: {
      // Anyone whose employment overlapped this period at all -- including someone offboarded
      // partway through it, who still earned pay for the days before that. PENDING is excluded
      // regardless of dates: they haven't actually started (see the PENDING -> ACTIVE
      // transition in onboard/[token]/actions.ts), so there's nothing to pay yet.
      employees: {
        where: {
          status: { not: "PENDING" },
          startDate: { lt: periodEndExclusive },
          OR: [{ offboardedAt: null }, { offboardedAt: { gte: periodStart } }],
        },
        orderBy: { name: "asc" },
      },
    },
  });

  const withPay = (employee: (typeof orgs)[number]["employees"][number]) => ({
    employee,
    pay: calculateProratedPay(
      Number(employee.salary ?? 0),
      Number(employee.dataAllowance ?? 0),
      periodStart,
      periodEndExclusive,
      employee.startDate,
      employee.offboardedAt,
    ),
  });

  const orgsWithPay = orgs.map((org) => ({ ...org, employees: org.employees.map(withPay) }));
  const allRows = orgsWithPay.flatMap((o) => o.employees);
  const totalPayroll = allRows.reduce((sum, r) => sum + r.pay.totalPay, 0);
  const missingBankDetails = allRows.filter((r) => !r.employee.bankAccountNumber).length;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <span className="mb-2 block h-1 w-9 rounded-full bg-orange" />
          <h1 className="text-2xl font-bold tracking-tight text-ink">Payroll</h1>
          <p className="text-sm text-slate">
            Pay for {monthLabelFor(monthValue)}, prorated by calendar days for anyone who started or left partway
            through it.
          </p>
        </div>
        <Link
          href={`/ops/payroll/export?month=${monthValue}`}
          className="rounded-btn border border-border px-3 py-2 text-xs font-medium text-slate hover:text-ink"
        >
          Export CSV
        </Link>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-4">
        <div>
          <label className={labelClass} htmlFor="month">Pay period</label>
          <input id="month" name="month" type="month" defaultValue={monthValue} className={inputClass} />
        </div>
        <button type="submit" className={buttonClass}>View</button>
      </form>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard label={`Payroll for ${monthLabelFor(monthValue)}`} value={formatNaira(totalPayroll)} icon={Wallet} />
        <StatCard label="Staff on payroll" value={allRows.length} icon={Users} />
        <StatCard
          label="Missing bank details"
          value={missingBankDetails}
          icon={AlertTriangle}
          tone={missingBankDetails > 0 ? "orange" : "indigo"}
        />
      </div>

      <div className="space-y-6">
        {orgsWithPay.map((org) => {
          if (org.employees.length === 0) return null;
          const orgTotal = org.employees.reduce((sum, r) => sum + r.pay.totalPay, 0);
          return (
            <div key={org.id} className="rounded-card border border-border bg-paper">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3">
                <h2 className="text-sm font-semibold text-ink">{org.name}</h2>
                <p className="text-xs text-slate-light">
                  {org.employees.length} staff · {formatNaira(orgTotal)}
                </p>
              </div>
              <div className="overflow-x-auto">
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
                    {org.employees.map(({ employee, pay }) => (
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
                        <td className="px-4 py-2.5">
                          {employee.bankAccountNumber ? (
                            <span className="text-slate">{employee.bankAccountNumber}</span>
                          ) : (
                            <span className="rounded-btn bg-orange-light/40 px-2 py-0.5 text-xs font-medium text-orange">
                              Missing
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
        {allRows.length === 0 && (
          <p className="rounded-card border border-dashed border-border px-5 py-8 text-center text-sm text-slate-light">
            No one was on payroll for {monthLabelFor(monthValue)}.
          </p>
        )}
      </div>
    </div>
  );
}
