import type { RoleQuestion } from "@/generated/prisma/client";
import { MAX_PHOTO_FILE_LABEL } from "@/lib/photo";

export const taskInputClass =
  "w-full rounded-btn border border-border bg-paper px-3.5 py-2.5 text-sm text-ink transition-shadow focus:border-indigo focus:outline-none focus:ring-4 focus:ring-indigo-tint";
export const taskButtonClass =
  "rounded-btn bg-indigo px-4 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-indigo-light disabled:cursor-not-allowed disabled:opacity-50";

export type TaskQuestionGroup = {
  key: string;
  heading: string | null;
  items: { q: RoleQuestion; index: number }[];
};

// Mirrors how the public application form groups its own questions: anything ungrouped shows
// first, then each named section in order -- except numbering runs straight through the whole
// form (not restarting per section), since "question 6 of 9" is what the candidate actually
// experiences filling it out top to bottom.
export function groupTaskQuestions(
  questions: RoleQuestion[],
  sections: { id: string; title: string }[],
): TaskQuestionGroup[] {
  const ungrouped = questions.filter((q) => !q.sectionId);
  const bySection = sections
    .map((section) => ({ section, items: questions.filter((q) => q.sectionId === section.id) }))
    .filter((s) => s.items.length > 0);

  let i = 0;
  const groups: TaskQuestionGroup[] = [];
  if (ungrouped.length > 0) {
    groups.push({ key: "ungrouped", heading: null, items: ungrouped.map((q) => ({ q, index: i++ })) });
  }
  for (const { section, items } of bySection) {
    groups.push({ key: section.id, heading: section.title, items: items.map((q) => ({ q, index: i++ })) });
  }
  return groups;
}

// Each task question can now be a full multi-paragraph brief (not just a short label), so it
// gets its own card with real room to breathe, a number badge for scannability when there are
// several, and a clear visual break between "the question" and "where you answer it" -- a flat
// list of tiny single-line labels reads as one dense, hard-to-parse block once text gets long.
export function TaskQuestionField({ q, index }: { q: RoleQuestion; index: number }) {
  return (
    <div className="rounded-card border border-border bg-paper p-5">
      <div className="mb-4 flex items-start gap-3">
        <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-indigo-tint text-xs font-bold text-indigo">
          {index + 1}
        </span>
        <div className="flex-1">
          <label className="whitespace-pre-line text-base font-semibold leading-relaxed text-ink" htmlFor={`answer_${q.id}`}>
            {q.label}
          </label>
          <span
            className={`mt-1.5 inline-block rounded-btn px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${
              q.required ? "bg-orange/10 text-orange" : "bg-paper-2 text-slate-light"
            }`}
          >
            {q.required ? "Required" : "Optional"}
          </span>
        </div>
      </div>
      <div className="mt-3 pl-9">
        {q.type === "LONG_TEXT" ? (
          <textarea id={`answer_${q.id}`} name={`answer_${q.id}`} required={q.required} rows={5} className={taskInputClass} />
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
              className={`${taskInputClass} file:mr-3 file:rounded-btn file:border-0 file:bg-indigo-tint file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-indigo`}
            />
            <p className="mt-1 text-xs text-slate-light">JPG, PNG, or WEBP, up to {MAX_PHOTO_FILE_LABEL}.</p>
          </div>
        ) : (
          <input
            id={`answer_${q.id}`}
            name={`answer_${q.id}`}
            type={q.type === "LINK" ? "url" : "text"}
            required={q.required}
            className={taskInputClass}
          />
        )}
      </div>
    </div>
  );
}
