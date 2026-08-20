import { Component, type ErrorInfo, type ReactNode } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { VStack } from "@astryxdesign/core/Stack";

export class PageErrorBoundary extends Component<{ children: ReactNode; resetKey: string }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Routed page render failed", error, info.componentStack);
  }

  componentDidUpdate(previous: Readonly<{ children: ReactNode; resetKey: string }>) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return <VStack padding={4} gap={3}>
      <Banner
        status="error"
        title="This page could not be displayed."
        description="The error was contained so the application remains usable. Reload the page or return using the sidebar."
        endContent={<Button label="Reload page" variant="secondary" onClick={() => window.location.reload()} />}
      />
    </VStack>;
  }
}
