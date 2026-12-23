import { clsx } from "clsx";
import {
  ArrowDown,
  Building2,
  CalendarX,
  Check,
  CircleCheck,
  CircleX,
  Eye,
  type LucideIcon,
  RotateCcw,
  Send,
  SkipForward,
  Undo2,
} from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { JobDetail } from "@/api/types";
import { canSwitch, stepsOf, submitterOf } from "@/domain/detail";
import { blockReasonLabel, statusLabel, statusNextStep, vendorLabel } from "@/domain/labels";
import { momentOf } from "@/lib/dates";
import { useKeepFocus } from "@/lib/keep-focus";
import { Button } from "@/ui/Button";
import { Field, Select } from "@/ui/Field";
import { Panel } from "@/ui/Panel";
import { Message } from "@/ui/States";
import { StatusName } from "@/ui/Trail";
import type { Claims } from "./claims";
import type { Steps } from "./steps";
import { TailorForm } from "./TailorForm";

interface NextStepProps {
  id: string;
  detail: JobDetail;
  claims: Claims;
  steps: Steps;
}

/**
 * What to do now: the one thing the job waits for first, then all else the server allows.
 * When a step is done and its button gone, the focus goes to this panel's title.
 */
export function NextStep({ id, detail, claims, steps }: NextStepProps) {
  const { application, package: resume } = detail;
  const { status, block_reason, version } = application;
  const { steps: allowed, first } = stepsOf(detail);
  const { take, taking, problem } = steps;
  const panel = useRef<HTMLDivElement>(null);
  useKeepFocus(panel);

  const at = momentOf(detail.scheduled_at);
  const line = status === "scheduled" && at ? `Scheduled for ${at}.` : statusNextStep(status);
  const submitter = submitterOf(detail, at);
  const look = (step: string) => (step === first ? "primary" : "outline");
  const isTaking = (step: string) => taking?.is === step;
  const tailor = <TailorForm id={id} detail={detail} isFirst={first === "tailor"} steps={steps} />;

  /** Each step's own controls. Short ones share a line at the end. */
  const long: Partial<Record<string, ReactNode>> = {
    resolve_uncertain: (
      <>
        <p className="text-sm text-soft">
          Look for a confirmation email from the employer, or sign in to their site, then say what happened. Hunter will
          not try again on its own.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            look="primary"
            icon={CircleCheck}
            isBusy={taking?.is === "resolve_uncertain" && taking.outcome === "submitted"}
            onClick={() => take({ is: "resolve_uncertain", outcome: "submitted" })}
            data-keep="submitted"
          >
            It was submitted
          </Button>
          <Button
            icon={CircleX}
            isBusy={taking?.is === "resolve_uncertain" && taking.outcome === "not_submitted"}
            onClick={() => take({ is: "resolve_uncertain", outcome: "not_submitted" })}
            data-keep="not-submitted"
          >
            It was not submitted
          </Button>
        </div>
      </>
    ),
    approve: resume && (
      <Approve
        claims={claims}
        isBusy={isTaking("approve")}
        onApprove={() =>
          take({ is: "approve", package_sha256: resume.package_sha256, accepted_claims: claims.accepted })
        }
      />
    ),
    unschedule: (
      <Button
        look={look("unschedule")}
        icon={CalendarX}
        isBusy={isTaking("unschedule")}
        onClick={() => take({ is: "unschedule" })}
        data-keep="unschedule"
      >
        Unschedule
      </Button>
    ),
    applied: (
      <Button
        look={look("applied")}
        icon={Send}
        isBusy={isTaking("applied")}
        onClick={() => take({ is: "applied" })}
        data-keep="applied"
      >
        I applied
      </Button>
    ),
    outcome: detail.allowed_outcomes.length > 0 && (
      <Choice
        // Another status has other outcomes.
        key={version}
        label="Outcome"
        action="Record outcome"
        icon={Check}
        kind="outcome"
        values={detail.allowed_outcomes}
        isFirst={first === "outcome"}
        isBusy={isTaking("outcome")}
        onChoose={(outcome) => take({ is: "outcome", outcome })}
      />
    ),
    reopen: application.allowed_moves.length > 0 && (
      <Choice
        key={version}
        label="Reopen as"
        action="Reopen"
        icon={RotateCcw}
        kind="reopen"
        values={application.allowed_moves}
        isFirst={false}
        isBusy={isTaking("reopen")}
        onChoose={(to) => take({ is: "reopen", to })}
      />
    ),
    tailor:
      first === "tailor" ? (
        tailor
      ) : (
        <details>
          <summary className="w-fit rounded text-sm font-semibold text-brand-text">Tailor it again</summary>
          <div className="mt-3">{tailor}</div>
        </details>
      ),
  };
  const shown = [first, ...allowed.filter((step) => step !== first)].filter((step) => step && long[step]);
  const vendor = detail.posting.employer_target || application.employer_target;

  return (
    <div ref={panel}>
      <Panel title="Next step" actions={<StatusName status={status} />}>
        <div className="border-t border-line px-4 py-4 sm:px-5">
          {line && <p>{line}</p>}
          {submitter && <p className="mt-1 text-sm text-soft">{submitter}</p>}
          {status === "needs_input" && block_reason && (
            <div className="mt-3">
              <Message tone="warn">Waiting on: {blockReasonLabel(block_reason)}</Message>
            </div>
          )}
          {shown.map((step) => (
            <div key={step} className="mt-4">
              {long[step as string]}
            </div>
          ))}
          {canSwitch(detail) && (
            <div className="mt-4">
              <p className="mb-2 text-sm text-soft">
                This job is also on the employer's own site{vendor && ` (${vendorLabel(vendor)})`}. Switching moves it
                there and tailors it again.
              </p>
              <Button
                icon={Building2}
                isBusy={isTaking("employer_switch")}
                onClick={() => take({ is: "employer_switch" })}
                data-keep="switch"
              >
                Switch to employer site
              </Button>
            </div>
          )}
          {problem && (
            <div className="mt-4">
              <Message tone="error">{problem.text}</Message>
            </div>
          )}
        </div>
        {(allowed.includes("undo") || allowed.includes("skip")) && (
          <div className="flex flex-wrap gap-1 border-t border-line px-2 py-1.5 sm:px-3">
            {allowed.includes("undo") && (
              <Button
                look="quiet"
                icon={Undo2}
                isBusy={isTaking("undo")}
                onClick={() => take({ is: "undo" })}
                data-keep="undo"
              >
                Undo last move
              </Button>
            )}
            {allowed.includes("skip") && (
              <Button
                look="quiet"
                icon={SkipForward}
                isBusy={isTaking("skip")}
                onClick={() => take({ is: "skip" })}
                data-keep="skip"
              >
                Skip this job
              </Button>
            )}
          </div>
        )}
      </Panel>
    </div>
  );
}

