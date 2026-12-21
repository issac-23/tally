import type { TransactionRowData } from "@/components/dashboard/transaction-row";

export const CSV_HEADERS = [
  "date",
  "amount",
  "category",
  "merchant",
  "description",
  "recurrence",
  "ends_on",
];

// Exports from before ends_on existed have these six; the importer still takes them.
export const LEGACY_CSV_HEADERS = CSV_HEADERS.slice(0, 6);

// Excel on Windows reads a file with no BOM as ANSI and garbles non-ASCII
// merchant names. The importer strips this mark.
const BOM = "\uFEFF";

export function transactionsToCsv(transactions: TransactionRowData[]): string {
  const rows = transactions.map((t) => [
    t.date,
    Number(t.amount).toFixed(2),
    neutralizeFormula(t.category?.name ?? ""),
    neutralizeFormula(t.merchant ?? ""),
    neutralizeFormula(t.description ?? ""),
    t.recurrence ?? "once",
    t.ends_on ?? "",
  ]);

  return BOM + [CSV_HEADERS, ...rows].map(toCsvRow).join("\n");
}

// Excel and Sheets run a cell that starts with one of these as a formula.
// Applied to free-text fields only; amount is generated and never negative.
function neutralizeFormula(value: string): string {
  // A leading ' before one of those is doubled too, so import can tell a note
  // that really starts that way from a guarded one.
  return /^'*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function toCsvRow(values: string[]): string {
  return values.map(escapeCsvCell).join(",");
}

function escapeCsvCell(value: string): string {
  if (!/[",\n\r]/.test(value)) return value;
  return `"${value.replaceAll('"', '""')}"`;
}
