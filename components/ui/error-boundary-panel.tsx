"use client";

import { useEffect } from "react";
import { ErrorPanel } from "./error-panel";

interface ErrorBoundaryPanelProps {
  /** Log tag, so the console says which boundary caught it. */
  tag: string;
  title: string;
  message: string;
  error: Error & { digest?: string };
  retry: () => void;
}

/**
 * The body every error.tsx shares: log the error (the panel deliberately
 * doesn't show the message, so without this the only copy is gone), then
 * render the panel with a retry button. Each error.tsx stays a Next file
 * convention and only supplies its own copy.
 */
export function ErrorBoundaryPanel({
  tag,
  title,
  message,
  error,
  retry,
}: ErrorBoundaryPanelProps) {
  useEffect(() => {
    console.error(`[tally] ${tag}`, error);
  }, [tag, error]);

  return (
    <main className="px-6 py-20">
      <ErrorPanel title={title} message={message} digest={error.digest}>
        <button
          type="button"
          onClick={retry}
          className="btn-primary px-4 py-2 text-sm"
        >
          Try again
        </button>
      </ErrorPanel>
    </main>
  );
}
