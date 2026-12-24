import { Lock } from "lucide-react";
import { type FormEvent, type Ref, useRef, useState } from "react";
import { messageOf } from "@/api/client";
import { useAddPortalAccount } from "@/api/vault";
import { NOT_SAVED } from "@/domain/stepup";
import {
  type AccountDraft,
  accountDraft,
  type AccountField,
  ADD_FIELDS,
  ADD_MODES,
  ADD_RULES,
  ADD_TITLE,
  codeNote,
  passwordLabel,
  PORTAL_VENDORS,
  readAccount,
  sendsPassword,
} from "@/domain/vault";
import { Button } from "@/ui/Button";
import { Field, Select, TextInput } from "@/ui/Field";
import { isDenied, type Said, Saying } from "./shared";

interface AddProps {
  ref?: Ref<HTMLDetailsElement>;
  /** Saved: the generated password, to show once, or null. */
  onSaved: (generated: string | null) => void;
}

/**
 * "Add a portal account", folded, after the list. A typed password lives in its field only,
 * which React does not hold (no `value`): it is read on submit and emptied before the request
 * leaves, and it goes with the field when "How" turns to generate. The rest is plain state.
 */
export function AddAccount({ ref, onSaved }: AddProps) {
  const adding = useAddPortalAccount();
  const [draft, setDraft] = useState<AccountDraft>(accountDraft);
  const [problem, setProblem] = useState<{ field: AccountField; text: string } | null>(null);
  const [said, setSaid] = useState<Said>(null);
  const boxes = {
    login_url: useRef<HTMLInputElement>(null),
    login_email: useRef<HTMLInputElement>(null),
    password: useRef<HTMLInputElement>(null),
  };
  const isImport = draft.mode === "import";

  const edit = (patch: Partial<AccountDraft>) => {
    setDraft((now) => ({ ...now, ...patch }));
    if (problem && (Object.hasOwn(patch, problem.field) || patch.mode || patch.vendor)) setProblem(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (adding.isPending) return;
    setSaid(null);
    const box = boxes.password.current;
    const typed = isImport && box ? box.value : "";
    const read = readAccount(draft, typed !== "");
    if (read.problem) {
      setProblem(read.problem);
      boxes[read.problem.field].current?.focus();
      return;
    }
    setProblem(null);
    // Gone from the page before anything is sent.
    if (box) box.value = "";
    try {
      const saved = await adding.add(read.account, sendsPassword(draft.mode, typed) ? typed : null);
      if (!saved.isDone) return setSaid({ tone: "warn", text: NOT_SAVED });
      setDraft(accountDraft());
      onSaved(saved.generated);
    } catch (error) {
      if (!isDenied(error)) setSaid({ tone: "error", text: messageOf(error) });
    }
  };

  const problemOf = (field: AccountField) => (problem?.field === field ? problem.text : null);

  return (
    <details ref={ref} className="rounded-lg bg-panel">
      <summary className="flex min-h-13 cursor-pointer items-center px-4 font-bold sm:px-5">{ADD_TITLE}</summary>
      <form
        id="hunter-vault-add"
        aria-label={ADD_TITLE}
        noValidate
        onSubmit={(event) => void submit(event)}
        className="grid gap-4 px-4 pb-5 sm:px-5"
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={ADD_FIELDS.mode}>
            {(control) => (
              <Select
                {...control}
                name="mode"
                value={draft.mode}
                options={ADD_MODES}
                onPick={(value) => edit({ mode: value === "generate" ? "generate" : "import" })}
              />
            )}
          </Field>
          <Field label={ADD_FIELDS.vendor}>
            {(control) => (
              <Select
                {...control}
                name="vendor"
                value={draft.vendor}
                options={PORTAL_VENDORS}
                onPick={(value) => edit({ vendor: value })}
              />
            )}
          </Field>
          <Field label={ADD_FIELDS.login_url} hint={ADD_FIELDS.loginUrlHint} problem={problemOf("login_url")}>
            {(control) => (
              <TextInput
                {...control}
                ref={boxes.login_url}
                type={ADD_RULES.login_url.type}
                name="login_url"
                required
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="off"
                placeholder={ADD_FIELDS.loginUrlPlaceholder}
                value={draft.login_url}
                onChange={(event) => edit({ login_url: event.target.value })}
              />
            )}
          </Field>
          <Field label={ADD_FIELDS.login_email} problem={problemOf("login_email")}>
            {(control) => (
              <TextInput
                {...control}
                ref={boxes.login_email}
                type={ADD_RULES.login_email.type}
                name="login_email"
                required
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="off"
                value={draft.login_email}
                onChange={(event) => edit({ login_email: event.target.value })}
              />
            )}
          </Field>
          <Field label={ADD_FIELDS.username}>
            {(control) => (
              <TextInput
                {...control}
                type="text"
                name="username"
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="off"
                maxLength={ADD_RULES.username.maxLength}
                value={draft.username}
                onChange={(event) => edit({ username: event.target.value })}
              />
            )}
          </Field>
          <Field label={ADD_FIELDS.company_name}>
            {(control) => (
              <TextInput
                {...control}
                type="text"
                name="company_name"
                autoComplete="off"
                maxLength={ADD_RULES.company_name.maxLength}
                value={draft.company_name}
                onChange={(event) => edit({ company_name: event.target.value })}
              />
            )}
          </Field>
          {isImport && (
            <Field
              label={passwordLabel(draft.vendor)}
              hint={codeNote(draft.vendor) ?? undefined}
              problem={problemOf("password")}
            >
              {(control) => (
                <TextInput
                  {...control}
                  ref={boxes.password}
                  type={ADD_RULES.password.type}
                  name="password"
                  autoComplete="new-password"
                  maxLength={ADD_RULES.password.maxLength}
                  onInput={() => {
                    if (problem?.field === "password") setProblem(null);
                  }}
                />
              )}
            </Field>
          )}
        </div>
        <Saying said={said} />
        <div>
          <Button type="submit" look="primary" icon={Lock} isBusy={adding.isPending}>
            {ADD_FIELDS.save}
          </Button>
        </div>
      </form>
    </details>
  );
}
