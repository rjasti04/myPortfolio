import { Pause, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { HunterError, messageOf } from "@/api/client";
import { usePortalAutomation, usePortalAutonomous } from "@/api/portal";
import type { AutomationStatus } from "@/api/types";
import { useNotify } from "@/app/notices";
import type { Outcome } from "@/app/stepup";
import {
  ACCEPT,
  autonomousSwitch,
  consentCard,
  consentIds,
  DONE,
  EXPERIMENTAL,
  type PortalEntry,
  portalEntries,
  portalRefusal,
  tickFirst,
} from "@/domain/portal";
import { NOT_CHANGED } from "@/domain/stepup";
import { Button } from "@/ui/Button";
import { Check } from "@/ui/Check";
import { Panel } from "@/ui/Panel";
import { Tag } from "@/ui/Tag";
import { isDenied, type Said, Saying, tagTone } from "./shared";

/** What a refusal says, worded for the vendor it is about. */
const refusalOf = (error: unknown, name: string) =>
  portalRefusal(error instanceof HunterError ? error.code : null, messageOf(error), name);

/** Runs a switch. True once it is done; otherwise says why beside it. */
function useSwitch(name: string, onSaid: (said: Said) => void) {
  return async (action: () => Promise<Outcome<unknown>>): Promise<boolean> => {
    onSaid(null);
    try {
      const outcome = await action();
      if (outcome.isDone) return true;
      onSaid({ tone: "warn", text: NOT_CHANGED });
    } catch (error) {
      if (!isDenied(error)) onSaid({ tone: "error", text: refusalOf(error, name) });
    }
    return false;
  };
}

/**
 * Gives the focus to the control that answers the same question once the server's answer is
 * drawn, which removes the one that had it: the status reaches the card a moment after the
 * change resolves. Where that control is not drawn, the card's heading (WCAG 2.4.3).
 */
function useFocusWhenDrawn(): (id: string, fallback: string) => void {
  const wanted = useRef<{ id: string; fallback: string } | null>(null);
  const [, setTurn] = useState(0);
  useEffect(() => {
    const want = wanted.current;
    if (!want) return;
    const target = document.getElementById(want.id);
    if (target) {
      wanted.current = null;
      target.focus();
    } else if (!document.activeElement || document.activeElement === document.body) {
      wanted.current = null;
      document.getElementById(want.fallback)?.focus();
    }
  });
  return (id, fallback) => {
    wanted.current = { id, fallback };
    setTurn((turn) => turn + 1);
  };
}

/** One consent card per portal vendor the status offers, Workday first. */
export function PortalCards({ status }: { status: AutomationStatus }) {
  return portalEntries(status).map((entry) => <ConsentCard key={entry.vendor} status={status} entry={entry} />);
}

const terms = "max-h-48 overflow-y-auto rounded-md border border-line px-3 py-2 text-sm whitespace-pre-line";

/**
 * The consent, as plain text, with what the switch lets Hunter do. Enable and "Confirm again"
 * go only with the box ticked, and through the step-up when the server asks. Disable needs
 * neither.
 */
function ConsentCard({ status, entry }: { status: AutomationStatus; entry: PortalEntry }) {
  const card = consentCard(status, entry);
  const ids = consentIds(entry.vendor);
  const name = entry.label;
  const automation = usePortalAutomation();
  const notify = useNotify();
  const focusWhenDrawn = useFocusWhenDrawn();
  // The wording that was ticked. A status with other wording, or another version, is not accepted by it.
  const [ticked, setTicked] = useState<string | null>(null);
  const wording = `${entry.consent_version}\n${entry.consent_text}`;
  const isTicked = ticked === wording;
  const [isUnticked, setIsUnticked] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  const box = useRef<HTMLInputElement>(null);
  const run = useSwitch(name, setSaid);
  const heading = `${ids.card}-title`;

  const turnOn = async () => {
    if (automation.isPending) return;
    if (!isTicked) {
      setIsUnticked(true);
      setSaid({ tone: "error", text: tickFirst(name) });
      box.current?.focus();
      return;
    }
    const wasOn = Boolean(entry.enabled);
    const isDone = await run(() =>
      automation.mutateAsync({ vendor: entry.vendor, enabled: true, version: entry.consent_version }),
    );
    if (!isDone) return;
    setTicked(null);
    notify({ text: wasOn ? DONE.confirmed(name) : DONE.enabled(name) });
    focusWhenDrawn(ids.disable, heading);
  };

  const turnOff = async () => {
    if (automation.isPending) return;
    if (!(await run(() => automation.mutateAsync({ vendor: entry.vendor, enabled: false })))) return;
    notify({ text: DONE.disabled(name) });
    focusWhenDrawn(ids.enable, heading);
  };

  return (
    <Panel title={card.title} id={ids.card}>
      <div className="grid gap-3 px-4 pb-5 sm:px-5" data-vendor={entry.vendor}>
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <Tag tone={tagTone(card.badge.tone)}>{card.badge.text}</Tag>
          {card.isExperimental && <Tag tone="you">{EXPERIMENTAL}</Tag>}
          {card.expiry && <span className="text-soft">{card.expiry}</span>}
        </p>
        <p className="max-w-prose text-sm text-soft">{card.purpose}</p>
        {card.experimentalNote && <p className="max-w-prose text-sm text-soft">{card.experimentalNote}</p>}
        {card.warning && <p className="rounded-md bg-blaze-tint px-3 py-2 text-sm">{card.warning}</p>}
        {/* Plain text, never markup. It can be long: it scrolls, and takes the focus to do so. */}
        <div id={ids.text} role="region" aria-label={card.termsLabel} tabIndex={0} className={terms}>
          {entry.consent_text}
        </div>
        {card.asksConsent && (
          <Check
            ref={box}
            id={ids.ack}
            name="portal_consent"
            label={<span className="font-semibold">{ACCEPT}</span>}
            checked={isTicked}
            aria-invalid={isUnticked || undefined}
            aria-describedby={ids.text}
            onChange={(event) => {
              setTicked(event.target.checked ? wording : null);
              if (event.target.checked) {
                setIsUnticked(false);
                setSaid(null);
              }
            }}
          />
        )}
        {(card.asksConsent || card.canDisable) && (
          <div className="flex flex-wrap gap-2">
            {card.asksConsent && (
              <Button
                id={entry.enabled ? ids.confirm : ids.enable}
                look="primary"
                icon={ShieldCheck}
                aria-label={card.consentActionLabel ?? undefined}
                isBusy={automation.isPending && automation.variables?.enabled === true}
                onClick={() => void turnOn()}
              >
                {card.consentAction}
              </Button>
            )}
            {card.canDisable && (
              <Button
                id={ids.disable}
                icon={Pause}
                aria-label={card.disableLabel ?? undefined}
                isBusy={automation.isPending && automation.variables?.enabled === false}
                onClick={() => void turnOff()}
              >
                Disable
              </Button>
            )}
          </div>
        )}
        <Saying said={said} />
        <Autonomous entry={entry} />
      </div>
    </Panel>
  );
}

/** "Let Autonomous mode create employer accounts", with its own consent and expiry. On asks for a step-up. */
function Autonomous({ entry }: { entry: PortalEntry }) {
  const autonomous = usePortalAutonomous();
  const notify = useNotify();
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [said, setSaid] = useState<Said>(null);
  const run = useSwitch(entry.label, setSaid);
  const shown = autonomousSwitch(entry);
  if (!shown) return null;

  const flip = async (isOn: boolean) => {
    if (autonomous.isPending) return;
    setWanted(isOn);
    const isDone = await run(() =>
      autonomous.mutateAsync({ vendor: entry.vendor, enabled: isOn, version: entry.autonomous_consent_version }),
    );
    // As the server has it now.
    setWanted(null);
    if (isDone) notify({ text: DONE.autonomous(entry.label, isOn) });
  };

  return (
    <div className="grid gap-2 border-t border-line pt-3" data-autonomous={entry.vendor}>
      <h3 className="font-bold">{shown.heading}</h3>
      <div id={`${shown.id}-text`} role="region" aria-label={shown.termsLabel} tabIndex={0} className={terms}>
        {shown.text}
      </div>
      <Check
        id={shown.id}
        name="portal_autonomous"
        label={shown.label}
        hint={shown.hint}
        checked={wanted ?? shown.isOn}
        disabled={shown.isDisabled}
        aria-describedby={`${shown.id}-text ${shown.id}-hint`}
        onChange={(event) => void flip(event.target.checked)}
      />
      <Saying said={said} />
    </div>
  );
}
