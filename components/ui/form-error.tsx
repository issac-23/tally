export function FormError({ children }: { children: React.ReactNode }) {
  return (
    <p
      role="alert"
      className="border-l-2 border-[var(--color-status-red)] bg-[var(--color-status-red-bg)] px-2 py-1 text-xs font-medium text-[var(--color-status-red)]"
    >
      {children}
    </p>
  );
}
