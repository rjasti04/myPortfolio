import { useQuery } from "@tanstack/react-query";
import { Pause, Play, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { HunterError, messageOf } from "@/api/client";
import { useConfirmAgain, usePause, useResume } from "@/api/profile";
import { discoveryQuery } from "@/api/queries";
import type { AutomationStatus, Profile } from "@/api/types";
import { useNotify } from "@/app/notices";
import type { Outcome } from "@/app/stepup";
import {
  automationParts,
  consentDate,
  consentOf,
  consentText,
  consentTone,
  DONE,
  lastSeen,
  pauseOf,
  WAITING_TITLE,
  waitingList,
  workerState,
  workerText,
  workerTone,
} from "@/domain/automation";
import { NOT_CHANGED } from "@/domain/stepup";
import { useFocusLater } from "@/lib/focus-later";
import { Button } from "@/ui/Button";
import { Message } from "@/ui/States";
import { Tag } from "@/ui/Tag";
import { SubHead } from "./fields";

export const AUTO_TITLE = "automation-auto-title";

/** The labels' tones, as the tags draw them. Each tag says its state in words as well. */
export const tagTone = (tone: string) =>
  tone === "ok" ? "good" : tone === "warn" ? "you" : tone === "danger" ? "bad" : "plain";

interface AutomationProps {
  /** `/automation/status`, or null when it could not be read. */
  status: AutomationStatus | null;
  /** As saved. */
  profile: Profile;
  askTerms: (mode: string | null, isAgain?: boolean) => Promise<boolean>;
}

/**
 * The worker, the consent with its expiry and "Confirm again", the warm-up, a pause in words
 * with Resume, "Pause everything", and what Autonomous mode still leaves for the user. Each
 * of these changes acts at once, outside the form.
 */
export function Automation({ status, profile, askTerms }: AutomationProps) {
  const pause = usePause();
  const resume = useResume();
  const confirm = useConfirmAgain();
  const isAutonomous = profile.apply_mode === "autonomous";
  // Only Autonomous mode's waiting list reads it. Without it that list has only the portals.
  const discovery = useQuery({ ...discoveryQuery, enabled: isAutonomous });
  const [said, setSaid] = useState<{ tone: "error" | "warn"; text: string } | null>(null);
  const notify = useNotify();
  const focusLater = useFocusLater();

  const worker = workerState(status);
  const seen = lastSeen(status);
  const parts = automationParts(status, profile);
  const paused = pauseOf(status, profile);
  const waits = isAutonomous ? waitingList(status, discovery.data ?? null) : [];
  const consent = status && parts.showsConsent ? consentOf(status) : null;
  const expiry = status && consent ? consentDate(status) : null;

  const run = async (action: () => Promise<Outcome<unknown>>, done: string) => {
    setSaid(null);
    try {
      const outcome = await action();
      if (!outcome.isDone) return setSaid({ tone: "warn", text: NOT_CHANGED });
      notify({ text: done });
      focusLater(AUTO_TITLE);
    } catch (error) {
      // A refusal of the account goes to the gate.
      if (!(error instanceof HunterError && error.isDenied)) setSaid({ tone: "error", text: messageOf(error) });
    }
  };

  const confirmAgain = async () => {
    if (!(await askTerms(null, true))) return;
    await run(() => confirm.mutateAsync(), DONE.confirm);
  };

  return (
    <section aria-labelledby={AUTO_TITLE} className="grid gap-3">
      <SubHead id={AUTO_TITLE}>Automatic submission</SubHead>
      {paused && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md bg-blaze-tint px-3 py-2">
          <p className="text-sm">{paused.text}</p>
          {paused.canResume && (
            <Button
              look="primary"
              icon={Play}
              isBusy={resume.isPending}
              onClick={() => void run(() => resume.mutateAsync(), DONE.resume)}
            >
              Resume
            </Button>
          )}
        </div>
      )}
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
        <span className="inline-flex flex-wrap items-center gap-2" data-worker={worker}>
          <Tag tone={tagTone(workerTone(worker))}>{workerText(worker)}</Tag>
          {seen && <span className="text-soft">{seen}</span>}
        </span>
        {consent && (
          <span className="inline-flex flex-wrap items-center gap-2" data-consent={consent}>
            <Tag tone={tagTone(consentTone(consent))}>{consentText(consent)}</Tag>
            {expiry && <span className="text-soft">{expiry}</span>}
          </span>
        )}
      </p>
      {parts.notice && <p className="text-sm text-soft">{parts.notice}</p>}
      {parts.warmup && <p className="text-sm text-soft">{parts.warmup}</p>}
      {(parts.canConfirmAgain || parts.canPause) && (
        <div className="flex flex-wrap gap-2">
          {parts.canConfirmAgain && (
            <Button icon={ShieldCheck} isBusy={confirm.isPending} onClick={() => void confirmAgain()}>
              Confirm again
            </Button>
          )}
          {parts.canPause && (
            <Button
              icon={Pause}
              isBusy={pause.isPending}
              onClick={() => void run(() => pause.mutateAsync(), DONE.pause)}
            >
              Pause everything
            </Button>
          )}
        </div>
      )}
      {waits.length > 0 && (
        <div>
          <h4 id="automation-waits-title" className="text-sm font-bold">
            {WAITING_TITLE}
          </h4>
          <ul aria-labelledby="automation-waits-title" className="mt-1 grid list-disc gap-1 pl-5 text-sm">
            {waits.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {said && <Message tone={said.tone}>{said.text}</Message>}
    </section>
  );
}
