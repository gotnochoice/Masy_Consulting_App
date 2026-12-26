"use client";

import { useActionState } from "react";
import { bulkAutoVerifyPendingSteps, type BulkAutoVerifyState } from "./actions";

export function BulkAutoVerifyButton() {
  const [state, formAction, isPending] = useActionState<BulkAutoVerifyState, FormData>(
    async () => bulkAutoVerifyPendingSteps(),
    undefined,
  );

  return (
    <form action={formAction} className="space-y-1.5">
      <button
        type="submit"
        disabled={isPending}
        className="rounded-btn border border-indigo/30 bg-indigo-tint px-3 py-1.5 text-xs font-medium text-indigo hover:bg-indigo/10 disabled:opacity-50"
      >
        {isPending ? "Checking…" : "Verify all pending steps"}
      </button>
      {state && "error" in state && <p className="text-xs text-orange">{state.error}</p>}
      {state && "verifiedCount" in state && (
        <p className="text-xs text-slate-light">
          {state.verifiedCount === 0
            ? "Nothing pending -- everyone's already verified."
            : `Verified ${state.verifiedCount} step${state.verifiedCount === 1 ? "" : "s"}` +
              (state.completedCount > 0
                ? `, completed onboarding for ${state.completedCount} ${state.completedCount === 1 ? "person" : "people"}.`
                : ".")}
        </p>
      )}
    </form>
  );
}
