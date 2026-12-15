type LogoSize = "sm" | "md" | "lg";

const sizePx: Record<LogoSize, number> = { sm: 20, md: 28, lg: 56 };

/** Four rising ink bars on a baseline, with one pen trace climbing through them. */
export function LogoMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      strokeWidth={3}
      strokeLinecap="butt"
      aria-hidden="true"
      className={className}
    >
      <g stroke="var(--color-foreground)">
        <path d="M5 27h22" />
        <path d="M8 27V19M14 27V14M20 27V9M26 27V4" strokeWidth={3.5} />
      </g>
      <path d="M4 21 28 6" stroke="var(--color-brand)" />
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
