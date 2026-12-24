import { Copy, Download, Eye, EyeOff, Plus, RotateCw, Trash2 } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { messageOf } from "@/api/client";
import { useBotAccess, useStatusChecks } from "@/api/portal";
import type { PortalAccount, PortalAccounts } from "@/api/types";
import { useForgetPortalAccount, useRotatePassword, useVaultSecrets } from "@/api/vault";
import { useNotify } from "@/app/notices";
import { useAsk } from "@/app/questions";
import { type AccountSwitch, accountSwitches, DONE, hasAccountSwitches } from "@/domain/portal";
import { NOT_CHANGED, NOT_SAVED } from "@/domain/stepup";
import {
  accountBadges,
  accountMeta,
  accountName,
  accountTitle,
  ACCOUNTS_TITLE,
  ACTION_LABELS,
  ADD_TITLE,
  countdownAt,
  EXPORT_BUTTON,
  EXPORT_QUESTION,
  EXPORTED,
  forgetQuestion,
  liveAccounts,
  MASKED,
  NO_ACCOUNTS,
  NO_PASSWORD,
  REMASK_MS,
  ROTATE_FIELDS,
  ROTATE_MISSING,
  ROTATE_MODES,
  SAID,
  TICK_MS,
} from "@/domain/vault";
import { useFocusLater } from "@/lib/focus-later";
import { Button } from "@/ui/Button";
import { Check } from "@/ui/Check";
import { Field, Select, TextInput } from "@/ui/Field";
import { Panel } from "@/ui/Panel";
import { Empty } from "@/ui/States";
import { Tag } from "@/ui/Tag";
import {
  ACCOUNTS_ID,
  ACCOUNTS_HEADING,
  isDenied,
  type Said,
  Saying,
  tagTone,
  useCopy,
  useDropOnSessionEnd,
} from "./shared";

/** A password the server generated on a rotate, handed to the page to show once. */
export type OnGenerated = (password: string) => void;

interface AccountsProps {
  data: PortalAccounts;
  onGenerated: OnGenerated;
  /** Opens "Add a portal account" and gives it the focus. */
  onAdd: () => void;
}

/** The accounts still there, each with its password, its actions and, for Workday, its two switches. Then Export. */
export function Accounts({ data, onGenerated, onAdd }: AccountsProps) {
  const live = liveAccounts(data.items);
  const focusLater = useFocusLater();
  return (
    <Panel title={ACCOUNTS_TITLE} count={live.length} id={ACCOUNTS_ID}>
      {live.length === 0 ? (
        <Empty
          title={NO_ACCOUNTS}
          action={
            <Button icon={Plus} onClick={onAdd}>
              {ADD_TITLE}
            </Button>
          }
        />
      ) : (
        <>
          <ul aria-labelledby={ACCOUNTS_HEADING}>
            {live.map((account) => (
              <AccountRow
                key={account.id}
                account={account}
                onGenerated={onGenerated}
                onForgotten={() => focusLater(ACCOUNTS_HEADING)}
              />
            ))}
          </ul>
          <ExportRow />
        </>
      )}
    </Panel>
  );
}

/** A password on the page: when it was revealed is told apart by `id`, how long ago by `elapsed`. */
interface Shown {
  id: number;
  password: string;
  elapsed: number;
}

interface RowProps {
  account: PortalAccount;
  onGenerated: OnGenerated;
  onForgotten: () => void;
}

