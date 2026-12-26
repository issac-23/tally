// Shared: building one takes about a hundred times as long as using it, and
// a list formats an amount per row on every render.
const usd = (digits: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
const WITH_CENTS = usd(2);
const WHOLE_DOLLARS = usd(0);

/**
 * Format a number as USD. Defaults to no cents for amounts ≥ $100
 * since cents become noise on summaries; show cents on smaller amounts.
 */
export function formatCurrency(
  amount: number,
  options: { showCents?: boolean } = {}
): string {
  const showCents = options.showCents ?? amount < 100;

  return (showCents ? WITH_CENTS : WHOLE_DOLLARS).format(amount);
}

/**
 * Format an amount compactly for chart labels and small spaces.
 * 1234 -> "$1.2k", 1234567 -> "$1.2M"
 */
export function formatCurrencyCompact(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(amount);
}
