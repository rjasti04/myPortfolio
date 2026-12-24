import { Lock } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useConnectImap } from "@/api/mail";
import { CONNECT_BUTTONS, IMAP, IMAP_FORM, IMAP_RULES, imapHost, imapMissing } from "@/domain/mail";
import { Button } from "@/ui/Button";
import { Field, Select, TextInput } from "@/ui/Field";
import { failed, type Said, SaidLine } from "./said";

interface ImapFormProps {
  hosts: string[];
  /** The mailbox's address, when it reconnects. */
  username?: string;
  /** The server does not offer IMAP: the form shows, and does nothing. */
  isOff?: boolean;
  /** Reconnecting: the app password is what is left to type. */
  isResuming?: boolean;
  onConnected: () => void;
}

/**
 * An IMAP mailbox with an app password. The password lives only in its field, which React does
 * not hold: it is read from the field when the form is sent, and the field is emptied before
 * the request leaves, whatever the answer.
 */
export function ImapForm({
  hosts,
  username: given = "",
  isOff = false,
  isResuming = false,
  onConnected,
}: ImapFormProps) {
  const imap = useConnectImap();
  const [host, setHost] = useState(() => imapHost(hosts));
  const [username, setUsername] = useState(given);
  const [said, setSaid] = useState<Said | null>(null);
  const userBox = useRef<HTMLInputElement>(null);
  const passwordBox = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isResuming) passwordBox.current?.focus();
    // Once, when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (imap.isPending) return;
    const box = passwordBox.current;
    const missing = imapMissing(host, username, box?.value ?? "");
    if (missing) {
      setSaid({ tone: "error", text: IMAP_FORM.missing });
      (missing === "username" ? userBox : passwordBox).current?.focus();
      return;
    }
    const secret = box?.value ?? "";
    // Gone from the page before anything is sent.
    if (box) box.value = "";
    setSaid(null);
    try {
      await imap.connect({ host, username: username.trim() }, secret);
      onConnected();
    } catch (error) {
      setSaid(failed(error));
    }
  };

  return (
    <form noValidate aria-label="IMAP mailbox" onSubmit={(event) => void submit(event)} className="mt-3">
      <fieldset disabled={isOff} className="grid gap-4 sm:grid-cols-2">
        <Field label={IMAP_FORM.host} className="sm:col-span-2">
          {(control) => (
            <Select
              {...control}
              name="host"
              value={host}
              options={hosts.map((name): [string, string] => [name, name])}
              onPick={setHost}
            />
          )}
        </Field>
        <Field label={IMAP_FORM.username} hint={IMAP_FORM.usernameHint}>
          {(control) => (
            <TextInput
              {...control}
              ref={userBox}
              type="text"
              name="username"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="off"
              maxLength={IMAP_RULES.username.maxLength}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
            />
          )}
        </Field>
        <Field label={IMAP_FORM.password} hint={IMAP_FORM.passwordHint}>
          {(control) => (
            <TextInput
              {...control}
              ref={passwordBox}
              type={IMAP_RULES.app_password.type}
              name="app_password"
              autoComplete="new-password"
              spellCheck={false}
              autoCapitalize="off"
              maxLength={IMAP_RULES.app_password.maxLength}
            />
          )}
        </Field>
        <div className="sm:col-span-2">
          <Button type="submit" look="primary" icon={Lock} isBusy={imap.isPending}>
            {CONNECT_BUTTONS[IMAP]}
          </Button>
        </div>
      </fieldset>
      <SaidLine said={said} className="mt-3" />
    </form>
  );
}