function AccountRow({ account, onGenerated, onForgotten }: RowProps) {
  const name = accountName(account);
  const secrets = useVaultSecrets();
  const forgetting = useForgetPortalAccount();
  const ask = useAsk();
  const notify = useNotify();
  const [said, setSaid] = useState<Said>(null);
  const [isRotating, setIsRotating] = useState(false);
  const [isRevealing, setIsRevealing] = useState(false);
  const [shown, setShown] = useState<Shown | null>(null);
  const turn = useRef(0);
  const isMounted = useRef(true);
  const revealButton = useRef<HTMLButtonElement>(null);
  const rotateButton = useRef<HTMLButtonElement>(null);
  const secretBox = useRef<HTMLDivElement>(null);
  const copy = useCopy();

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      // A reveal on its way is not shown.
      turn.current += 1;
    };
  }, []);

  const drop = useCallback(() => {
    turn.current += 1;
    setShown(null);
  }, []);
  useDropOnSessionEnd(drop);

  // One timer removes the password at exactly REMASK_MS. The countdown's steps are each timed
  // from the reveal, not chained, so they cannot drift from it. Only the start and the end are
  // announced; the countdown is visible text, outside any live region.
  const revealId = shown?.id ?? null;
  useEffect(() => {
    if (revealId === null) return;
    const steps = Math.round(REMASK_MS / TICK_MS);
    const timers = Array.from({ length: steps - 1 }, (_, index) =>
      setTimeout(
        () => setShown((now) => (now?.id === revealId ? { ...now, elapsed: (index + 1) * TICK_MS } : now)),
        (index + 1) * TICK_MS,
      ),
    );
    timers.push(
      setTimeout(() => {
        // The focus was on what goes with the password: it moves to Reveal.
        if (secretBox.current?.contains(document.activeElement)) revealButton.current?.focus();
        setShown((now) => (now?.id === revealId ? null : now));
        notify({ text: SAID.hidden });
      }, REMASK_MS),
    );
    return () => timers.forEach(clearTimeout);
  }, [revealId, notify]);

  const reveal = async () => {
    if (isRevealing) return;
    const mine = ++turn.current;
    setSaid(null);
    setIsRevealing(true);
    try {
      const outcome = await secrets.reveal(account.id);
      // Cancelled, the session ended, or the row went or was asked again meanwhile.
      if (!outcome.isDone || mine !== turn.current || !isMounted.current) return;
      setShown({ id: mine, password: outcome.value, elapsed: 0 });
      notify({ text: SAID.shown });
    } catch (error) {
      if (mine === turn.current && isMounted.current && !isDenied(error)) {
        setSaid({ tone: "error", text: messageOf(error) });
      }
    } finally {
      if (isMounted.current) setIsRevealing(false);
    }
  };

  const hide = () => {
    revealButton.current?.focus();
    drop();
    notify({ text: SAID.hidden });
  };

  const forget = async () => {
    if (forgetting.isPending) return;
    setSaid(null);
    if (!(await ask(forgetQuestion(name)))) return;
    try {
      const outcome = await forgetting.mutateAsync(account.id);
      if (!outcome.isDone) return setSaid({ tone: "warn", text: NOT_CHANGED });
      notify({ text: SAID.forgotten });
      onForgotten();
    } catch (error) {
      if (!isDenied(error)) setSaid({ tone: "error", text: messageOf(error) });
    }
  };

  const rotated = (generated: string | null) => {
    setIsRotating(false);
    notify({ text: SAID.rotated });
    if (generated) onGenerated(generated);
    else rotateButton.current?.focus();
  };

  const countdown = shown ? countdownAt(shown.elapsed) : null;

  return (
    <li data-id={account.id} data-vendor={account.vendor} className="grid gap-2 border-t border-line px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="grid min-w-0 flex-1 basis-64 gap-0.5 text-sm [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="font-semibold">{accountTitle(account)}</h3>
            {accountBadges(account).map((badge) => (
              <Tag key={badge.text} tone={tagTone(badge.tone)}>
                {badge.text}
              </Tag>
            ))}
          </div>
          {accountMeta(account).map((line) => (
            <span key={line} className="text-soft">
              {line}
            </span>
          ))}
          <div ref={secretBox} className="flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1">
            {shown ? (
              <>
                <code className="rounded bg-inset px-1.5 font-mono text-ink [overflow-wrap:anywhere]">
                  {shown.password}
                </code>
                <Button
                  look="quiet"
                  icon={Copy}
                  aria-label={ACTION_LABELS.copy}
                  onClick={() => void copy(shown.password)}
                >
                  Copy
                </Button>
                <Button look="quiet" icon={EyeOff} aria-label={ACTION_LABELS.hide} onClick={hide}>
                  Hide
                </Button>
                {countdown && <span className="text-soft">{countdown}</span>}
              </>
            ) : (
              <span className="text-soft">{account.has_password ? MASKED : NO_PASSWORD}</span>
            )}
          </div>
        </div>
        <div className="-ml-3 flex flex-wrap gap-1 sm:ml-0">
          {account.has_password && (
            <Button
              ref={revealButton}
              look="quiet"
              icon={Eye}
              aria-label={ACTION_LABELS.reveal(name)}
              isBusy={isRevealing}
              onClick={() => void reveal()}
            >
              Reveal
            </Button>
          )}
          <Button
            ref={rotateButton}
            look="quiet"
            icon={RotateCw}
            aria-label={ACTION_LABELS.rotate(name)}
            aria-expanded={isRotating}
            onClick={() => {
              setSaid(null);
              setIsRotating((now) => !now);
            }}
          >
            Rotate
          </Button>
          <Button
            look="quiet"
            icon={Trash2}
            className="text-bad-text hover:bg-bad-tint"
            aria-label={ACTION_LABELS.forget(name)}
            isBusy={forgetting.isPending}
            onClick={() => void forget()}
          >
            Forget
          </Button>
        </div>
      </div>
      {hasAccountSwitches(account) && <AccountSwitches account={account} onSaid={setSaid} />}
      {isRotating && (
        <RotateForm
          account={account}
          onSaid={setSaid}
          onDone={rotated}
          onCancel={() => {
            setSaid(null);
            setIsRotating(false);
            rotateButton.current?.focus();
          }}
        />
      )}
      <Saying said={said} />
    </li>
  );
}

interface RotateProps {
  account: PortalAccount;
  onSaid: (said: Said) => void;
  onDone: (generated: string | null) => void;
  onCancel: () => void;
}

