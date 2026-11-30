"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/rbac";

// Lets Ops pull an offboarded employee off payroll immediately, before the week-after-offboarding
// auto-exclusion in payrollEligibilityWhere (src/lib/payroll.ts) would otherwise do it on its own
// -- e.g. once their final pay has actually gone out and there's no reason to keep seeing them.
export async function removeEmployeeFromPayroll(employeeId: string) {
  await requireRole("MASY_OPS");

  await db.employee.update({
    where: { id: employeeId },
    data: { removedFromPayrollAt: new Date() },
  });

  revalidatePath("/ops/payroll");
  revalidatePath("/client/payroll");
}
