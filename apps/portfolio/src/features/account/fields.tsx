import { checkUsernameAvailable } from "@shared/auth/account.ts";
import { type ComponentProps, type ReactNode, useEffect, useState } from "react";
import { Icon } from "@/components/Icon";
import { useIsHydrated } from "@/lib/hydrated";
import type { Values } from "./form";
import { useAccountView } from "./view";

interface FieldProps extends ComponentProps<"input"> {
  id: string;
  name: string;
  label: string;
  icon?: string;
  /** What stands in place of the icon. */
  control?: ReactNode;
  /** What stands below the field. */
  children?: ReactNode;
}

export function Field({ id, label, icon, control, children, ...input }: FieldProps) {
  return (
    <div className="form-group floating-label-group">
      <div className="input-wrapper">
        {/* The label floats up when the placeholder, a space, no longer shows. */}
        <input type="text" id={id} placeholder=" " required {...input} />
        <label className="form-label" htmlFor={id}>
          {label}
        </label>
        {icon && <Icon name={icon} className="input-icon" />}
        {control}
      </div>
      {children}
    </div>
  );
}

export function PasswordField({ id, ...field }: FieldProps) {
  const { visit } = useAccountView();
  const [shownIn, setShownIn] = useState<number>();
  // Leaving the panel hides the password again.
  const isShown = shownIn === visit;
  return (
    <Field
      id={id}
      type={isShown ? "text" : "password"}
      control={
        <button
          type="button"
          className="password-toggle-btn"
          aria-label={isShown ? "Hide password" : "Show password"}
          data-toggle-target={id}
          onClick={() => setShownIn(isShown ? undefined : visit)}
        >
          <Icon name={isShown ? "eye-slash" : "eye"} />
        </button>
      }
      {...field}
    />
  );
}

export const CurrentPasswordField = ({ id }: { id: string }) => (
  <PasswordField id={id} name="current_password" label="Current password" autoComplete="current-password" />
);

const RULES: [id: string, text: string, isMet: (password: string) => boolean][] = [
  ["length", "At least 8 characters", (password) => password.length >= 8],
  ["upper", "At least 1 uppercase letter", (password) => /[A-Z]/.test(password)],
  ["number", "At least 1 number", (password) => /[0-9]/.test(password)],
  ["special", "At least 1 special character", (password) => /[^A-Za-z0-9]/.test(password)],
];

const STRENGTH_NAMES = { "": "Weak", weak: "Weak", medium: "Medium", strong: "Strong" };

/** The three forms that set a password. Creating an account asks for one; the others replace one. */
const NEW_PASSWORD = {
  register: {
    ids: "",
    id: "register-password",
    name: "password",
    confirmName: "confirm-password",
    label: "Password",
    confirmLabel: "Confirm password",
    weak: "Your password needs at least 8 characters, an uppercase letter, a number and a symbol.",
    different: "The two passwords do not match.",
  },
  reset: {
    ids: "reset-",
    id: "reset-new-password",
    name: "new_password",
    confirmName: "confirm_password",
    label: "New password",
    confirmLabel: "Confirm new password",
    weak: "Your new password needs at least 8 characters, an uppercase letter, a number and a symbol.",
    different: "The two passwords do not match.",
  },
  change: {
    ids: "change-",
    id: "change-new-password",
    name: "new_password",
    confirmName: "confirm_password",
    label: "New password",
    confirmLabel: "Confirm new password",
    weak: "Your new password needs at least 8 characters, an uppercase letter, a number and a symbol.",
    different: "The two new passwords do not match.",
  },
};

type NewPasswordForm = keyof typeof NEW_PASSWORD;

/** What is wrong with a new password and its repetition, or null. */
export function newPasswordProblem(form: NewPasswordForm, values: Values): string | null {
  const { name, confirmName, weak, different } = NEW_PASSWORD[form];
  const password = values[name] ?? "";
  if (!RULES.every(([, , isMet]) => isMet(password))) return weak;
  return password === values[confirmName] ? null : different;
}

