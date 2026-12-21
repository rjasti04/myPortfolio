import { lazy, Suspense, type ReactNode } from "react";
import { useAuth } from "@/auth/AuthContext";
import { LoadingState } from "@/components/ui/States";

const LazyLoginScreen = lazy(() =>
  import("./LoginScreenView").then((m) => ({ default: m.LoginScreen }))
);
const LazyGateStatusScreen = lazy(() =>
  import("./LoginScreenView").then((m) => ({ default: m.GateStatusScreen }))
);

export function LoginScreen() {
  return (
    <Suspense fallback={<LoadingState message="Loading sign-in…" />}>
      <LazyLoginScreen />
    </Suspense>
  );
}

export function AccessGate({ children }: { children: ReactNode }) {
  const { gate, recheckGate, signOut } = useAuth();

  if (gate === "admitted") {
    return <>{children}</>;
  }

  if (gate === "signin") {
    return <LoginScreen />;
  }

  return (
    <Suspense fallback={<LoadingState message="Checking Quant access…" />}>
      <LazyGateStatusScreen
        gate={gate}
        onRecheck={() => void recheckGate()}
        onSignOut={() => void signOut()}
      />
    </Suspense>
  );
}
