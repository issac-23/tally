"use client";

import { ErrorBoundaryPanel } from "@/components/ui/error-boundary-panel";

/**
 * The catch-all: the landing page, the sign-in screen, and anything else
 * that doesn't sit under a more specific boundary. Nested boundaries win
 * where they exist, so this stays deliberately vague — it can't know what
 * the user was doing.
 */
export default function RootError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  return (
    <ErrorBoundaryPanel
      tag="render failed"
      title="Something went wrong"
      message="That didn't work. Trying again usually does it."
      error={error}
      retry={unstable_retry}
    />
  );
}