export function NewPasswordFields({ form, values }: { form: NewPasswordForm; values: Values }) {
  const isHydrated = useIsHydrated();
  const { ids, id, name, confirmName, label, confirmLabel } = NEW_PASSWORD[form];
  const password = values[name] ?? "";
  const confirmation = values[confirmName] ?? "";
  const met = RULES.filter(([, , isMet]) => isMet(password)).length;
  const strength = !password ? "" : met === 4 ? "strong" : met === 3 ? "medium" : "weak";
  const isMatch = password === confirmation;
  // Creating an account does not judge a password that is still being typed.
  const isLenient = form === "register";

  const strengthText = password || !isLenient || !isHydrated ? `Strength: ${STRENGTH_NAMES[strength]}` : null;

  function ruleLook(isRuleMet: boolean) {
    if (isRuleMet) return { state: " valid", icon: <Icon name="check-circle" /> };
    if (password && !isLenient) return { state: " invalid", icon: <Icon name="times-circle" /> };
    return { state: "", icon: <Icon name="circle" set="far" /> };
  }

  return (
    <>
      <PasswordField id={id} name={name} label={label} autoComplete="new-password">
        <div className="password-strength-meter-container">
          <div className={`password-strength-meter ${strength}`.trim()} id={`${ids}pw-strength-bar`} />
        </div>
        <div className={`password-strength-text ${strength}`.trim()} id={`${ids}pw-strength-text`}>
          {strengthText}
        </div>
        <ul className="password-checklist" id={`${ids}pw-checklist`}>
          {RULES.map(([rule, text, isMet]) => {
            const { state, icon } = ruleLook(isMet(password));
            return (
              <li key={rule} className={`checklist-item${state}`} id={`${ids}req-${rule}`}>
                {icon} {text}
              </li>
            );
          })}
        </ul>
      </PasswordField>
      <PasswordField
        id={`${form}-confirm-password`}
        name={confirmName}
        label={confirmLabel}
        autoComplete="new-password"
      >
        <div
          className={
            confirmation
              ? `confirm-password-match-text ${isMatch ? "valid" : "invalid"}`
              : "confirm-password-match-text"
          }
          id={`${ids}confirm-match-text`}
        >
          {confirmation && (isMatch ? "Passwords match" : "Passwords do not match")}
        </div>
      </PasswordField>
    </>
  );
}

const USERNAME = /^[a-z0-9][a-z0-9._-]{2,29}$/;
const CHECK_AFTER_MS = 400;

interface UsernameFieldProps extends FieldProps {
  feedbackId: string;
  /** What is in the field now. */
  typed: string | undefined;
}

/** Says whether a username is free, once the visitor stops typing. */
export function UsernameField({ feedbackId, typed = "", ...field }: UsernameFieldProps) {
  const username = typed.trim().toLowerCase();
  const [answer, setAnswer] = useState<{ username: string; isFree: boolean; text: string }>();

  useEffect(() => {
    if (!USERNAME.test(username)) return;
    let isLate = false;
    const timer = window.setTimeout(async () => {
      const { available, reason } = await checkUsernameAvailable(username);
      if (isLate) return;
      const text = available ? "Username is available!" : reason || "Username is taken.";
      setAnswer({ username, isFree: available, text });
    }, CHECK_AFTER_MS);
    return () => {
      isLate = true;
      window.clearTimeout(timer);
    };
  }, [username]);

  let state = "taken";
  let text: string;
  if (!username) {
    state = "";
    text = "";
  } else if (username.length < 3 || username.length > 30) {
    text = "3–30 characters required.";
  } else if (!USERNAME.test(username)) {
    text = "Must start with a letter/number and use letters, numbers, ., _, or -";
  } else if (answer?.username === username) {
    state = answer.isFree ? "available" : "taken";
    text = answer.text;
  } else {
    state = "checking";
    text = "Checking availability...";
  }

  return (
    <Field icon="user" autoComplete="username" minLength={3} maxLength={30} {...field}>
      <div
        className={state ? `field-feedback field-feedback--${state}` : "field-feedback"}
        id={feedbackId}
        aria-live="polite"
      >
        {text}
      </div>
    </Field>
  );
}
