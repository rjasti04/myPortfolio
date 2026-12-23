import { Circle, CircleCheck } from "lucide-react";
import { Link } from "react-router-dom";
import type { Setup } from "@/api/types";
import { humanize, mailProviderLabel } from "@/domain/labels";
import { Panel } from "@/ui/Panel";

const PROFILE_FIELDS: Record<string, string> = {
  legal_first_name: "legal first name",
  legal_last_name: "legal last name",
  contact_email: "contact email",
  phone_e164: "phone",
  country: "country",
  regions: "regions",
};

interface Step {
  title: string;
  detail: string;
  isDone: boolean;
  to?: string;
}

function stepsOf({ active_resume, resumes, profile_ready, profile_missing, core_answers, mail, applications }: Setup) {
  const missing = profile_missing.map((field) => PROFILE_FIELDS[field] ?? humanize(field)).join(", ");
  const steps: Step[] = [
    {
      title: "Resume",
      detail: active_resume
        ? `Default: ${active_resume.name}`
        : resumes
          ? "Choose a default resume."
          : "Upload your resume.",
      isDone: active_resume !== null,
      to: "/resumes",
    },
    {
      title: "Profile basics",
      detail: profile_ready ? "Your name and contact details are in." : `Missing: ${missing || "your details"}.`,
      isDone: profile_ready,
      to: "/profile",
    },
    {
      title: "Key answers",
      detail: `${core_answers.answered} of ${core_answers.total} answered`,
      isDone: core_answers.answered >= core_answers.total,
      to: "/answers",
    },
    {
      title: "Email (optional)",
      detail: mail.connected
        ? `Connected${mail.provider ? ` through ${mailProviderLabel(mail.provider)}` : ""}.`
        : "Connect a mailbox so Hunter can spot employer replies.",
      isDone: mail.connected,
      to: "/email",
    },
    {
      title: "First job",
      detail: applications ? "Your first job is in the list." : "Add one from its link.",
      isDone: applications > 0,
    },
  ];
  return steps;
}

/** What Hunter needs before it can apply for you. It goes away when all of it is there. */
export function SetUp({ setup }: { setup: Setup }) {
  const steps = stepsOf(setup);
  const done = steps.filter(({ isDone }) => isDone).length;
  return (
    <Panel title="Get set up" actions={<p className="text-sm text-soft">{`${done} of ${steps.length} done`}</p>}>
      <ul>
        {steps.map(({ title, detail, isDone, to }) => (
          <li key={title} className="relative flex gap-3 border-t border-line px-4 py-2.5 sm:px-5">
            {isDone ? (
              <CircleCheck aria-hidden size={18} className="mt-0.5 shrink-0 text-brand-text" />
            ) : (
              <Circle aria-hidden size={18} className="mt-0.5 shrink-0 text-faint" />
            )}
            <div className="min-w-0">
              <p className="font-semibold">
                {to ? (
                  <Link to={to} className="rounded underline-offset-4 after:absolute after:inset-0 hover:underline">
                    {title}
                  </Link>
                ) : (
                  title
                )}
                <span className="sr-only">{isDone ? " (done)" : " (to do)"}</span>
              </p>
              <p className="text-sm text-soft">{detail}</p>
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
