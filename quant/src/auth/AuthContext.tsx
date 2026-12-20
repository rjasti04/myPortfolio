import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AUTH_TOKEN_KEY,
  QUANT_AUTH_CHANGED_EVENT,
  fetchCurrentUser,
  getAuthToken,
  getTokenSubject,
  holdsPermission,
  logoutSession,
} from "@/api/auth";
import {
  QUANT_API_DENIED_EVENT,
  QUANT_API_NOT_FOUND_EVENT,
  QuantApiError,
  isDeniedResult,
  quantSend,
} from "@/api/client";
import type { AuthUser, OverviewOut } from "@/api/types";
import { quantKeys } from "@/api/queries";

export type GateState = "loading" | "signin" | "unavailable" | "error" | "admitted";

interface AuthContextValue {
  gate: GateState;
  user: AuthUser | null;
  isAdmin: boolean;
  isResearchOnly: boolean;
  recheckGate: () => Promise<void>;
  signOut: () => Promise<void>;
  handleDenied: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [gate, setGate] = useState<GateState>("loading");
  const [user, setUser] = useState<AuthUser | null>(null);
  const seqRef = useRef(0);
  const subjectRef = useRef<string | null>(null);
  const gateRef = useRef<GateState>("loading");
  const availabilityProbeRef = useRef<Promise<void> | null>(null);

  const updateGate = useCallback((next: GateState) => {
    gateRef.current = next;
    setGate(next);
  }, []);

  const resetPrivateState = useCallback(() => {
    setUser(null);
    queryClient.clear();
  }, [queryClient]);

  const recheckGate = useCallback(async () => {
    const seq = ++seqRef.current;
    // Unconditionally clear prior session cache before admitting any new or switched account.
    resetPrivateState();
    subjectRef.current = getTokenSubject();

    if (!getAuthToken()) {
      updateGate("signin");
      return;
    }

    updateGate("loading");
    const me = await fetchCurrentUser();
    if (seq !== seqRef.current) return;

    if (!me.ok || !me.user) {
      resetPrivateState();
      updateGate(me.rejected ? "signin" : "error");
      return;
    }

    if (!holdsPermission(me.user, "quant")) {
      resetPrivateState();
      setUser(me.user);
      updateGate("unavailable");
      return;
    }

    // Probe /quant/overview so 404 (QUANT_ENABLED=false) and 403 produce the same
    // neutral unavailable state without exposing data (ADR-035).
    const probe = await quantSend<OverviewOut>("/overview");
    if (seq !== seqRef.current) return;

    if (!probe.ok || !probe.data) {
      resetPrivateState();
      setUser(me.user);
      if (probe.rejected) {
        updateGate("signin");
      } else if (probe.status === 403 || probe.status === 404) {
        updateGate("unavailable");
      } else {
        updateGate("error");
      }
      return;
    }

    setUser(me.user);
    queryClient.setQueryData(quantKeys.overview(), probe.data);
    updateGate("admitted");
  }, [queryClient, resetPrivateState, updateGate]);

  const signOut = useCallback(async () => {
    seqRef.current += 1;
    resetPrivateState();
    updateGate("signin");
    await logoutSession();
  }, [resetPrivateState, updateGate]);

  const handleDenied = useCallback(() => {
    void recheckGate();
  }, [recheckGate]);

  // Distinguish resource-level 404 (missing deployment/run) from QUANT_ENABLED=false
  // by silently probing /overview without clearing cache or unmounting AppShell.
  const probeFeatureAvailability = useCallback(() => {
    if (gateRef.current !== "admitted" || availabilityProbeRef.current) return;
    const seq = seqRef.current;
    const probe = (async () => {
      const res = await quantSend<OverviewOut>("/overview");
      if (seq !== seqRef.current || gateRef.current !== "admitted") return;
      if (!res.ok && (res.rejected || res.status === 403 || res.status === 404)) {
        void recheckGate();
      }
    })();
    availabilityProbeRef.current = probe.finally(() => {
      availabilityProbeRef.current = null;
    });
  }, [recheckGate]);

  useEffect(() => {
    void recheckGate();
  }, [recheckGate]);

  // Cross-tab logout/switch + same-tab token eviction + direct quantSend() & QueryClient revocation.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== AUTH_TOKEN_KEY) return;
      if (!getAuthToken() || getTokenSubject() !== subjectRef.current) {
        void recheckGate();
      }
    };
    const onAuthChanged = () => {
      void recheckGate();
    };
    const onApiDenied = () => {
      if (gateRef.current === "admitted") {
        handleDenied();
      }
    };
    const onApiNotFound = () => {
      probeFeatureAvailability();
    };
    // Overview queries are excluded from quantSend's global events to avoid probe recursion,
    // so QueryCache handles mid-session /overview 401/403/404 directly.
    const unsubscribeQuery = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "error") {
        const err = event.action.error;
        if (!(err instanceof QuantApiError)) return;
        const key = event.query.queryKey;
        const isOverview = key.length === 2 && key[0] === quantKeys.all[0] && key[1] === "overview";
        if (isOverview && (isDeniedResult(err) || err.status === 404)) {
          handleDenied();
        }
      }
    });

    window.addEventListener("storage", onStorage);
    window.addEventListener(QUANT_AUTH_CHANGED_EVENT, onAuthChanged);
    window.addEventListener(QUANT_API_DENIED_EVENT, onApiDenied);
    window.addEventListener(QUANT_API_NOT_FOUND_EVENT, onApiNotFound);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(QUANT_AUTH_CHANGED_EVENT, onAuthChanged);
      window.removeEventListener(QUANT_API_DENIED_EVENT, onApiDenied);
      window.removeEventListener(QUANT_API_NOT_FOUND_EVENT, onApiNotFound);
      unsubscribeQuery();
    };
  }, [handleDenied, probeFeatureAvailability, queryClient, recheckGate]);

  const isAdmin = Boolean(user && user.role === "admin");
  const isResearchOnly = Boolean(user && user.role !== "admin");

  const value = useMemo<AuthContextValue>(
    () => ({
      gate,
      user,
      isAdmin,
      isResearchOnly,
      recheckGate,
      signOut,
      handleDenied,
    }),
    [gate, user, isAdmin, isResearchOnly, recheckGate, signOut, handleDenied]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
