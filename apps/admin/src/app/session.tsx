import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { apiReady } from "@shared/api-client/base.ts";
import { logoutUser } from "@shared/auth/account.ts";
import { authenticatedFetch, isRejectedResponse } from "@shared/auth/session.ts";
import { ACCESS_TOKEN_KEY, AUTH_CHANGED, getAccessToken, getTokenSubject } from "@shared/auth/tokens.ts";
import type { User } from "@shared/types/auth.ts";
import { AdminError } from "@/api/client";
import { hasAdminPage, isStaff } from "@/domain/permissions";
import { type Closed, Gate } from "./Gate";

interface Admission {
  /** One of a kind: no part of the page outlives its admission. */
  id: number;
  user: User;
  client: QueryClient;
  end: () => void;
}

type State = { is: Closed; user?: User } | { is: "admitted"; admission: Admission };

interface Session {
  user: User;
  logOut: () => Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession outside of an admitted session");
  return session;
}

/** Data for one admission. A refusal of any request in it goes to the gate. */
function admit(id: number, user: User, onRefused: () => void): Admission {
  let isOver = false;
  const onError = (error: unknown) => {
    if (error instanceof AdminError && error.isDenied && !isOver) onRefused();
  };
  const client = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      // Offline, a request fails and says so. "online" would leave it waiting without a word.
      // A return to the tab asks again for what is older than a minute (spec section 6).
      queries: { staleTime: 60_000, retry: false, networkMode: "always" },
      mutations: { retry: false, networkMode: "always" },
    },
  });
  const end = () => {
    isOver = true;
    client.cancelQueries().catch(() => {});
    client.clear();
  };
  return { id, user, client, end };
}

/**
 * Asks the server who this is before anything of the admin page is requested or shown
 * (R6). The server decides again on every route; this only decides what the page offers.
 *
 * What an account has seen lives inside its admission: its data, the window, the notices
 * and every open panel. When the session ends or becomes somebody else's, in this tab or
 * another, that whole part of the page is dropped, and an answer still on its way lands in
 * a store nobody reads (R7).
 */
export function SessionGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ is: "loading" });
  const asked = useRef(0);
  const subject = useRef<string | null>(null);
  const admission = useRef<Admission | null>(null);

  const close = useCallback((is: Closed, user?: User) => {
    admission.current?.end();
    admission.current = null;
    setState({ is, user });
  }, []);

  const ask = useCallback(
    async (isRefused = false): Promise<void> => {
      const turn = ++asked.current;
      const isLate = () => turn !== asked.current;
      close("loading");
      subject.current = getTokenSubject();
      if (!getAccessToken()) return close("signed-out");
      try {
        await apiReady();
        const response = await authenticatedFetch("/auth/me");
        if (isLate()) return;
        if (!response.ok) return close(isRejectedResponse(response) ? "signed-out" : "error");
        const user = (await response.json()) as User;
        if (isLate()) return;
        // The account is staff and an admin route still said no: asking on would go in circles.
        if (isRefused || !isStaff(user)) return close("denied", user);
        if (!hasAdminPage(user)) return close("empty", user);
        admission.current = admit(turn, user, () => void ask(true));
        setState({ is: "admitted", admission: admission.current });
      } catch {
        if (!isLate()) close("error");
      }
    },
    [close],
  );

  useEffect(() => {
    void ask();
    const onChange = () => void ask();
    // Another tab. A renewed token of the same account changes nothing here.
    const onStorage = ({ key }: StorageEvent) => {
      if (key !== null && key !== ACCESS_TOKEN_KEY) return;
      if (!getAccessToken() || getTokenSubject() !== subject.current) void ask();
    };
    window.addEventListener(AUTH_CHANGED, onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(AUTH_CHANGED, onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, [ask]);

  const logOut = useCallback(async () => {
    asked.current += 1;
    close("signed-out");
    await logoutUser();
    window.location.assign("/");
  }, [close]);

  if (state.is !== "admitted") {
    return <Gate state={state.is} user={state.user} onRetry={() => void ask()} onLogOut={() => void logOut()} />;
  }
  const { id, user, client } = state.admission;
  return (
    <SessionContext key={id} value={{ user, logOut }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </SessionContext>
  );
}
