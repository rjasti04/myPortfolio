import { Component, type ReactNode } from "react";
import { Button } from "@/ui/Button";

/** A page that breaks says so, and leaves the way to the others. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { hasFailed: boolean }> {
  state = { hasFailed: false };

  static getDerivedStateFromError() {
    return { hasFailed: true };
  }

  render() {
    if (!this.state.hasFailed) return this.props.children;
    return (
      <div role="alert">
        <h1 className="text-2xl font-bold">This page could not be shown</h1>
        <p className="mt-2 mb-5 text-soft">Hunter may have been updated while it was open. Reloading fixes that.</p>
        <Button look="primary" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </div>
    );
  }
}
