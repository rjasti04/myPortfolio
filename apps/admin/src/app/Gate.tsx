import { CircleAlert, Info, LogOut, RotateCw, ShieldHalf } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { User } from "@shared/types/auth.ts";
import { otherPages } from "@/domain/permissions";
import { Brand } from "@/ui/Brand";
import { Button, ButtonAnchor } from "@/ui/Button";
import { FrontDoor } from "@/ui/FrontDoor";
import { SignIn } from "./SignIn";
import { ThemeButton } from "./ThemeButton";

export type Closed = "loading" | "signed-out" | "denied" | "empty" | "error";

interface GateProps {
  state: Closed;
  user?: User;
  onRetry: () => void;
  onLogOut: () => void;
}

const Checking = () => <p className="text-fg-soft">Checking access…</p>;

/** What the page is while it shows nothing of anybody's. The words are the old `admin.html`'s. */
export function Gate({ state, user, onRetry, onLogOut }: GateProps) {
  // Somebody who is let in never sees the door. Once it stands, it stays while they are checked.
  const [hasDoor, setHasDoor] = useState(false);
  if (state !== "loading" && !hasDoor) setHasDoor(true);

  if (!hasDoor) {
    return (
      <main id="content" className="grid min-h-dvh place-items-center p-4">
        <div className="card w-full max-w-md">
          <p className="border-b border-line px-5 py-3.5 sm:px-6">
            <Brand />
          </p>
          <div role="status" className="p-5 sm:p-6">
            <Checking />
          </div>
        </div>
      </main>
    );
  }

  const logOut = (
    <Button look="quiet" icon={LogOut} onClick={onLogOut}>
      Logout
    </Button>
  );
  return (
    <FrontDoor
      corner={<ThemeButton />}
      foot={
        state === "signed-out" && (
          <a
            href="/"
            className="inline-flex min-h-11 items-center self-start font-medium text-fg-soft underline underline-offset-4 hover:text-fg hover:no-underline"
          >
            Back to portfolio
          </a>
        )
      }
    >
      {state === "signed-out" && <SignIn />}
      {/* Always there, so that what it says next is read out. */}
      <div role="status">
        {state === "loading" && <Checking />}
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
    </FrontDoor>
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
    <>
      <h1 className="flex items-start gap-2.5 text-xl font-semibold tracking-tight">
        <Icon aria-hidden size={20} className="mt-px shrink-0 text-fg-soft" />
        {title}
      </h1>
      <p className="mt-2 text-fg-soft">{text}</p>
      <div className="mt-5 flex flex-wrap gap-2">{children}</div>
    </>
  );
}
