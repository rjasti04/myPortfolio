import { Mail, RotateCw, Send, Server, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useDisconnectMail, useForward, useStartSignIn } from "@/api/mail";
import type { MailStatus } from "@/api/types";
import { useNotify } from "@/app/notices";
import { useAsk } from "@/app/questions";
import {
  activeFacts,
  BAD_SIGN_IN_LINK,
  BUTTONS,
  canReconnect,
  CONNECT_BUTTONS,
  CONNECT_INTRO,
  DISCONNECT_FIRST,
  DISCONNECT_QUESTION,
  disconnectedText,
  DONE,
  errorText,
  FORWARD,
  GMAIL,
  IMAP,
  keptGrantNotice,
  lastCheckWarning,
  MICROSOFT,
  mailView,
  type MailView,
  pendingText,
  type ProviderChoice,
  providerChoices,
  RECOMMENDED,
  RECONNECT_HINT,
  signInTarget,
  STATE_TITLES,
  stateBadge,
} from "@/domain/mail";
import type { Tone } from "@/domain/labels";
import { useFocusLater } from "@/lib/focus-later";
import { Button } from "@/ui/Button";
import { Panel } from "@/ui/Panel";
import { Message } from "@/ui/States";
import { Tag } from "@/ui/Tag";
import { Forwarding } from "./Forwarding";
import { ImapForm } from "./ImapForm";
import { leaveFor } from "./leave";
import { failed, type Said, SaidLine } from "./said";
import { When } from "./When";

const STATE = "mail-state";
const STATE_TITLE = `${STATE}-title`;

/** The labels' tones, as the tags draw them. The tag says the state in words as well. */
const tagTone = (tone: Tone) =>
  tone === "ok" ? "good" : tone === "warn" ? "you" : tone === "danger" ? "bad" : "plain";

interface ViewProps {
  status: MailStatus;
  /** Says it, and gives the focus to the state's heading, which the answer may have changed. */
  done: (text: string) => void;
  /** A line under the notice, until the page next changes. */
  onNote: (said: Said | null) => void;
}

/** The mailbox in one of its four states, each with its own heading. */
export function Mailbox({ status, onNote }: { status: MailStatus; onNote: (said: Said | null) => void }) {
  const view = mailView(status);
  const badge = stateBadge(view, status);
  const notify = useNotify();
  const focusLater = useFocusLater();
  const done = (text: string) => {
    notify({ text });
    focusLater(STATE_TITLE);
  };
  const props = { status, done, onNote };
  const views: Record<MailView, () => ReactNode> = {
    none: () => <NotConnected {...props} />,
    pending: () => <Pending {...props} />,
    active: () => <Connected {...props} />,
    error: () => <Lost {...props} />,
  };
  return (
    <Panel id={STATE} title={STATE_TITLES[view]} actions={<Tag tone={tagTone(badge.tone)}>{badge.text}</Tag>}>
      <div key={view} data-state={view} className="px-4 pb-5 sm:px-5">
        {views[view]()}
      </div>
    </Panel>
  );
}

/** Starts a Gmail or Outlook sign-in, and sends the browser there. */
function useSignIn(onSaid: (said: Said | null) => void) {
  const start = useStartSignIn();
  const [isLeaving, setIsLeaving] = useState(false);
  const signIn = async (provider: typeof GMAIL | typeof MICROSOFT) => {
    if (start.isPending || isLeaving) return;
    onSaid(null);
    try {
      const target = signInTarget(provider, (await start.mutateAsync(provider)).auth_url);
      if (!target) return onSaid({ tone: "error", text: BAD_SIGN_IN_LINK });
      // Busy until the browser has gone.
      setIsLeaving(true);
      leaveFor(target);
    } catch (error) {
      onSaid(failed(error));
    }
  };
  return { signIn, isBusy: start.isPending || isLeaving };
}

/** Asks for a forwarding address; the mailbox is asked for again, so that it shows. */
function useForwarding(onSaid: (said: Said | null) => void, done: (text: string) => void) {
  const forward = useForward();
  const ask = async () => {
    if (forward.isPending) return;
    onSaid(null);
    try {
      await forward.mutateAsync();
      done(DONE.forwarding);
    } catch (error) {
      onSaid(failed(error));
    }
  };
  return { ask, isBusy: forward.isPending };
}

// --- not connected -----------------------------------------------------------------------------

const ICONS = { [GMAIL]: Mail, [MICROSOFT]: Mail, [IMAP]: Server, [FORWARD]: Send };

function NotConnected({ status, done }: ViewProps) {
  return (
    <>
      <p className="max-w-prose text-sm text-soft">{CONNECT_INTRO}</p>
      <ul className="mt-4 grid gap-3">
        {providerChoices(status).map((choice) => (
          <Choice key={choice.provider} choice={choice} hosts={status.imap_allowed_hosts ?? []} done={done} />
        ))}
      </ul>
    </>
  );
}

function Choice({ choice, hosts, done }: { choice: ProviderChoice; hosts: string[]; done: (text: string) => void }) {
  const [said, setSaid] = useState<Said | null>(null);
  const signIn = useSignIn(setSaid);
  const forwarding = useForwarding(setSaid, done);
  const { provider, isOn, isRecommended } = choice;
  const Icon = ICONS[provider];
  const look = isRecommended ? "primary" : "outline";
  return (
    <li data-provider={provider} className="rounded-md border border-line p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Icon aria-hidden size={18} className="text-soft" />
        <h3 className="font-semibold">{choice.title}</h3>
        {isRecommended && <Tag tone="good">{RECOMMENDED}</Tag>}
      </div>
      <p className="mt-1 max-w-prose text-sm text-soft">{choice.hint}</p>
      {!isOn && choice.why && <p className="mt-1 max-w-prose text-sm font-semibold text-soft">{choice.why}</p>}
      {provider === IMAP ? (
        <ImapForm hosts={hosts} isOff={!isOn} onConnected={() => done(DONE.connected)} />
      ) : (
        <Button
          look={look}
          icon={Icon}
          className="mt-3"
          disabled={!isOn}
          isBusy={provider === FORWARD ? forwarding.isBusy : signIn.isBusy}
          onClick={() => void (provider === FORWARD ? forwarding.ask() : signIn.signIn(provider))}
        >
          {CONNECT_BUTTONS[provider]}
        </Button>
      )}
      <SaidLine said={said} className="mt-3" />
    </li>
  );
}

