"use client";

import { useRef } from "react";
import { CandidateSourceBadge, CANDIDATE_STAGE_ORDER, CANDIDATE_STAGE_LABELS } from "@/components/stage-badge";
import type { CandidateStage } from "@/generated/prisma/client";
import { inputClass } from "@/lib/form-styles";
import { ConfirmSubmitButton } from "@/components/confirm-submit-button";
import { linkify } from "@/lib/linkify";
import { resolveImageUrl } from "@/lib/drive-image";
import { AnswerValue } from "@/components/answer-value";
import { formatDateShort } from "@/lib/leave";
import { ConvertToEmployeeAction } from "@/components/convert-to-employee-action";
import { CopyLinkButton } from "./copy-link-button";
import type { ConvertToEmployeeState } from "../actions";

const GOOGLE_FORM_NOTES_PREFIX = /^Submitted via Google Form(?: \(".*"\))?:\n\n/;

function parseGoogleFormNotes(notes: string): { question: string; value: string }[] | null {
  const match = notes.match(GOOGLE_FORM_NOTES_PREFIX);
  if (!match) return null;
  const lines = notes.slice(match[0].length).split("\n").filter((line) => line.trim().length > 0);
  if (lines.length === 0) return null;
  return lines.map((line) => {
    const separatorIndex = line.indexOf(": ");
    return separatorIndex === -1
      ? { question: line, value: "" }
      : { question: line.slice(0, separatorIndex), value: line.slice(separatorIndex + 2) };
  });
}

type CandidateWithAnswers = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  yearsExperience: string | null;
  location: string | null;
  cvUrl: string | null;
  workSampleUrl: string | null;
  expectedPay: string | null;
  howHeard: string | null;
  followedSocials: string[];
  notes: string | null;
  source: "WEBSITE" | "MASY_SOURCED" | "GOOGLE_FORM";
  stage: CandidateStage;
  rejectionEmailSentAt: Date | null;
  interviewInviteSentAt: Date | null;
  offerEmailSentAt: Date | null;
  taskInviteSentAt: Date | null;
  taskSubmittedAt: Date | null;
  convertedEmployeeId: string | null;
  createdAt: Date;
  aiScore: number | null;
  aiRationale: string | null;
  answers: { id: string; value: string; roleQuestion: { label: string; type: string; formType: string } }[];
  generalAnswers: { id: string; value: string; generalQuestion: { label: string; type: string } }[];
};

