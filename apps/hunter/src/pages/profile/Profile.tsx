import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check as Tick, Undo2 } from "lucide-react";
import { type FormEvent, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { HunterError, messageOf } from "@/api/client";
import { useSaveProfile } from "@/api/profile";
import { automationQuery, profileQuery } from "@/api/queries";
import type { AutomationStatus, Profile as SavedProfile } from "@/api/types";
import { useNotify } from "@/app/notices";
import { useAsk } from "@/app/questions";
import { useSession } from "@/app/session";
import { needsTerms, NOT_TURNED_ON } from "@/domain/automation";
import { applyModeLabel } from "@/domain/labels";
import { DISCARD_QUESTION, NO_ACTIVE_DAY, SAVE_BLOCKED } from "@/domain/profile";
import { NOT_SAVED } from "@/domain/stepup";
import { useKept } from "@/lib/draft";
import { useFocusLater } from "@/lib/focus-later";
import { Button } from "@/ui/Button";
import { PageHead } from "@/ui/PageHead";
import { Panel } from "@/ui/Panel";
import { Failure, Loading, Message, OutOfDate } from "@/ui/States";
import { AboutYou } from "./AboutYou";
import { AIModel } from "./AIModel";
import type { Editing } from "./fields";
import { changeOf, formOf, type ProfileForm, problemsOf, refusedFields, sameForm, type TextField } from "./form";
import { HowHunterWorks, modeId } from "./HowHunterWorks";
import { FIRST_DAY, Pace } from "./Pace";
import { useTerms } from "./Terms";

/** The parts that an address can lead to. `/profile` is About you, at the top. */
const PARTS = new Set(["#automation", "#pace", "#ai-model"]);

/** The edits, kept in memory among the session's answers until they are saved or discarded. */
const DRAFT = "profile";

/** About you, How Hunter works and Pace & budget, which are one form, and AI model, which is not. */
export default function Profile() {
  const profile = useQuery(profileQuery);
  const automation = useQuery(automationQuery);
  const saved = profile.data;
  // Without the status the automatic modes stay unavailable: it is not the page.
  const isReady = saved !== undefined && !automation.isPending;
  useToPart(isReady);

  return (
    <>
      <PageHead name="Profile" title="Profile" />
      <OutOfDate queries={[profile]} />
      <div className="mt-5 grid gap-5">
        {isReady ? (
          <Editor saved={saved} status={automation.data ?? null} />
        ) : (
          <Panel title="About you" id="about">
            {profile.error ? (
              <Failure
                what="Your profile could not be loaded."
                error={profile.error}
                onRetry={() => void profile.refetch()}
              />
            ) : (
              <Loading label="Loading your profile…" rows={6} />
            )}
          </Panel>
        )}
        <AIModel />
      </div>
    </>
  );
}

type Said = { tone: "error" | "warn"; text: string } | null;

function Editor({ saved, status }: { saved: SavedProfile; status: AutomationStatus | null }) {
  const [draft, setDraft] = useKept<ProfileForm | null>(DRAFT, null);
  const base = useMemo(() => formOf(saved), [saved]);
  const form = draft ?? base;
  const isDirty = draft !== null && !sameForm(draft, base);
  const latest = useRef(form);
  latest.current = form;
  const savedNow = useRef(saved);
  savedNow.current = saved;

  const saving = useSaveProfile();
  const [askTerms, terms] = useTerms();
  const ask = useAsk();
  const notify = useNotify();
  const focusLater = useFocusLater();
  const formRef = useRef<HTMLFormElement>(null);
  const [isAttempted, setIsAttempted] = useState(false);
  const [refused, setRefused] = useState<Record<string, string>>({});
  const [hasNoDay, setHasNoDay] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  const [toInvalid, setToInvalid] = useState(0);
  useUnloadGuard(isDirty, formRef);

  const problems = problemsOf(form);

  // After a refused Save, the first field marked takes the focus.
  useEffect(() => {
    if (!toInvalid) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [toInvalid]);

  const edit = (patch: Partial<ProfileForm>) => {
    const next = { ...latest.current, ...patch };
    latest.current = next;
    setDraft(next);
    if (patch.pace_active_days) setHasNoDay(false);
    const gone = Object.keys(patch).filter((name) => name !== "text" && refused[name]);
    if (gone.length)
      setRefused((now) => Object.fromEntries(Object.entries(now).filter(([name]) => !gone.includes(name))));
  };

  const setText = (name: TextField, value: string) => {
    edit({ text: { ...latest.current.text, [name]: value } });
    if (refused[name]) setRefused(({ [name]: _, ...rest }) => rest);
  };

  /** Beside a field: what the server said of it, or what is wrong once it was changed or Save pressed. */
  const problem = (name: string): string | null => {
    if (refused[name]) return refused[name];
    const found = problems[name];
    if (!found) return null;
    if (isAttempted) return found;
    if (name.startsWith("skill:")) {
      const key = Number(name.split(":")[1]);
      const row = form.skills.find((item) => item.key === key);
      const before = base.skills.find((item) => item.key === key);
      const isSame =
        before && row && before.name === row.name && before.years === row.years && before.level === row.level;
      return isSame ? null : found;
    }
    return form.text[name as TextField] !== base.text[name as TextField] ? found : null;
  };

  const editing: Editing = { form, edit, setText, problem };

  /** Save waits for every field. The first bad one takes the focus and says why. */
  const isBlocked = (next: ProfileForm): boolean => {
    if (Object.keys(problemsOf(next)).length) {
      setIsAttempted(true);
      setSaid({ tone: "error", text: SAVE_BLOCKED });
      setToInvalid((count) => count + 1);
      return true;
    }
    if (!next.pace_active_days) {
      setHasNoDay(true);
      setSaid({ tone: "error", text: NO_ACTIVE_DAY });
      focusLater(FIRST_DAY);
      return true;
    }
    return false;
  };

  /** PUT the form. Accepted terms say so in the body, and a step-up may be asked for. */
  const save = async (next: ProfileForm, isAcknowledged = false): Promise<boolean> => {
    setSaid(null);
    setRefused({});
    if (isBlocked(next)) return false;
    const before = savedNow.current;
    try {
      const outcome = await saving.mutateAsync({ change: changeOf(next, before), isAcknowledged });
      if (!outcome.isDone) {
        setSaid({ tone: "warn", text: NOT_SAVED });
        return false;
      }
      setDraft(null);
      setIsAttempted(false);
      const mode = outcome.value.apply_mode;
      if (mode !== before.apply_mode) {
        notify({ text: `Profile saved. Mode: ${applyModeLabel(mode)}.` });
        focusLater(modeId(mode));
      } else {
        notify({ text: "Profile saved." });
      }
      return true;
    } catch (error) {
      // A refusal of the account goes to the gate.
      if (error instanceof HunterError && error.isDenied) return false;
      const { fields, text } = refusedFields(error instanceof HunterError ? error.problems : []);
      setRefused(fields);
      setSaid({ tone: "error", text: text ?? messageOf(error) });
      if (text) setToInvalid((count) => count + 1);
      return false;
    }
  };

  /** Turning an automatic mode on: the terms, then the save. A cancel or a refusal puts the saved mode back. */
  const turnOn = async (next: ProfileForm) => {
    const back = () => edit({ apply_mode: savedNow.current.apply_mode });
    if (Object.keys(problemsOf(next)).length || !next.pace_active_days) {
      back();
      isBlocked(next);
      return;
    }
    const isAccepted = await askTerms(next.apply_mode);
    if (isAccepted && (await save(next, true))) return;
    back();
    if (!isAccepted) notify({ text: NOT_TURNED_ON });
  };

  const onMode = (mode: string) => {
    edit({ apply_mode: mode });
    if (needsTerms(mode, savedNow.current.apply_mode)) void turnOn(latest.current);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (saving.isPending) return;
    const next = latest.current;
    if (needsTerms(next.apply_mode, savedNow.current.apply_mode)) void turnOn(next);
    else void save(next);
  };

  const discard = async () => {
    if (!(await ask({ ...DISCARD_QUESTION, isDestructive: true }))) return;
    setDraft(null);
    setRefused({});
    setIsAttempted(false);
    setHasNoDay(false);
    setSaid(null);
    notify({ text: "Changes discarded." });
    document.querySelector<HTMLElement>("h1")?.focus();
  };

  return (
    <>
      {isDirty && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg bg-blaze-tint px-4 py-2"
        >
          <p className="text-sm">You have unsaved changes. They stay here until you save or discard them.</p>
          <Button look="quiet" icon={Undo2} onClick={() => void discard()}>
            Discard changes
          </Button>
        </div>
      )}
      <form ref={formRef} noValidate onSubmit={submit} aria-label="Profile" className="grid gap-5">
        <AboutYou editing={editing} />
        <HowHunterWorks editing={editing} profile={saved} status={status} onMode={onMode} askTerms={askTerms} />
        <Pace editing={editing} profile={saved} status={status} hasNoDay={hasNoDay} />
        <div className="grid justify-items-start gap-3">
          <Button type="submit" look="primary" icon={Tick} isBusy={saving.isPending}>
            Save profile
          </Button>
          {said && <Message tone={said.tone}>{said.text}</Message>}
        </div>
      </form>
      {terms}
    </>
  );
}

/**
 * Closing or reloading the tab asks first while there are unsaved edits, also from another
 * page of the app, where they wait. The question goes with the edits, and with the session.
 */
const guards = new WeakMap<QueryClient, () => void>();

function useUnloadGuard(isDirty: boolean, anchor: RefObject<HTMLElement | null>) {
  const client = useQueryClient();
  const { signal } = useSession();
  useEffect(() => {
    if (!isDirty) {
      guards.get(client)?.();
      return;
    }
    if (guards.has(client)) return;
    // The app's frame stays while its pages change. Without it the app is gone.
    const frame = anchor.current?.closest("main") ?? anchor.current;
    const guard = (event: BeforeUnloadEvent) => {
      if (!frame?.isConnected || signal.aborted) return stop();
      event.preventDefault();
      // Older browsers ask only when this is set.
      event.returnValue = "";
    };
    const stop = () => {
      window.removeEventListener("beforeunload", guard);
      signal.removeEventListener("abort", stop);
      guards.delete(client);
    };
    guards.set(client, stop);
    window.addEventListener("beforeunload", guard);
    signal.addEventListener("abort", stop);
    // No cleanup: the question outlives the page, as the edits do.
  }, [anchor, client, isDirty, signal]);
}

/** `/profile#pace` scrolls to that part once it is there, and gives its heading the focus. */
function useToPart(isReady: boolean) {
  const { hash, key } = useLocation();
  useEffect(() => {
    if (!isReady || !PARTS.has(hash)) return;
    const part = document.getElementById(hash.slice(1));
    part?.scrollIntoView({ block: "start" });
    document.getElementById(`${hash.slice(1)}-title`)?.focus({ preventScroll: true });
  }, [isReady, hash, key]);
}
