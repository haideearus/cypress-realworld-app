import React from "react";
import {
  observeAuthenticatedBrowser,
  recordBrowserObservation,
} from "../utils/factoryObservations";

export default class FactoryErrorBoundary extends React.Component<
  React.PropsWithChildren,
  { failed: boolean }
> {
  state = { failed: false };
  private stopObserving?: () => void;

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    void recordBrowserObservation("render-error");
  }

  componentDidMount() {
    this.stopObserving = observeAuthenticatedBrowser();
  }

  componentWillUnmount() {
    this.stopObserving?.();
  }

  render() {
    if (this.state.failed) {
      return (
        <main>
          <h1>This screen could not load</h1>
          <a href="/">Return home</a>
        </main>
      );
    }
    return this.props.children;
  }
}
