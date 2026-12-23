"use client";

import { useActionState } from "react";
import { CheckCircle2 } from "lucide-react";
import type { RoleQuestion } from "@/generated/prisma/client";
import { TaskQuestionField, taskButtonClass, groupTaskQuestions } from "@/components/task-question-field";
import { TaskDeadlineCountdown } from "@/components/task-deadline-countdown";
import type { TaskSubmitState } from "./actions";

export function TaskForm({
  action,
  questions,
  questionSections,
  roleTitle,
  companyName,
  storageKey,
}: {
  action: (prevState: TaskSubmitState, formData: FormData) => Promise<TaskSubmitState>;
  questions: RoleQuestion[];
  questionSections: { id: string; title: string }[];
  roleTitle: string;
  companyName: string;
  storageKey: string;
}) {
  const [state, formAction, isPending] = useActionState<TaskSubmitState, FormData>(action, {});

  if (state.success) {
    return (
      <div className="py-4 text-center">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-indigo-tint">
          <CheckCircle2 className="h-8 w-8 text-indigo" strokeWidth={2} />
        </div>
        <h2 className="mt-5 text-xl font-extrabold text-ink">Task submitted</h2>
        <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-slate">
          Thanks for completing this for your {roleTitle} application at {companyName}. We&rsquo;ll be in touch.
        </p>
      </div>
    );
  }

  return (
    <TaskDeadlineCountdown storageKey={storageKey}>
      {({ expired }) =>
        expired ? (
          <p className="text-sm text-slate">
            This task&rsquo;s window has passed. If you&rsquo;d still like to submit it, let us know and we can reopen
            it for you.
          </p>
        ) : (
          <form action={formAction} className="space-y-6">
            <div className="hidden" aria-hidden="true">
              <input id="hp_gate" name="hp_gate" type="text" tabIndex={-1} autoComplete="off" />
            </div>

            <div className="space-y-6">
              {groupTaskQuestions(questions, questionSections).map((group) => (
                <div key={group.key} className="space-y-4">
                  {group.heading && (
                    <p className="text-xs font-semibold uppercase tracking-widest text-slate-light">{group.heading}</p>
                  )}
                  {group.items.map(({ q, index }) => (
                    <TaskQuestionField key={q.id} q={q} index={index} />
                  ))}
                </div>
              ))}
            </div>

            {state.error && (
              <p className="rounded-btn border border-orange/30 bg-orange/5 px-3.5 py-2.5 text-sm text-orange">
                {state.error}
              </p>
            )}

            <button type="submit" disabled={isPending} className={`w-full ${taskButtonClass}`}>
              {isPending ? "Submitting..." : "Submit"}
            </button>
          </form>
        )
      }
    </TaskDeadlineCountdown>
  );
}
