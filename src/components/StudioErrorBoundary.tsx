import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  failed: boolean;
}

export default class StudioErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("The PDF tools could not load.", error, info.componentStack);
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="panel" role="alert">
          <h2 className="panel-title">The PDF tools could not load</h2>
          <p className="panel-note">
            Check your internet connection, then reload the page. Your saved records and PDFs are not
            changed.
          </p>
          <div className="actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => window.location.reload()}
            >
              Reload page
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
