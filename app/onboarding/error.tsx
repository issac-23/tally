"use client";

import { ErrorBoundaryPanel } from "@/components/ui/error-boundary-panel";

/**
 * Onboarding sits outside the (dashboard) group, so the boundary there
 * doesn't cover it. Failing here is worse than failing on the dashboard:
 * it's the first screen after sign-in, with nothing behind it to go back to.
 */
export default function OnboardingError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  return (
    <ErrorBoundaryPanel
      tag="onboarding render failed"
      title="We couldn't start setting you up"
      message="Something went wrong setting up your account. Nothing has been saved yet."
      error={error}
      retry={unstable_retry}
    />
  );
}