// --- setup not finished, and needs reconnecting --------------------------------------------------

/**
 * Continue and Reconnect: the provider's own way in again, never a disconnect. IMAP opens its
 * form on the mailbox's username, the server first (the status does not say which it was).
 */
function useRestart(status: MailStatus, onSaid: (said: Said | null) => void, done: (text: string) => void) {
  const signIn = useSignIn(onSaid);
  const forwarding = useForwarding(onSaid, done);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const restart = () => {
    if (status.provider === GMAIL || status.provider === MICROSOFT) return void signIn.signIn(status.provider);
    if (status.provider === FORWARD) return void forwarding.ask();
    if (status.provider === IMAP) setIsFormOpen(true);
  };
  const form = isFormOpen && (
    <ImapForm
      hosts={status.imap_allowed_hosts ?? []}
      username={status.address ?? ""}
      isResuming
      onConnected={() => done(DONE.connected)}
    />
  );
  return { restart, isBusy: signIn.isBusy || forwarding.isBusy, form };
}

/** Disconnects, once asked. A provider that keeps its grant says what is left to do there. */
function useDisconnect(
  status: MailStatus,
  { done, onNote }: Pick<ViewProps, "done" | "onNote">,
  onSaid: (said: Said | null) => void,
) {
  const disconnecting = useDisconnectMail();
  const ask = useAsk();
  const disconnect = async () => {
    if (disconnecting.isPending || !(await ask(DISCONNECT_QUESTION))) return;
    onSaid(null);
    const notice = keptGrantNotice(status);
    try {
      await disconnecting.mutateAsync({});
      onNote(notice ? { tone: "warn", text: notice } : null);
      done(disconnectedText(notice));
    } catch (error) {
      onSaid(failed(error));
    }
  };
  return { disconnect, disconnecting };
}

function Pending({ status, done }: ViewProps) {
  const [said, setSaid] = useState<Said | null>(null);
  const { restart, isBusy, form } = useRestart(status, setSaid, done);
  const cancelling = useDisconnectMail();

  // Not asked first: nothing was connected. It acts only on a setup that is still not finished.
  const cancel = async () => {
    if (cancelling.isPending) return;
    setSaid(null);
    try {
      const isCancelled = await cancelling.mutateAsync({ onlyIfState: "pending" });
      done(isCancelled ? DONE.cancelled : DONE.finishedMeanwhile);
    } catch (error) {
      setSaid(failed(error));
    }
  };

  return (
    <>
      <p className="max-w-prose">{pendingText(status.provider)}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button look="primary" icon={RotateCw} isBusy={isBusy} onClick={restart}>
          {BUTTONS.continue}
        </Button>
        <Button icon={X} isBusy={cancelling.isPending} onClick={() => void cancel()}>
          {BUTTONS.cancel}
        </Button>
      </div>
      <SaidLine said={said} className="mt-3" />
      {form}
    </>
  );
}

function Connected({ status, done, onNote }: ViewProps) {
  const [said, setSaid] = useState<Said | null>(null);
  const { disconnect, disconnecting } = useDisconnect(status, { done, onNote }, setSaid);
  const warning = lastCheckWarning(status);
  return (
    <>
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {activeFacts(status).map((fact) => (
          <div key={fact.term} className="min-w-0 [overflow-wrap:anywhere]">
            <dt className="text-sm text-soft">{fact.term}</dt>
            <dd className="font-semibold">{"text" in fact ? fact.text : <When iso={fact.date} />}</dd>
          </div>
        ))}
      </dl>
      {status.inbound_address && <Forwarding address={status.inbound_address} />}
      {warning && (
        <div className="mt-4">
          <Message tone="warn">{warning}</Message>
        </div>
      )}
      <div className="mt-4">
        <Button look="danger" icon={X} isBusy={disconnecting.isPending} onClick={() => void disconnect()}>
          {BUTTONS.disconnect}
        </Button>
      </div>
      <SaidLine said={said} className="mt-3" />
    </>
  );
}

function Lost({ status, done, onNote }: ViewProps) {
  const [said, setSaid] = useState<Said | null>(null);
  const { restart, isBusy, form } = useRestart(status, setSaid, done);
  const { disconnect, disconnecting } = useDisconnect(status, { done, onNote }, setSaid);
  const isRestartable = canReconnect(status);
  return (
    <>
      <p className="max-w-prose">{errorText(status)}</p>
      <p className="mt-1 max-w-prose text-sm text-soft">{isRestartable ? RECONNECT_HINT : DISCONNECT_FIRST}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {isRestartable && (
          <Button look="primary" icon={RotateCw} isBusy={isBusy} onClick={restart}>
            {BUTTONS.reconnect}
          </Button>
        )}
        <Button look="danger" icon={X} isBusy={disconnecting.isPending} onClick={() => void disconnect()}>
          {BUTTONS.disconnect}
        </Button>
      </div>
      <SaidLine said={said} className="mt-3" />
      {form}
    </>
  );
}
