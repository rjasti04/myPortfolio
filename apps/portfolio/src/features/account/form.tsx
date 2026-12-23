import { apiReady } from "@shared/api-client/base.ts";
import { errorMessageFor } from "@shared/api-client/errors.ts";
import { type FormEvent, type ReactNode, useState } from "react";
import { Icon } from "@/components/Icon";
import { accountView, type PanelName, updatePanel, usePanelState } from "./view";

export type Values = Partial<Record<string, string>>;

/** Why a form cannot be sent yet, and the field that gets the focus then. */
export interface Problem {
  reason: string;
  field: string;
}

interface Sent {
  form: HTMLFormElement;
  /** The visit of the panel it was sent from. */
  visit: number;
}

type ErrorKey = "error" | "codesError";

interface FormOptions {
  /** Only what the browser does not check itself. */
  check?: (values: Values) => Problem | null;
  send: (values: Values, sent: Sent) => Promise<void>;
  /** What a failure says when the server gives no reason. */
  failure: string;
  errorKey?: ErrorKey;
}

const valuesOf = (form: HTMLFormElement) => Object.fromEntries(new FormData(form)) as Values;

/**
 * A form of the account dialog. The browser keeps what is typed, so it is still
 * there after another panel was open, and is read again when the form is sent: a
 * password manager can fill a field without an event.
 */
export function usePanelForm({ check, send, failure, errorKey = "error" }: FormOptions) {
  const [values, setValues] = useState<Values>({});
  const [isBusy, setIsBusy] = useState(false);
  const [wrongField, setWrongField] = useState<string | null>();

  async function submit(form: HTMLFormElement) {
    const { visit } = accountView();
    const typed = valuesOf(form);
    const problem = check?.(typed) ?? null;
    setWrongField(problem?.field ?? null);
    if (problem) {
      updatePanel(visit, { [errorKey]: problem.reason });
      form.querySelector<HTMLElement>(`[name="${problem.field}"]`)?.focus();
      return;
    }
    setIsBusy(true);
    updatePanel(visit, { [errorKey]: "", success: "", unconfirmed: "" });
    try {
      await apiReady();
      await send(typed, { form, visit });
    } catch (error) {
      updatePanel(visit, { [errorKey]: errorMessageFor(error, failure) });
    } finally {
      setIsBusy(false);
    }
  }

  return {
    values,
    isBusy,
    /** The button stays usable: pressing it says what is missing, which a disabled one cannot. */
    isReady: !check?.(values),
    /** For `aria-invalid`: undefined until the form was sent once. */
    isWrong: (name: string) => (wrongField === undefined ? undefined : wrongField === name),
    formProps: {
      className: "auth-form",
      onSubmit: (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        void submit(event.currentTarget);
      },
      onInput: (event: FormEvent<HTMLFormElement>) => setValues(valuesOf(event.currentTarget)),
      onReset: () => setValues({}),
    },
  };
}

interface MessageProps {
  panel: PanelName;
  id: string;
}

export function FormError({ panel, id, errorKey = "error" }: MessageProps & { errorKey?: ErrorKey }) {
  return (
    <div className="auth-error" role="alert" id={`${id}-error`}>
      {usePanelState(panel)[errorKey]}
    </div>
  );
}

export function FormSuccess({ panel, id }: MessageProps) {
  const { success } = usePanelState(panel);
  return (
    <div className="auth-success" role="status" id={`${id}-success`} style={success ? { display: "block" } : undefined}>
      {success}
    </div>
  );
}

interface SubmitProps {
  id?: string;
  className?: string;
  icon?: string;
  isBusy: boolean;
  busyLabel?: string;
  /** Left out for a form with nothing to check. */
  isReady?: boolean;
  children: ReactNode;
}

export function SubmitButton({
  id,
  className = "btn btn-accent auth-submit-btn",
  icon,
  isBusy,
  busyLabel,
  isReady,
  children,
}: SubmitProps) {
  return (
    <button
      type="submit"
      className={className}
      id={id}
      disabled={isBusy}
      aria-disabled={isReady === undefined ? undefined : !isReady}
    >
      {isBusy && busyLabel ? (
        <>
          <Icon name="spinner" className="fa-spin" /> {busyLabel}
        </>
      ) : (
        <>
          {children}
          {icon && (
            <>
              {" "}
              <Icon name={icon} />
            </>
          )}
        </>
      )}
    </button>
  );
}
