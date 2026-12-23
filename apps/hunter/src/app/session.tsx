import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { apiReady } from "@shared/api-client/base.ts";
import { logoutUser } from "@shared/auth/account.ts";
import { holds } from "@shared/auth/permissions.ts";
import { authenticatedFetch, isRejectedResponse } from "@shared/auth/session.ts";
import { ACCESS_TOKEN_KEY, AUTH_CHANGED, getAccessToken, getTokenSubject } from "@shared/auth/tokens.ts";
import type { User } from "@shared/types/auth.ts";
import { HunterError } from "@/api/client";
import { DRAFTS } from "@/lib/draft";
import { Gate, type Closed } from "./Gate";

interface Admission {
  /** One of a kind: no part of the page outlives its admission. */
  id: number;
  user: User;
  client: QueryClient;
  /** Aborted when the admission ends, for work that outlives the page. */
  signal: AbortSignal;
  end: () => void;
}

type State = { is: Closed; user?: User } | { is: "admitted"; admission: Admission };

interface Session {
  user: User;
  signal: AbortSignal;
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
  const over = new AbortController();
  const onError = (error: unknown) => {
    if (error instanceof HunterError && error.isDenied && !over.signal.aborted) onRefused();
  };
  const client = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      // Offline, a request fails and says so. "online" would leave it waiting without a word.
      queries: { staleTime: 60_000, retry: false, networkMode: "always" },
      mutations: { retry: false, networkMode: "always" },
    },
  });
  // No page watches a draft while its own is closed.
  client.setQueryDefaults([DRAFTS], { gcTime: Infinity });
  const end = () => {
    over.abort();
    client.clear();
  };
  return { id, user, client, signal: over.signal, end };
}

/**
 * Asks the server who this is before anything of Hunter is requested or shown. The
 * server decides again on every route; this only decides what the page offers.
 *
 * What an account has seen lives inside its admission. When the session ends or becomes
 * somebody else's, that whole part of the page is dropped, with its data and its dialogs.
 */
export function SessionGate({ children, onClosed }: { children: ReactNode; onClosed?: (is: Closed) => void }) {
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
      const refuse = (is: Closed, user?: User) => {
        close(is, user);
        if (is !== "error") onClosed?.(is);
      };
      if (!getAccessToken()) return refuse("signed-out");
      try {
        await apiReady();
        const response = await authenticatedFetch("/auth/me");
        if (isLate()) return;
        if (!response.ok) return refuse(isRejectedResponse(response) ? "signed-out" : "error");
        const user = (await response.json()) as User;
        if (isLate()) return;
        // The account may use Hunter and a route of Hunter still said no. Asking on would go in circles.
        if (isRefused || !holds(user, "hunter")) return refuse("denied", user);
        admission.current = admit(turn, user, () => void ask(true));
        setState({ is: "admitted", admission: admission.current });
      } catch {
        if (!isLate()) refuse("error");
      }
    },
    [close, onClosed],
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
    close("loading");
    await logoutUser();
    window.location.assign("/");
  }, [close]);

  if (state.is !== "admitted") {
    return <Gate state={state.is} user={state.user} onRetry={() => void ask()} onLogOut={() => void logOut()} />;
  }
  const { id, user, client, signal } = state.admission;
  return (
    <SessionContext key={id} value={{ user, signal, logOut }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </SessionContext>
  );
}
