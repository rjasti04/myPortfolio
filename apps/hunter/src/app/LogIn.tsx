import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { confirmSignIn, FORGOT_PASSWORD_HREF, signIn, type SignInAnswer } from "@shared/auth/sign-in.ts";
import { Button } from "@/ui/Button";
import { Field, TextInput } from "@/ui/Field";

const box = "min-h-11! text-base!";
const press = "min-h-12 flex-1 text-base!";

/**
 * The log-in, and the code when the account has two-step login on. The password stays in its
 * box and the boxes go with the form: the gate asks who this is as soon as a session is stored.
 */
export function LogIn() {
  const [name, setName] = useState("");
  /** What the password earned. There is one try with it. */
  const [token, setToken] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const isOpen = useRef(true);
  const passwordBox = useRef<HTMLInputElement>(null);
  const codeBox = useRef<HTMLInputElement>(null);

  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  const send = async (step: () => Promise<SignInAnswer>, refill: () => void) => {
    if (isBusy) return;
    setIsBusy(true);
    setProblem(null);
    const answer = await step();
    if (!isOpen.current) return;
    setIsBusy(false);
    if (answer.is === "code") return setToken(answer.token);
    if (answer.is === "in") return;
    setProblem(answer.message);
    if (answer.isOver) setToken(null);
    else refill();
  };

  const sendPassword = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = new FormData(event.currentTarget);
    const given = String(typed.get("username")).trim();
    setName(given);
    void send(
      () => signIn(given, String(typed.get("password"))),
      () => {
        if (!passwordBox.current) return;
        passwordBox.current.value = "";
        passwordBox.current.focus();
      },
    );
  };

  const sendCode = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code"));
    void send(
      () => confirmSignIn(token ?? "", code),
      () => codeBox.current?.select(),
    );
  };

  if (token) {
    return (
      <Step
        // Each step is a form of its own: no box or button of one turns into the other's.
        key="code"
        title="One more step"
        text={
          <>
            Enter the 6-digit code from your authenticator app, or a{" "}
            <span className="whitespace-nowrap">10-character</span> recovery code.
          </>
        }
        problem={problem}
        onSubmit={sendCode}
        buttons={
          <>
            <Button
              className="min-h-12 px-5! text-base!"
              onClick={() => {
                setToken(null);
                setProblem(null);
              }}
            >
              Back
            </Button>
            <Button type="submit" look="primary" isBusy={isBusy} className={press}>
              Check the code
            </Button>
          </>
        }
      >
        <Field label="Authenticator or recovery code">
          {(control) => (
            <TextInput
              {...control}
              ref={codeBox}
              name="code"
              autoFocus
              autoComplete="one-time-code"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={16}
              className={`${box} tracking-widest tabular-nums`}
            />
          )}
        </Field>
      </Step>
    );
  }

  return (
    <Step
      key="password"
      title="Log in to Hunter"
      text="Use your rjasti.com account. An administrator decides who can open Hunter."
      problem={problem}
      onSubmit={sendPassword}
      buttons={
        <Button type="submit" look="primary" isBusy={isBusy} className={press}>
          Log in
        </Button>
      }
      after={
        <a
          href={FORGOT_PASSWORD_HREF}
          className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-text underline underline-offset-4 hover:no-underline"
        >
          Forgot your password?
        </a>
      }
    >
      <Field label="Email or username">
        {(control) => (
          <TextInput
            {...control}
            name="username"
            defaultValue={name}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            className={box}
          />
        )}
      </Field>
      <Field label="Password">
        {(control) => (
          <TextInput
            {...control}
            ref={passwordBox}
            type="password"
            name="password"
            // Only on the way back from the code: the name is there already.
            autoFocus={name !== ""}
            autoComplete="current-password"
            className={box}
          />
        )}
      </Field>
    </Step>
  );
}

interface StepProps {
  title: string;
  text: ReactNode;
  problem: string | null;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  buttons: ReactNode;
  after?: ReactNode;
  children: ReactNode;
}

function Step({ title, text, problem, onSubmit, buttons, after, children }: StepProps) {
  return (
    <form noValidate onSubmit={onSubmit} className="grid gap-4">
      <div>
        <h1 className="text-2xl font-bold">{title}</h1>
        <p className="mt-1.5 text-pretty text-soft">{text}</p>
      </div>
      {children}
      {problem && (
        <p role="alert" className="rounded-md bg-bad-tint px-3 py-2 text-sm font-semibold text-bad-text">
          {problem}
        </p>
      )}
      <div className={after ? "flex gap-2" : "mb-3 flex gap-2"}>{buttons}</div>
      {after && <div className="-my-2">{after}</div>}
    </form>
  );
}
