import { lazy, Suspense, type ReactNode } from "react";
import { useAuth } from "@/auth/AuthContext";
import { LoadingState } from "@/components/ui/States";

// One entry for every closed state: a second `lazy` would wait again, and blank the page between two of them.
const LazyClosedGate = lazy(() => import("./LoginScreenView").then((m) => ({ default: m.ClosedGate })));

export function AccessGate({ children }: { children: ReactNode }) {
  const { gate, recheckGate, signOut } = useAuth();

  if (gate === "admitted") {
    return <>{children}</>;
  }

  return (
    <Suspense fallback={<LoadingState message="Checking Quant access…" />}>
      <LazyClosedGate gate={gate} onRecheck={() => void recheckGate()} onSignOut={() => void signOut()} />
    </Suspense>
  );
}
