import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { CareersHeader } from "@/components/careers-header";
import { TaskForm } from "./task-form";
import { submitTask } from "./actions";

export default async function TaskPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  const candidate = await db.candidate.findUnique({
    where: { taskToken: token },
    include: {
      openRole: {
        include: {
          clientOrg: true,
          questions: { where: { formType: "TASK" }, orderBy: { order: "asc" } },
          questionSections: { where: { formType: "TASK" }, orderBy: { order: "asc" } },
        },
      },
    },
  });
  if (!candidate) notFound();

  const submitWithToken = submitTask.bind(null, token);

  return (
    <main className="min-h-screen bg-paper-2">
      <CareersHeader />

      <div className="flex justify-center px-4 py-12 sm:py-16">
        <div className="w-full max-w-2xl">
          <div className="mb-6 text-center sm:text-left">
            <span className="mx-auto mb-3 block h-1 w-9 rounded-full bg-orange sm:mx-0" />
            <p className="text-xs font-semibold uppercase tracking-widest text-indigo">Next step</p>
            <h1 className="mt-2 text-3xl font-extrabold leading-tight text-ink sm:text-4xl">
              {candidate.openRole.title}
            </h1>
            <p className="mt-2 text-sm text-slate">{candidate.openRole.clientOrg.name}</p>
          </div>

          <div className="relative overflow-hidden rounded-card border border-border bg-paper p-6 shadow-[0_8px_30px_rgba(26,19,48,0.08)] sm:p-10">
            <div className="absolute inset-x-0 top-0 h-1 bg-indigo" />
            {candidate.taskSubmittedAt ? (
              <p className="text-sm text-slate">
                You&rsquo;ve already submitted this. Thanks, {candidate.name} -- we&rsquo;ll be in touch.
              </p>
            ) : candidate.openRole.questions.length === 0 ? (
              <p className="text-sm text-slate">There&rsquo;s nothing to fill out here right now.</p>
            ) : (
              <TaskForm
                action={submitWithToken}
                questions={candidate.openRole.questions}
                questionSections={candidate.openRole.questionSections}
                roleTitle={candidate.openRole.title}
                companyName={candidate.openRole.clientOrg.name}
                storageKey={token}
              />
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
