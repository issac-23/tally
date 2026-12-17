"use client";

import { useEffect } from "react";

/**
 * Last resort: the root layout itself failed, so no layout renders and
 * this has to supply its own <html> and <body>.
 *
 * That also means no fonts and no globals.css — the styling here is inline
 * on purpose, because the stylesheet may be exactly what didn't load. The
 * values are the DESIGN.md tokens copied by hand: keep them in step.
 */
export default function GlobalError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  useEffect(() => {
    console.error("[tally] root layout failed", error);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "2rem",
          background: "#E6ECE4",
          color: "#14202B",
          fontFamily: "system-ui, -apple-system, sans-serif",
          textAlign: "center",
        }}
      >
        <div style={{ maxWidth: "24rem" }}>
          <h1 style={{ fontSize: "18px", fontWeight: 500, margin: 0 }}>
            Tally couldn&rsquo;t start
          </h1>
          <p style={{ fontSize: "16px", color: "#46525D", marginTop: "0.75rem" }}>
            Something failed before the page could load. Reloading usually
            fixes it.
          </p>
          <button
            type="button"
            onClick={() => unstable_retry()}
            style={{
              marginTop: "1.5rem",
              padding: "0.5rem 1rem",
              fontSize: "16px",
              fontWeight: 500,
              color: "#FFFFFF",
              background: "#1F4FBF",
              border: "none",
              borderRadius: "0.25rem",
              cursor: "pointer",
            }}
          >
            Try again
          </button>
          {error.digest && (
            <p
              style={{
                marginTop: "1rem",
                fontFamily: "ui-monospace, monospace",
                fontSize: "11px",
                color: "#46525D",
              }}
            >
              {error.digest}
            </p>
          )}
        </div>
      </body>
    </html>
  );
}
