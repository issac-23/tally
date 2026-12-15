type LogoSize = "sm" | "md" | "lg";

const sizePx: Record<LogoSize, number> = { sm: 20, md: 28, lg: 56 };

/** Four ink strokes struck through by one pen trace: a tally, drawn on chart paper. */
export function LogoMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      stroke="var(--color-brand)"
      strokeWidth={3}
      strokeLinecap="butt"
      aria-hidden="true"
      className={className}
    >
      <path d="M7 5v22M13 5v22M19 5v22M25 5v22" />
      <path d="M2 23 30 9" strokeWidth={3.5} />
    </svg>
  );
}

interface LogoProps {
  size?: LogoSize | number;
  withWordmark?: boolean;
}

export function Logo({ size = "md", withWordmark = false }: LogoProps) {
  const px = typeof size === "number" ? size : sizePx[size];

  return (
    <div className="flex items-center gap-3">
      <LogoMark size={px} />
      {withWordmark && (
        <span className="font-bold text-lg text-[var(--color-foreground)]">
          Tally
        </span>
      )}
    </div>
  );
}
