import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { CareersHeader } from "@/components/careers-header";
import { RoleTaskForm } from "./role-task-form";
import { submitRoleTask } from "./actions";

export default async function RoleTaskPage({
  params,
}: {
  params: Promise<{ companySlug: string; roleSlug: string }>;
}) {
  const { companySlug, roleSlug } = await params;

  const role = await db.openRole.findFirst({
    where: { slug: roleSlug, clientOrg: { slug: companySlug } },
    include: {
      clientOrg: true,
      questions: { where: { formType: "TASK" }, orderBy: { order: "asc" } },
      questionSections: { where: { formType: "TASK" }, orderBy: { order: "asc" } },
    },
  });
  if (!role) notFound();

  const submitWithSlugs = submitRoleTask.bind(null, companySlug, roleSlug);

  return (
    <main className="min-h-screen bg-paper-2">
      <CareersHeader />

      <div className="flex justify-center px-4 py-12 sm:py-16">
        <div className="w-full max-w-2xl">
          <div className="mb-6 text-center sm:text-left">
            <span className="mx-auto mb-3 block h-1 w-9 rounded-full bg-orange sm:mx-0" />
            <p className="text-xs font-semibold uppercase tracking-widest text-indigo">Filtering task</p>
            <h1 className="mt-2 text-3xl font-extrabold leading-tight text-ink sm:text-4xl">{role.title}</h1>
            <p className="mt-2 text-sm text-slate">{role.clientOrg.name}</p>
          </div>

          <div className="relative overflow-hidden rounded-card border border-border bg-paper p-6 shadow-[0_8px_30px_rgba(26,19,48,0.08)] sm:p-10">
            <div className="absolute inset-x-0 top-0 h-1 bg-indigo" />
            {role.questions.length === 0 ? (
              <p className="text-sm text-slate">There&rsquo;s nothing to fill out here right now.</p>
            ) : (
              <RoleTaskForm
                action={submitWithSlugs}
                questions={role.questions}
                questionSections={role.questionSections}
                roleTitle={role.title}
                companyName={role.clientOrg.name}
                storageKey={`${companySlug}/${roleSlug}`}
              />
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
