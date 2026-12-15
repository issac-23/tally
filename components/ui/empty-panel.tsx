import type { ReactNode } from "react";

type EmptyPanelProps = {
  as?: "div" | "section";
  className?: string;
  children: ReactNode;
};

const SHELL =
  "rounded border border-dashed border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] text-center";

/** The dashed empty-state box; callers add their own padding and spacing. */
export function EmptyPanel({
  as: Tag = "div",
  className,
  children,
}: EmptyPanelProps) {
  return <Tag className={className ? `${SHELL} ${className}` : SHELL}>{children}</Tag>;
}
