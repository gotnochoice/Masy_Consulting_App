"use client";

import { useActionState } from "react";
import { CheckCircle2 } from "lucide-react";
import type { RoleQuestion } from "@/generated/prisma/client";
import { MAX_PHOTO_FILE_LABEL } from "@/lib/photo";
import type { RoleTaskSubmitState } from "./actions";

const inputClass =
  "w-full rounded-btn border border-border bg-paper px-3.5 py-2.5 text-sm text-ink transition-shadow focus:border-indigo focus:outline-none focus:ring-4 focus:ring-indigo-tint";
const labelClass = "mb-1.5 block whitespace-pre-line text-sm font-medium text-ink";
const buttonClass =
  "rounded-btn bg-indigo px-4 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-indigo-light disabled:cursor-not-allowed disabled:opacity-50";

function QuestionField({ q }: { q: RoleQuestion }) {
  return (
    <div>
      <label className={labelClass} htmlFor={`answer_${q.id}`}>
        {q.label}
        {!q.required && <span className="text-slate-light"> (optional)</span>}
      </label>
      {q.type === "LONG_TEXT" ? (
        <textarea id={`answer_${q.id}`} name={`answer_${q.id}`} required={q.required} rows={5} className={inputClass} />
      ) : q.type === "MULTIPLE_CHOICE" ? (
        <div className="space-y-2">
          {q.options.map((opt) => (
            <label
              key={opt}
              className="flex cursor-pointer items-center gap-3 rounded-btn border border-border px-3.5 py-2.5 text-sm text-ink transition-colors has-[:checked]:border-indigo has-[:checked]:bg-indigo-tint has-[:hover]:border-indigo/40"
            >
              <input type="radio" name={`answer_${q.id}`} value={opt} required={q.required} className="h-4 w-4 shrink-0 accent-indigo" />
              {opt}
            </label>
          ))}
        </div>
      ) : q.type === "CHECKBOXES" ? (
        <div className="space-y-2">
          {q.options.map((opt) => (
            <label
              key={opt}
              className="flex cursor-pointer items-center gap-3 rounded-btn border border-border px-3.5 py-2.5 text-sm text-ink transition-colors has-[:checked]:border-indigo has-[:checked]:bg-indigo-tint has-[:hover]:border-indigo/40"
            >
              <input type="checkbox" name={`answer_${q.id}`} value={opt} className="h-4 w-4 shrink-0 rounded accent-indigo" />
              {opt}
            </label>
          ))}
        </div>
      ) : q.type === "PHOTO" ? (
        <div>
          <input
            id={`answer_${q.id}`}
            name={`answer_${q.id}`}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            required={q.required}
            className={`${inputClass} file:mr-3 file:rounded-btn file:border-0 file:bg-indigo-tint file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-indigo`}
          />
          <p className="mt-1 text-xs text-slate-light">JPG, PNG, or WEBP, up to {MAX_PHOTO_FILE_LABEL}.</p>
        </div>
      ) : (
        <input
          id={`answer_${q.id}`}
          name={`answer_${q.id}`}
          type={q.type === "LINK" ? "url" : "text"}
          required={q.required}
          className={inputClass}
        />
      )}
    </div>
  );
}

export function RoleTaskForm({
  action,
  questions,
  roleTitle,
  companyName,
}: {
  action: (prevState: RoleTaskSubmitState, formData: FormData) => Promise<RoleTaskSubmitState>;
  questions: RoleQuestion[];
  roleTitle: string;
  companyName: string;
}) {
  const [state, formAction, isPending] = useActionState<RoleTaskSubmitState, FormData>(action, {});

  if (state.success) {
    return (
      <div className="py-4 text-center">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-indigo-tint">
          <CheckCircle2 className="h-8 w-8 text-indigo" strokeWidth={2} />
        </div>
        <h2 className="mt-5 text-xl font-extrabold text-ink">Task submitted</h2>
        <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-slate">
          {state.name ? `Thanks, ${state.name}. ` : ""}
          We&rsquo;ve recorded your task for the {roleTitle} role at {companyName}. We&rsquo;ll be in touch.
        </p>
      </div>
    );
  }

  return (
    <form action={formAction} className="space-y-6">
      <div className="hidden" aria-hidden="true">
        <input id="hp_gate" name="hp_gate" type="text" tabIndex={-1} autoComplete="off" />
      </div>

      <div className="space-y-4">
        <div>
          <label className={labelClass} htmlFor="name">Full name</label>
          <input id="name" name="name" required className={inputClass} />
        </div>
        <div>
          <label className={labelClass} htmlFor="email">Email</label>
          <input id="email" name="email" type="email" required className={inputClass} />
          <p className="mt-1 text-xs text-slate-light">
            Use the same email you applied with, if you already have -- it helps us match this to your application.
          </p>
        </div>
      </div>

      <div className="space-y-5 border-t border-border pt-6">
        {questions.map((q) => (
          <QuestionField key={q.id} q={q} />
        ))}
      </div>

      {state.error && (
        <p className="rounded-btn border border-orange/30 bg-orange/5 px-3.5 py-2.5 text-sm text-orange">{state.error}</p>
      )}

      <button type="submit" disabled={isPending} className={`w-full ${buttonClass}`}>
        {isPending ? "Submitting..." : "Submit"}
      </button>
    </form>
  );
}
