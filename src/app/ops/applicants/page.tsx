import Link from "next/link";
import { requireRole } from "@/lib/rbac";
import { db } from "@/lib/db";
import {
  CandidateStageBadge,
  CandidateSourceBadge,
  TaskStatusBadge,
  CANDIDATE_STAGE_ORDER,
  CANDIDATE_STAGE_LABELS,
} from "@/components/stage-badge";
import { formatDateShort } from "@/lib/leave";
import { inputClass, labelClass, buttonClass } from "@/lib/form-styles";
import { CopyValuesButton } from "@/components/copy-values-button";
import { ConfirmSubmitButton } from "@/components/confirm-submit-button";
import { moveAllTaskSubmittedToScreening } from "./actions";
import type { CandidateStage, Prisma } from "@/generated/prisma/client";

const PAGE_SIZE = 50;

const TASK_FILTER_OPTIONS = [
  { value: "submitted", label: "Submitted" },
  { value: "sent", label: "Sent, not yet submitted" },
  { value: "not_sent", label: "Not sent" },
] as const;
type TaskFilter = (typeof TASK_FILTER_OPTIONS)[number]["value"];

export default async function OpsApplicantsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; roleId?: string; excludeRole?: string; stage?: string; task?: string; page?: string }>;
}) {
  await requireRole("MASY_OPS");
  const { q, roleId, excludeRole, stage, task, page: pageParam } = await searchParams;
  const validStage = stage && (CANDIDATE_STAGE_ORDER as string[]).includes(stage) ? (stage as CandidateStage) : undefined;
  const validTask = TASK_FILTER_OPTIONS.some((o) => o.value === task) ? (task as TaskFilter) : undefined;
  const page = Math.max(1, Number.parseInt(pageParam ?? "1", 10) || 1);
  // "Exclude this role" only does anything once a role is actually picked.
  const excludingRole = !!(roleId && excludeRole === "1");

  const taskWhere: Prisma.CandidateWhereInput =
    validTask === "submitted"
      ? { taskSubmittedAt: { not: null } }
      : validTask === "sent"
        ? { taskInviteSentAt: { not: null }, taskSubmittedAt: null }
        : validTask === "not_sent"
          ? { taskInviteSentAt: null }
          : {};

  const where: Prisma.CandidateWhereInput = {
    ...(roleId ? { openRoleId: excludingRole ? { not: roleId } : roleId } : {}),
    ...(validStage ? { stage: validStage } : {}),
    ...taskWhere,
    ...(q
      ? {
          OR: [
            { name: { contains: q, mode: "insensitive" } },
            { email: { contains: q, mode: "insensitive" } },
          ],
        }
      : {}),
  };

  const [totalCount, candidates, roles, contactRows, submittedButStillAppliedCount] = await Promise.all([
    db.candidate.count({ where }),
    db.candidate.findMany({
      where,
      include: { openRole: { include: { clientOrg: true } } },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
    db.openRole.findMany({ include: { clientOrg: true }, orderBy: [{ clientOrg: { name: "asc" } }, { title: "asc" }] }),
    // Copy-all-emails/phones and the missing-contact counts need every matching candidate,
    // not just the current page -- kept cheap by selecting only the two columns they need.
    db.candidate.findMany({ where, select: { email: true, phone: true } }),
    // Independent of the filters above -- always shows the true count across every role, so
    // the "catch everyone up" button is there whether or not you're currently filtering by it.
    db.candidate.count({ where: { taskSubmittedAt: { not: null }, stage: "APPLIED" } }),
  ]);

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const hasFilters = !!(q || roleId || validStage || validTask);
  const selectedRole = roleId ? roles.find((r) => r.id === roleId) : undefined;
  const missingEmailCount = contactRows.filter((c) => !c.email).length;
  const missingPhoneCount = contactRows.filter((c) => !c.phone).length;
  const emails = [...new Set(contactRows.map((c) => c.email).filter((e): e is string => !!e))];
  const phones = [...new Set(contactRows.map((c) => c.phone).filter((p): p is string => !!p))];

  const pageHref = (p: number) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (roleId) params.set("roleId", roleId);
    if (excludingRole) params.set("excludeRole", "1");
    if (validStage) params.set("stage", validStage);
    if (validTask) params.set("task", validTask);
    if (p > 1) params.set("page", String(p));
    const qs = params.toString();
    return `/ops/applicants${qs ? `?${qs}` : ""}`;
  };

  return (
    <div className="space-y-6">
      <div>
        <span className="mb-2 block h-1 w-9 rounded-full bg-orange" />
        <h1 className="text-2xl font-bold tracking-tight text-ink">Applicants</h1>
        <p className="text-sm text-slate">Every candidate across every open role, in one place.</p>
      </div>

      <form className="flex flex-wrap items-end gap-3 rounded-card border border-border bg-paper p-4">
        <div className="min-w-[180px] flex-1">
          <label className={labelClass} htmlFor="q">Search</label>
          <input id="q" name="q" defaultValue={q ?? ""} placeholder="Name or email" className={inputClass} />
        </div>
        <div className="min-w-[220px]">
          <label className={labelClass} htmlFor="roleId">Role</label>
          <select id="roleId" name="roleId" defaultValue={roleId ?? ""} className={inputClass}>
            <option value="">All roles</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>{r.title}, {r.clientOrg.name}</option>
            ))}
          </select>
          <label className="mt-1.5 flex items-center gap-1.5 text-xs text-slate">
            <input type="checkbox" name="excludeRole" value="1" defaultChecked={excludingRole} className="rounded border-border" />
            Exclude this role instead (show everyone else)
          </label>
        </div>
        <div className="min-w-[160px]">
          <label className={labelClass} htmlFor="stage">Stage</label>
          <select id="stage" name="stage" defaultValue={validStage ?? ""} className={inputClass}>
            <option value="">All stages</option>
            {CANDIDATE_STAGE_ORDER.map((s) => (
              <option key={s} value={s}>{CANDIDATE_STAGE_LABELS[s]}</option>
            ))}
          </select>
        </div>
        <div className="min-w-[180px]">
          <label className={labelClass} htmlFor="task">Filtering task</label>
          <select id="task" name="task" defaultValue={validTask ?? ""} className={inputClass}>
            <option value="">Any</option>
            {TASK_FILTER_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </div>
        <button type="submit" className={buttonClass}>Filter</button>
        {hasFilters && (
          <Link href="/ops/applicants" className="text-sm font-medium text-slate hover:text-ink">
            Clear
          </Link>
        )}
      </form>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-light">
          {totalCount} applicant{totalCount === 1 ? "" : "s"}
          {totalPages > 1 && ` · page ${page} of ${totalPages}`}
          {excludingRole && selectedRole && ` · everyone except ${selectedRole.title}, ${selectedRole.clientOrg.name}`}
          {!hasFilters && " · every stage, all time. The Recruitment/Applicants badge only counts those still unreviewed."}
          {missingEmailCount > 0 && ` · ${missingEmailCount} without an email on file`}
          {missingPhoneCount > 0 && ` · ${missingPhoneCount} without a phone on file`}
        </p>
        <div className="flex items-center gap-2">
          {submittedButStillAppliedCount > 0 && (
            <ConfirmSubmitButton
              action={moveAllTaskSubmittedToScreening}
              confirmMessage={`Move ${submittedButStillAppliedCount} candidate(s) who've already completed the filtering task, but are still marked "Applied", to "Screening"? This only fixes their stage -- nothing gets re-sent to them.`}
              className="rounded-btn border border-indigo/30 bg-indigo-tint px-3 py-2 text-xs font-medium text-indigo hover:bg-indigo-tint/70"
            >
              Move {submittedButStillAppliedCount} task-done to Screening
            </ConfirmSubmitButton>
          )}
          <CopyValuesButton values={emails} noun="email" />
          <CopyValuesButton values={phones} noun="phone number" />
        </div>
      </div>

      {/* Mobile: stacked cards */}
      <div className="space-y-3 sm:hidden">
        {candidates.map((c) => (
          <Link
            key={c.id}
            href={`/ops/applicants/${c.id}`}
            className="block rounded-card border border-border bg-paper p-4 hover:bg-paper-2"
          >
            <div className="flex items-start justify-between gap-2">
              <p className="font-medium text-ink">{c.name}</p>
              <CandidateStageBadge stage={c.stage} />
            </div>
            <p className="mt-1 text-xs text-slate">
              {c.openRole.title} · {c.openRole.clientOrg.name}
            </p>
            {c.email && <p className="mt-1 truncate text-xs text-slate-light">{c.email}</p>}
            {c.phone && <p className="text-xs text-slate-light">{c.phone}</p>}
            <div className="mt-2 flex items-center gap-2">
              <span className="text-xs text-slate-light">Task:</span>
              <TaskStatusBadge candidate={c} />
            </div>
            <div className="mt-2 flex items-center justify-between">
              <CandidateSourceBadge source={c.source} />
              <span className="text-xs text-slate-light">{formatDateShort(c.createdAt)}</span>
            </div>
          </Link>
        ))}
        {candidates.length === 0 && (
          <p className="rounded-card border border-border bg-paper px-4 py-8 text-center text-sm text-slate-light">
            No applicants match.
          </p>
        )}
      </div>

      {/* Desktop: table */}
      {candidates.length > 0 && (
        <div className="hidden overflow-x-auto rounded-card border border-border bg-paper sm:block">
          <table className="min-w-full divide-y divide-border text-xs">
            <thead className="bg-paper-2">
              <tr>
                <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Name</th>
                <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Email</th>
                <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Phone</th>
                <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Role</th>
                <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Company</th>
                <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Stage</th>
                <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Task</th>
                <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Source</th>
                <th className="px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-light">Applied</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {candidates.map((c) => (
                <tr key={c.id} className="hover:bg-paper-2">
                  <td className="px-3 py-2.5 font-medium text-ink">
                    <Link href={`/ops/applicants/${c.id}`} className="block hover:text-indigo">
                      {c.name}
                    </Link>
                  </td>
                  <td className="px-3 py-2.5 text-slate">{c.email ?? "—"}</td>
                  <td className="px-3 py-2.5 text-slate">{c.phone ?? "—"}</td>
                  <td className="px-3 py-2.5 text-slate">{c.openRole.title}</td>
                  <td className="px-3 py-2.5 text-slate">{c.openRole.clientOrg.name}</td>
                  <td className="px-3 py-2.5"><CandidateStageBadge stage={c.stage} /></td>
                  <td className="px-3 py-2.5"><TaskStatusBadge candidate={c} /></td>
                  <td className="px-3 py-2.5"><CandidateSourceBadge source={c.source} /></td>
                  <td className="px-3 py-2.5 text-xs text-slate">{formatDateShort(c.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between gap-3">
          <Link
            href={pageHref(page - 1)}
            aria-disabled={page <= 1}
            className={`rounded-btn border border-border px-3 py-1.5 text-xs font-medium ${
              page <= 1 ? "pointer-events-none text-slate-light opacity-50" : "text-slate hover:text-ink"
            }`}
          >
            ← Previous
          </Link>
          <p className="text-xs text-slate-light">Page {page} of {totalPages}</p>
          <Link
            href={pageHref(page + 1)}
            aria-disabled={page >= totalPages}
            className={`rounded-btn border border-border px-3 py-1.5 text-xs font-medium ${
              page >= totalPages ? "pointer-events-none text-slate-light opacity-50" : "text-slate hover:text-ink"
            }`}
          >
            Next →
          </Link>
        </div>
      )}
    </div>
  );
}
