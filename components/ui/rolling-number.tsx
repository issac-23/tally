"use client";

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

/** --roll-dur from globals.css, in ms. */
function rollMs(): number {
  const raw = getComputedStyle(document.documentElement)
    .getPropertyValue("--roll-dur")
    .trim();
  // The CSS build may rewrite 200ms as .2s.
  const ms = raw.endsWith("ms") ? parseFloat(raw) : parseFloat(raw) * 1000;
  return ms || 200;
}

/**
 * Shows `value`, easing from the number it last showed to the new one over
 * --roll-dur, so a figure ticks rather than jumps while the pen moves. A new
 * target mid-roll starts from wherever the roll had got to. Under reduced
 * motion it lands on the new value on the next frame. Finite numbers only:
 * callers switch to a different element (keyed) for "Indefinite".
 *
 * Visual only: screen readers get the final value from the slider's
 * aria-valuetext, so nothing here is announced.
 */
export function RollingNumber({
  value,
  format,
}: {
  value: number;
  format: (n: number) => ReactNode;
}) {
  const [shown, setShown] = useState(value);
  const current = useRef(value);

  useEffect(() => {
    const from = current.current;
    if (from === value) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const duration = reduce ? 0 : rollMs();
    const start = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      const t = duration ? Math.min(1, (now - start) / duration) : 1;
      // Ease out cubic: no overshoot.
      const next = from + (value - from) * (1 - (1 - t) ** 3);
      current.current = next;
      setShown(next);
      if (t < 1) frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [value]);

  return <>{format(shown)}</>;
}