interface ApproveProps {
  claims: Claims;
  isBusy: boolean;
  onApprove: () => void;
}

/** Where Ctrl+Enter already means something, such as a new tab for a link. */
const TAKES_ENTER = "a[href], button, select, textarea, input:not([type=checkbox])";

function Approve({ claims, isBusy, onApprove }: ApproveProps) {
  const id = useId();
  const { isChanged, left } = claims;
  const isLocked = isChanged || left > 0;
  const approve = useRef(onApprove);
  useEffect(() => {
    approve.current = onApprove;
  });

  useEffect(() => {
    if (isLocked) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.repeat || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest(TAKES_ENTER)) return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      approve.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isLocked]);

  return (
    <>
      {isChanged && (
        <div className="mb-3 space-y-2">
          <Message tone="warn">
            This package changed since you opened it, for example in another tab. Look through it again before you
            approve it.
          </Message>
          <Button icon={Eye} onClick={claims.accept} data-keep="seen">
            I have looked through it
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          look="primary"
          icon={Check}
          disabled={isLocked}
          isBusy={isBusy}
          aria-describedby={id}
          onClick={onApprove}
          data-keep="approve"
        >
          Approve
        </Button>
        {left > 0 && (
          <Button look="quiet" icon={ArrowDown} onClick={claims.show}>
            Confirm {left} {left === 1 ? "claim" : "claims"} first
          </Button>
        )}
      </div>
      <p id={id} className={clsx("mt-2 text-sm text-soft", !isLocked && "pointer-coarse:hidden")}>
        {left > 0
          ? `${claims.line}.`
          : isChanged
            ? "Look through the new package first."
            : "Ctrl or ⌘ + Enter approves too."}
      </p>
    </>
  );
}

interface ChoiceProps {
  label: string;
  action: string;
  icon: LucideIcon;
  kind: string;
  values: string[];
  isFirst: boolean;
  isBusy: boolean;
  onChoose: (value: string) => void;
}

/** One of several statuses, and the button that takes it. */
function Choice({ label, action, icon, kind, values, isFirst, isBusy, onChoose }: ChoiceProps) {
  const [value, setValue] = useState(values[0] as string);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!isBusy) onChoose(value);
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <Field label={label} className="min-w-0 flex-[1_1_9rem]">
        {(control) => (
          <Select
            {...control}
            value={value}
            options={values.map((status) => [status, statusLabel(status)])}
            onPick={setValue}
          />
        )}
      </Field>
      <Button type="submit" look={isFirst ? "primary" : "outline"} icon={icon} isBusy={isBusy} data-keep={kind}>
        {action}
      </Button>
    </form>
  );
}
