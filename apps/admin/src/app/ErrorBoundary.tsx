import { Component, type ReactNode } from "react";
import { Button } from "@/ui/Button";

/** A tab that breaks says so, and leaves the way to the others. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { hasFailed: boolean }> {
  state = { hasFailed: false };

  static getDerivedStateFromError() {
    return { hasFailed: true };
  }

  render() {
    if (!this.state.hasFailed) return this.props.children;
    return (
      <div role="alert" className="card p-5">
        <h1 className="text-xl font-semibold tracking-tight">This tab could not be shown</h1>
        <p className="mt-1 mb-4 text-fg-soft">
          The admin page may have been updated while it was open. Reloading fixes that.
        </p>
        <Button look="primary" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </div>
    );
  }
}