/**
 * To a password the server makes, or one typed. That one lives in its field alone (React holds
 * no `value`): it is read on submit, emptied before it is sent, and goes with the field.
 */
function RotateForm({ account, onSaid, onDone, onCancel }: RotateProps) {
  const rotating = useRotatePassword();
  const [mode, setMode] = useState<"generate" | "import">("generate");
  const modeBox = useRef<HTMLSelectElement>(null);
  const passwordBox = useRef<HTMLInputElement>(null);

  useEffect(() => modeBox.current?.focus(), []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (rotating.isPending) return;
    onSaid(null);
    const box = passwordBox.current;
    const typed = mode === "import" && box ? box.value : "";
    if (mode === "import" && !typed) {
      onSaid({ tone: "error", text: ROTATE_MISSING });
      passwordBox.current?.focus();
      return;
    }
    // Gone from the page before anything is sent.
    if (box) box.value = "";
    try {
      const saved = await rotating.rotate({ id: account.id, mode }, mode === "import" ? typed : null);
      if (!saved.isDone) return onSaid({ tone: "warn", text: NOT_SAVED });
      onDone(saved.generated);
    } catch (error) {
      if (!isDenied(error)) onSaid({ tone: "error", text: messageOf(error) });
    }
  };

  return (
    <form
      noValidate
      aria-label={ACTION_LABELS.rotate(accountName(account))}
      onSubmit={(event) => void submit(event)}
      className="flex flex-wrap items-end gap-3 rounded-md border border-line px-3 py-3"
    >
      <Field label={ROTATE_FIELDS.mode} className="min-w-48">
        {(control) => (
          <Select
            {...control}
            ref={modeBox}
            name="mode"
            value={mode}
            options={ROTATE_MODES}
            onPick={(value) => setMode(value === "import" ? "import" : "generate")}
          />
        )}
      </Field>
      {mode === "import" && (
        <Field label={ROTATE_FIELDS.password} className="min-w-48 flex-1">
          {(control) => (
            <TextInput
              {...control}
              ref={passwordBox}
              type="password"
              name="password"
              autoComplete="new-password"
              maxLength={256}
            />
          )}
        </Field>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" look="primary" icon={RotateCw} isBusy={rotating.isPending}>
          {ROTATE_FIELDS.save}
        </Button>
        <Button onClick={onCancel}>{ROTATE_FIELDS.cancel}</Button>
      </div>
    </form>
  );
}

/** Asks first, then the step-up when the server wants it, then the download, and then warns. */
function ExportRow() {
  const { exportAccounts } = useVaultSecrets();
  const ask = useAsk();
  const [isBusy, setIsBusy] = useState(false);
  const [said, setSaid] = useState<Said>(null);

  const run = async () => {
    if (isBusy) return;
    setSaid(null);
    if (!(await ask(EXPORT_QUESTION))) return;
    setIsBusy(true);
    try {
      const outcome = await exportAccounts();
      if (outcome.isDone) setSaid({ tone: "warn", text: EXPORTED });
    } catch (error) {
      if (!isDenied(error)) setSaid({ tone: "error", text: messageOf(error) });
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="grid gap-2 border-t border-line px-4 py-3 sm:px-5" data-export>
      <div>
        <Button icon={Download} isBusy={isBusy} onClick={() => void run()}>
          {EXPORT_BUTTON}
        </Button>
      </div>
      <Saying said={said} />
    </div>
  );
}

/** A Workday account's "Let Hunter sign in" and "Check application status daily". */
function AccountSwitches({ account, onSaid }: { account: PortalAccount; onSaid: (said: Said) => void }) {
  const bot = useBotAccess();
  const checks = useStatusChecks();
  const notify = useNotify();
  const [wanted, setWanted] = useState<Partial<Record<AccountSwitch["name"], boolean>>>({});

  const flip = async (change: AccountSwitch, isOn: boolean) => {
    const mutation = change.name === "bot_access" ? bot : checks;
    if (mutation.isPending) return;
    onSaid(null);
    setWanted((now) => ({ ...now, [change.name]: isOn }));
    try {
      const outcome = await mutation.mutateAsync({ id: account.id, enabled: isOn });
      if (!outcome.isDone) onSaid({ tone: "warn", text: NOT_CHANGED });
      else notify({ text: change.name === "bot_access" ? DONE.botAccess(isOn) : DONE.statusChecks(isOn) });
    } catch (error) {
      if (!isDenied(error)) onSaid({ tone: "error", text: messageOf(error) });
    } finally {
      // As the server has it now.
      setWanted(({ [change.name]: _, ...rest }) => rest);
    }
  };

  return (
    <div className="grid gap-1 rounded-md bg-inset px-3 py-1.5 sm:max-w-xl">
      {accountSwitches(account).map((change) => (
        <Check
          key={change.name}
          id={change.id}
          name={change.name}
          label={change.label}
          hint={change.hint}
          checked={wanted[change.name] ?? change.isOn}
          onChange={(event) => void flip(change, event.target.checked)}
        />
      ))}
    </div>
  );
}
