import { LogOut, RotateCw } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { User } from "@shared/types/auth.ts";
import { Button } from "@/ui/Button";
import { Mark } from "@/ui/Mark";
import { Trailhead } from "@/ui/Trailhead";
import { LogIn } from "./LogIn";
import { ThemeButton } from "./ThemeButton";

export type Closed = "loading" | "signed-out" | "denied" | "error";

interface GateProps {
  state: Closed;
  user?: User;
  onRetry: () => void;
  onLogOut: () => void;
}

const siteLink =
  "inline-flex min-h-9 items-center rounded-md px-3 text-sm font-semibold pointer-coarse:min-h-11 bg-brand text-on-brand hover:bg-brand-strong";

const Checking = () => <p className="text-soft">Checking your access…</p>;

/** What the page is while it shows nothing of anybody's. */
export function Gate({ state, user, onRetry, onLogOut }: GateProps) {
  // Somebody who is let in never sees the sign. Once it stands, it stays while they are checked.
  const [hasSign, setHasSign] = useState(false);
  if (state !== "loading" && !hasSign) setHasSign(true);

  if (!hasSign) {
    return (
      <main className="grid min-h-dvh place-items-center p-6">
        <div role="status" className="w-full max-w-md">
          <Mark className="mb-6 text-2xl" />
          <Checking />
        </div>
      </main>
    );
  }
  return (
    <Trailhead corner={<ThemeButton look="quiet" />}>
      {state === "signed-out" && <LogIn />}
      {/* Always there, so that what it says next is read out. */}
      <div role="status">
        {state === "loading" && (
          <div className="pt-1 pb-3">
            <Checking />
          </div>
        )}
        {state === "denied" && (
          <Words
            title="This account cannot use Hunter"
            text={`You are logged in as ${user?.username || user?.email || "somebody else"}. An administrator can give this account access.`}
          >
            <a href="/" className={siteLink}>
              Go to the main site
            </a>
            <Button icon={LogOut} onClick={onLogOut}>
              Log out
            </Button>
          </Words>
        )}
        {state === "error" && (
          <Words title="Hunter could not connect" text="Your access could not be checked. You are still logged in.">
            <Button look="primary" icon={RotateCw} onClick={onRetry}>
              Try again
            </Button>
          </Words>
        )}
      </div>
    </Trailhead>
  );
}

function Words({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <>
      <h1 className="text-2xl font-bold">{title}</h1>
      <p className="mt-2 text-soft">{text}</p>
      <div className="mt-5 mb-3 flex flex-wrap gap-2">{children}</div>
    </>
  );
}
