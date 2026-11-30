"use client";

import { removeEmployeeFromPayroll } from "./actions";

export function RemoveFromPayrollButton({ employeeId }: { employeeId: string }) {
  const action = removeEmployeeFromPayroll.bind(null, employeeId);

  return (
    <form action={action}>
      <button type="submit" className="text-xs font-medium text-slate-light hover:text-orange">
        Remove from payroll
      </button>
    </form>
  );
}
