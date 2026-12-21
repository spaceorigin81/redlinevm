import React from "react";

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || "Unexpected rendering error.",
    };
  }

  override render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div
          className="min-h-screen flex items-center justify-center p-6"
          style={{ backgroundColor: "#0e0904", color: "#f5f4f7" }}
        >
          <div
            className="max-w-lg w-full rounded-2xl p-6 space-y-3"
            style={{
              backgroundColor: "#151210",
              border: "1px solid rgba(239, 68, 68, 0.4)",
            }}
          >
            <h1 className="text-lg font-medium" style={{ color: "#ef4444" }}>
              RedlineVM encountered a rendering error
            </h1>
            <p className="text-sm font-mono-tabular break-words" style={{ color: "rgba(245,244,247,0.78)" }}>
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-full text-xs font-semibold uppercase tracking-wider cursor-pointer"
              style={{
                background: "linear-gradient(135deg, #e7bd64, #a56e36)",
                color: "#0e0904",
              }}
            >
              Reload Stage
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