export function CandidateCard({
  candidate,
  roleTitle,
  hasTaskQuestions,
  taskLink,
  updateStage,
  deleteCandidate,
  sendRejectionEmail,
  sendInterviewInviteEmail,
  sendOfferEmail,
  sendTaskInviteEmail,
  getTaskLink,
  convertToEmployee,
}: {
  candidate: CandidateWithAnswers;
  roleTitle: string;
  hasTaskQuestions: boolean;
  taskLink: string | null;
  updateStage: (formData: FormData) => Promise<void>;
  deleteCandidate: (formData: FormData) => Promise<void>;
  sendRejectionEmail: (formData: FormData) => Promise<void>;
  sendInterviewInviteEmail: (formData: FormData) => Promise<void>;
  sendOfferEmail: (formData: FormData) => Promise<void>;
  sendTaskInviteEmail: (formData: FormData) => Promise<void>;
  getTaskLink: (formData: FormData) => Promise<void>;
  convertToEmployee: (prevState: ConvertToEmployeeState, formData: FormData) => Promise<ConvertToEmployeeState>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const hasDetails =
    candidate.answers.length > 0 || candidate.generalAnswers.length > 0 || !!candidate.notes || !!candidate.howHeard;
  const googleFormAnswers =
    candidate.source === "GOOGLE_FORM" && candidate.notes ? parseGoogleFormNotes(candidate.notes) : null;
  const applicationAnswers = candidate.answers.filter((a) => a.roleQuestion.formType !== "TASK");
  const taskAnswers = candidate.answers.filter((a) => a.roleQuestion.formType === "TASK");

  return (
    <div id={`candidate-${candidate.id}`} className="rounded-card border border-border bg-paper p-4 scroll-mt-4">
      <div className="mb-3">
        <button
          type="button"
          onClick={() => dialogRef.current?.showModal()}
          className="text-left text-sm font-medium leading-snug text-ink hover:text-indigo"
        >
          {candidate.name}
        </button>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <CandidateSourceBadge source={candidate.source} />
          <span className="text-xs text-slate-light">Applied {formatDateShort(candidate.createdAt)}</span>
          {candidate.aiScore !== null && (
            <span
              title="AI fit score -- a ranking aid only, never a decision"
              className="rounded-btn bg-indigo-tint px-1.5 py-0.5 text-xs font-semibold text-indigo"
            >
              AI {candidate.aiScore}
            </span>
          )}
        </div>
        {candidate.aiRationale && (
          <p className="mt-1 text-xs italic text-slate-light">{candidate.aiRationale}</p>
        )}
      </div>
      <div className="space-y-1">
        {candidate.email && <p className="truncate text-xs text-slate">{candidate.email}</p>}
        {candidate.phone && <p className="text-xs text-slate">{candidate.phone}</p>}
        {candidate.yearsExperience && <p className="text-xs text-slate">{candidate.yearsExperience} experience</p>}
        {candidate.location && <p className="text-xs text-slate">📍 {candidate.location}</p>}
        {candidate.expectedPay && <p className="text-xs text-slate">Expects {candidate.expectedPay}</p>}
        {candidate.followedSocials.length > 0 && (
          <p className="text-xs text-slate-light">Says they follow: {candidate.followedSocials.join(", ")}</p>
        )}
      </div>
      {candidate.workSampleUrl && (
        <a
          href={resolveImageUrl(candidate.workSampleUrl)}
          target="_blank"
          rel="noreferrer"
          className="group mt-2 block"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- external Blob/Drive URL thumbnail, not worth next/image config */}
          <img
            src={resolveImageUrl(candidate.workSampleUrl)}
            alt={`${candidate.name}'s work sample`}
            className="h-28 w-full rounded-btn border border-border object-cover transition-opacity group-hover:opacity-90"
          />
          <span className="mt-1 block text-xs font-medium text-indigo group-hover:text-indigo-light">
            View full size ↗
          </span>
        </a>
      )}
      {candidate.cvUrl && (
        <a
          href={candidate.cvUrl}
          target="_blank"
          rel="noreferrer"
          className="mt-1 inline-block text-xs font-medium text-indigo hover:text-indigo-light"
        >
          View CV / resume
        </a>
      )}

      {hasDetails && (
        <button
          type="button"
          onClick={() => dialogRef.current?.showModal()}
          className="mt-2 block text-xs font-medium text-indigo hover:text-indigo-light"
        >
          View full application →
        </button>
      )}

      <form action={updateStage} className="mt-3">
        <select
          name="stage"
          defaultValue={candidate.stage}
          onChange={(e) => e.currentTarget.form?.requestSubmit()}
          className={`${inputClass} py-1.5 text-xs`}
        >
          {CANDIDATE_STAGE_ORDER.map((stage) => (
            <option key={stage} value={stage}>{CANDIDATE_STAGE_LABELS[stage]}</option>
          ))}
        </select>
      </form>

      {candidate.stage === "REJECTED" && (
        <EmailAction
          action={sendRejectionEmail}
          sentAt={candidate.rejectionEmailSentAt}
          hasEmail={!!candidate.email}
          confirmMessage={`Send a rejection email to ${candidate.name}${candidate.email ? ` at ${candidate.email}` : ""}?`}
          label="rejection email"
        />
      )}
      {candidate.stage === "SCREENING" && hasTaskQuestions && (
        <div className="mt-2 space-y-1.5">
          <EmailAction
            action={sendTaskInviteEmail}
            sentAt={candidate.taskInviteSentAt}
            hasEmail={!!candidate.email}
            confirmMessage={`Send the filtering task to ${candidate.name}${candidate.email ? ` at ${candidate.email}` : ""}?`}
            label="task invite"
          />
          {candidate.taskInviteSentAt && (
            <p className="text-[11px] text-slate-light">
              {candidate.taskSubmittedAt ? "Submitted" : "Not submitted yet"}
            </p>
          )}
          {taskLink ? (
            <CopyLinkButton link={taskLink} />
          ) : (
            <form action={getTaskLink}>
              <button type="submit" className="text-xs font-medium text-slate hover:text-ink">
                Get task link to send myself
              </button>
            </form>
          )}
        </div>
      )}
      {candidate.stage === "INTERVIEWING" && (
        <EmailAction
          action={sendInterviewInviteEmail}
          sentAt={candidate.interviewInviteSentAt}
          hasEmail={!!candidate.email}
          confirmMessage={`Send an interview invite to ${candidate.name}${candidate.email ? ` at ${candidate.email}` : ""}?`}
          label="interview invite"
        />
      )}
      {candidate.stage === "OFFER" && (
        <EmailAction
          action={sendOfferEmail}
          sentAt={candidate.offerEmailSentAt}
          hasEmail={!!candidate.email}
          confirmMessage={`Send an offer email to ${candidate.name}${candidate.email ? ` at ${candidate.email}` : ""}?`}
          label="offer email"
        />
      )}
      {candidate.stage === "HIRED" && (
        <ConvertToEmployeeAction candidate={candidate} roleTitle={roleTitle} action={convertToEmployee} />
      )}

      <ConfirmSubmitButton
        action={deleteCandidate}
        confirmMessage={`Delete ${candidate.name}? This can't be undone.`}
        className="mt-2 text-xs font-medium text-slate-light hover:text-orange"
      >
        Delete
      </ConfirmSubmitButton>

      <dialog
        ref={dialogRef}
        onClick={(e) => {
          if (e.target === dialogRef.current) dialogRef.current?.close();
        }}
        className="w-full max-w-2xl rounded-card border border-border bg-paper p-0 backdrop:bg-ink/40 open:flex open:flex-col"
      >
        <div className="flex items-start justify-between gap-4 border-b border-border p-6">
          <div>
            <h2 className="text-lg font-bold text-ink">{candidate.name}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <CandidateSourceBadge source={candidate.source} />
              {candidate.email && <span className="text-sm text-slate">{candidate.email}</span>}
              {candidate.phone && <span className="text-sm text-slate">{candidate.phone}</span>}
            </div>
          </div>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            className="rounded-btn border border-border px-3 py-1.5 text-sm font-medium text-slate hover:text-ink"
          >
            Close
          </button>
        </div>

        <div className="max-h-[70vh] overflow-y-auto p-6">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            {candidate.yearsExperience && (
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-slate-light">Experience</p>
                <p className="mt-0.5 text-sm text-ink">{candidate.yearsExperience}</p>
              </div>
            )}
            {candidate.location && (
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-slate-light">Location</p>
                <p className="mt-0.5 text-sm text-ink">{candidate.location}</p>
              </div>
            )}
            {candidate.expectedPay && (
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-slate-light">Expected pay</p>
                <p className="mt-0.5 text-sm text-ink">{candidate.expectedPay}</p>
              </div>
            )}
            {candidate.cvUrl && (
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-slate-light">CV / resume</p>
                <a
                  href={candidate.cvUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-0.5 block text-sm font-medium text-indigo hover:text-indigo-light"
                >
                  View
                </a>
              </div>
            )}
            {candidate.workSampleUrl && (
              <div className="col-span-2 sm:col-span-3">
                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-light">Work sample</p>
                <a href={resolveImageUrl(candidate.workSampleUrl)} target="_blank" rel="noreferrer" className="group inline-block">
                  {/* eslint-disable-next-line @next/next/no-img-element -- external Blob/Drive URL, not worth next/image config */}
                  <img
                    src={resolveImageUrl(candidate.workSampleUrl)}
                    alt={`${candidate.name}'s work sample`}
                    className="max-h-72 rounded-card border border-border object-contain transition-opacity group-hover:opacity-90"
                  />
                  <span className="mt-1 block text-xs font-medium text-indigo group-hover:text-indigo-light">
                    View full size ↗
                  </span>
                </a>
              </div>
            )}
            {candidate.followedSocials.length > 0 && (
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-slate-light">Says they follow</p>
                <p className="mt-0.5 text-sm text-ink">{candidate.followedSocials.join(", ")}</p>
              </div>
            )}
          </div>

          {(candidate.howHeard || candidate.answers.length > 0 || candidate.generalAnswers.length > 0 || candidate.notes) && (
            <div className="mt-6 space-y-5 border-t border-border pt-6">
              {candidate.howHeard && (
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-light">
                    How they heard about it
                  </p>
                  <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-ink">
                    {linkify(candidate.howHeard)}
                  </p>
                </div>
              )}
              {candidate.generalAnswers.map((a) => (
                <div key={a.id}>
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-light">
                    {a.generalQuestion.label}
                  </p>
                  <AnswerValue type={a.generalQuestion.type} value={a.value} label={a.generalQuestion.label} />
                </div>
              ))}
              {applicationAnswers.map((a) => (
                <div key={a.id}>
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-light">
                    {a.roleQuestion.label}
                  </p>
                  <AnswerValue type={a.roleQuestion.type} value={a.value} label={a.roleQuestion.label} />
                </div>
              ))}
              {taskAnswers.length > 0 && (
                <div className="space-y-5 border-t border-border pt-5">
                  <p className="text-xs font-semibold uppercase tracking-wide text-indigo">Filtering task answers</p>
                  {taskAnswers.map((a) => (
                    <div key={a.id}>
                      <p className="text-xs font-medium uppercase tracking-wide text-slate-light">
                        {a.roleQuestion.label}
                      </p>
                      <AnswerValue type={a.roleQuestion.type} value={a.value} label={a.roleQuestion.label} />
                    </div>
                  ))}
                </div>
              )}
              {googleFormAnswers
                ? googleFormAnswers.map((qa, i) => (
                    <div key={i}>
                      <p className="text-xs font-medium uppercase tracking-wide text-slate-light">{qa.question}</p>
                      <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-ink">{linkify(qa.value)}</p>
                    </div>
                  ))
                : candidate.notes && (
                    <div>
                      <p className="text-xs font-medium uppercase tracking-wide text-slate-light">Notes</p>
                      <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-ink">
                        {linkify(candidate.notes)}
                      </p>
                    </div>
                  )}
            </div>
          )}
        </div>
      </dialog>
    </div>
  );
}

function EmailAction({
  action,
  sentAt,
  hasEmail,
  confirmMessage,
  label,
}: {
  action: (formData: FormData) => Promise<void>;
  sentAt: Date | null;
  hasEmail: boolean;
  confirmMessage: string;
  label: string;
}) {
  if (!hasEmail) {
    return <p className="mt-2 text-xs text-slate-light">No email on file, can&rsquo;t send {label}.</p>;
  }

  return (
    <div className="mt-2">
      <ConfirmSubmitButton
        action={action}
        confirmMessage={confirmMessage}
        className="text-xs font-medium text-indigo hover:text-indigo-light"
      >
        {sentAt ? `Resend ${label}` : `Send ${label}`}
      </ConfirmSubmitButton>
      {sentAt && (
        <p className="mt-0.5 text-[11px] text-slate-light">
          Sent {sentAt.toLocaleDateString([], { month: "short", day: "numeric" })}
        </p>
      )}
    </div>
  );
}
