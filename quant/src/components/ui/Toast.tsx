import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { cn } from "@/lib/cn";

export type ToastTone = "info" | "positive" | "warning" | "negative";

interface ToastItem {
  id: number;
  title: string;
  description?: string;
  tone: ToastTone;
}

interface ToastContextValue {
  notify: (toast: Omit<ToastItem, "id">) => void;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

let nextToastId = 1;

const TONE_BORDER: Record<ToastTone, string> = {
  info: "border-l-[var(--q-info)]",
  positive: "border-l-[var(--q-positive)]",
  warning: "border-l-[var(--q-warning)]",
  negative: "border-l-[var(--q-negative)]",
};

function ToastIcon({ tone }: { tone: ToastTone }) {
  if (tone === "positive") return <CheckCircle2 className="h-4 w-4 text-[var(--q-positive)]" />;
  if (tone === "warning") return <AlertTriangle className="h-4 w-4 text-[var(--q-warning)]" />;
  if (tone === "negative") return <XCircle className="h-4 w-4 text-[var(--q-negative)]" />;
  return <Info className="h-4 w-4 text-[var(--q-info)]" />;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const notify = useCallback(
    (toast: Omit<ToastItem, "id">) => {
      const id = nextToastId++;
      setItems((prev) => [...prev.slice(-3), { ...toast, id }]);
      window.setTimeout(() => {
        dismiss(id);
      }, 5000);
    },
    [dismiss]
  );

  const value = useMemo(() => ({ notify, dismiss }), [notify, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        role="region"
        aria-label="Notifications"
        aria-live="polite"
        className="pointer-events-none fixed bottom-4 left-1/2 z-[var(--q-z-toast)] flex w-[min(92vw,380px)] -translate-x-1/2 flex-col gap-2"
      >
        {items.map((item) => (
          <div
            key={item.id}
            role={item.tone === "negative" ? "alert" : "status"}
            className={cn(
              "pointer-events-auto flex items-start gap-2.5 rounded-[var(--q-radius-md)] border border-[var(--q-border-default)] border-l-4 bg-[var(--q-bg-elevated)] px-3.5 py-3 shadow-[var(--q-shadow-md)]",
              TONE_BORDER[item.tone]
            )}
          >
            <span className="mt-0.5 shrink-0" aria-hidden="true">
              <ToastIcon tone={item.tone} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-[var(--q-text-primary)]">{item.title}</p>
              {item.description && (
                <p className="mt-0.5 text-xs text-[var(--q-text-secondary)]">{item.description}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              aria-label="Dismiss notification"
              className="rounded p-1 text-[var(--q-text-muted)] hover:bg-[var(--q-bg-subtle)] hover:text-[var(--q-text-primary)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}
