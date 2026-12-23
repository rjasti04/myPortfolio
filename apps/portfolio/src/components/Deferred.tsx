import { Component, type ReactNode, Suspense } from "react";
import { reportProblem } from "@/app/errors";

interface DeferredProps {
  name: string;
  children: ReactNode;
  /** Shown in place of a part that broke. */
  onError?: ReactNode;
}

/**
 * A part whose code loads after the page shows. Its markup is prerendered, so
 * nothing is missing meanwhile. If it breaks, the rest of the page goes on.
 */
export class Deferred extends Component<DeferredProps> {
  static getDerivedStateFromError = () => ({ isBroken: true });
  state = { isBroken: false };

  componentDidCatch(error: unknown) {
    reportProblem(error, "init", this.props.name);
  }

  render() {
    const { children, onError = null } = this.props;
    return this.state.isBroken ? onError : <Suspense fallback={null}>{children}</Suspense>;
  }
}
