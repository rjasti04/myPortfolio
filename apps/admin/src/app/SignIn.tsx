import { clsx } from "clsx";
import {
  type FormEvent,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { confirmSignIn, FORGOT_PASSWORD_HREF, signIn, type SignInAnswer } from "@shared/auth/sign-in.ts";
import { FIELD } from "@/ui/box";
import { Button } from "@/ui/Button";

const press = "min-h-11.5! flex-1 text-lg!";

/**
 * The sign-in, and the code when the account has two-step login on. The password stays in its
 * box and the boxes go with the form: the gate asks who this is as soon as a session is stored.
 */
export function SignIn() {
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
        title="Enter your code"
        text={
          <>
            6 digits from your authenticator app, or a <span className="whitespace-nowrap">10-character</span> recovery
            code.
          </>
        }
        problem={problem}
        onSubmit={sendCode}
        buttons={
          <>
            <Button
              className="min-h-11.5! px-4.5! text-lg!"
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
        <Box
          ref={codeBox}
          label="Authenticator or recovery code"
          name="code"
          autoFocus
          autoComplete="one-time-code"
          maxLength={16}
          className="tracking-widest"
        />
      </Step>
    );
  }

  return (
    <Step
      key="password"
      title="Sign in to Admin"
      text="Use your rjasti.com account. Admin opens for the site owner and superusers."
      problem={problem}
      onSubmit={sendPassword}
      buttons={
        <Button type="submit" look="primary" isBusy={isBusy} className={press}>
          Sign in
        </Button>
      }
      after={
        <a
          href={FORGOT_PASSWORD_HREF}
          className="-my-2 inline-flex min-h-11 items-center justify-self-start font-medium text-accent-fg underline underline-offset-4 hover:no-underline"
        >
          Forgot your password?
        </a>
      }
    >
      <Box label="Email or username" name="username" defaultValue={name} autoComplete="username" />
      <Box
        ref={passwordBox}
        label="Password"
        type="password"
        name="password"
        // Only on the way back from the code: the name is there already.
        autoFocus={name !== ""}
        autoComplete="current-password"
      />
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
    <form noValidate onSubmit={onSubmit} className="grid gap-4.5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-1.5 text-lg text-pretty text-fg-soft">{text}</p>
      </div>
      {children}
      {problem && (
        <p role="alert" className="rounded-md bg-bad-tint px-3 py-2.5 font-semibold text-bad-fg">
          {problem}
        </p>
      )}
      <div className="flex gap-2.5">{buttons}</div>
      {after}
    </form>
  );
}

function Box({
  label,
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label: string; ref?: Ref<HTMLInputElement> }) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <input
        id={id}
        autoCapitalize="none"
        spellCheck={false}
        className={clsx(FIELD, "min-h-11! text-[1rem]!", className)}
        {...rest}
      />
    </div>
  );
}
