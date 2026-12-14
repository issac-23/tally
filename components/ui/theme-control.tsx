"use client";

import { useSyncExternalStore } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

type Theme = "light" | "dark" | "system";

const KEY = "tally-theme";
const listeners = new Set<() => void>();

function read(): Theme {
  try {
    const t = localStorage.getItem(KEY);
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

// Mirrors the inline script in app/layout.tsx: "system" stores nothing and
// leaves the colours to prefers-color-scheme.
function apply(theme: Theme) {
  try {
    if (theme === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch {}
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const options = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
  { value: "system", label: "System", Icon: Monitor },
] as const;

export function ThemeControl() {
  const theme = useSyncExternalStore(subscribe, read, () => "system" as Theme);

  return (
    <div role="group" aria-label="Theme" className="flex items-center">
      {options.map(({ value, label, Icon }) => (
        <button
          key={value}
          type="button"
          aria-pressed={theme === value}
          aria-label={`${label} theme`}
          title={`${label} theme`}
          onClick={() => apply(value)}
          className={`touch-target inline-flex h-8 w-8 items-center justify-center rounded transition-colors ${
            theme === value
              ? "text-[var(--color-foreground)] bg-[var(--color-surface)]"
              : "text-[var(--color-foreground-muted)] hover:text-[var(--color-foreground)]"
          }`}
        >
          <Icon size={15} aria-hidden />
        </button>
      ))}
    </div>
  );
}
