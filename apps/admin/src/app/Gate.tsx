import { CircleAlert, Info, Lock, LogOut, RotateCw, ShieldHalf } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { User } from "@shared/types/auth.ts";
import { otherPages } from "@/domain/permissions";
import { Button, ButtonAnchor } from "@/ui/Button";
import { Mark } from "@/ui/Mark";

export type Closed = "loading" | "signed-out" | "denied" | "empty" | "error";

interface GateProps {
  state: Closed;
  user?: User;
  onRetry: () => void;
  onLogOut: () => void;
}

/** What the page is while it shows nothing of anybody's. The words are the old `admin.html`'s. */
export function Gate({ state, user, onRetry, onLogOut }: GateProps) {
  const logOut = (
    <Button look="quiet" icon={LogOut} onClick={onLogOut}>
      Logout
    </Button>
  );
  return (
    <main id="content" className="grid min-h-dvh place-items-center p-4">
      <div className="w-full max-w-md rounded-lg border border-line bg-surface p-5">
        <p className="mb-5 flex items-center gap-2 text-sm font-semibold">
          <Mark /> Admin
        </p>
        {state === "loading" && (
          <p role="status" className="text-fg-soft">
            Checking access…
          </p>
        )}
        {state === "signed-out" && (
          <Words
            icon={Lock}
            title="Sign in required"
            text="Sign in on the portfolio with an admin or superuser account, then come back."
          >
            <ButtonAnchor href="/" look="primary">
              Go to the portfolio
            </ButtonAnchor>
          </Words>
        )}
        {state === "denied" && (
          <Words
            icon={ShieldHalf}
            title="No access"
            text="This account doesn't have admin access. Only the site owner can grant it."
          >
            <ButtonAnchor href="/" look="primary">
              Back to portfolio
            </ButtonAnchor>
            {user && logOut}
          </Words>
        )}
        {state === "empty" && (
          <Words icon={Info} title="Nothing on this page for your account" text="Your access is on other staff pages.">
            {otherPages(user).map(({ href, label }, index) => (
              <ButtonAnchor key={href} href={href} look={index === 0 ? "primary" : "secondary"}>
                Open {label}
              </ButtonAnchor>
            ))}
            <ButtonAnchor href="/">Back to portfolio</ButtonAnchor>
            {logOut}
          </Words>
        )}
        {state === "error" && (
          <Words
            icon={CircleAlert}
            title="Couldn't check access"
            text="Couldn't reach the server. Try again in a moment."
          >
            <Button look="primary" icon={RotateCw} onClick={onRetry}>
              Try again
            </Button>
          </Words>
        )}
      </div>
    </main>
  );
}

function Words({
  icon: Icon,
  title,
  text,
  children,
}: {
  icon: LucideIcon;
  title: string;
  text: string;
  children: ReactNode;
}) {
  return (
    <div role="status">
      <h1 className="flex items-center gap-2 text-xl font-semibold">
        <Icon aria-hidden size={20} className="text-fg-faint" />
        {title}
      </h1>
      <p className="mt-1.5 text-fg-soft">{text}</p>
      <div className="mt-5 flex flex-wrap gap-2">{children}</div>
    </div>
  );
}
