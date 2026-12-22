import { Component, type ReactNode } from "react";
import { ErrorState } from "@/components/Feedback";

interface Props {
  children: ReactNode;
  /** Shown instead of the error, for small decorations. */
  fallback?: ReactNode;
}

/** Keeps the failure of one feature inside its own area. */
export class ErrorBoundary extends Component<Props, { error: unknown }> {
  override state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  override render() {
    if (this.state.error === null) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    return <ErrorState error={this.state.error} onRetry={() => this.setState({ error: null })} />;
  }
}
