"use client";

import { Download } from "lucide-react";
import { useState } from "react";
import type { TransactionRowData } from "@/components/dashboard/transaction-row";
import { today } from "@/lib/utils/calendar";
import { transactionsToCsv } from "@/lib/utils/csv";

interface ExportTransactionsButtonProps {
  transactions: TransactionRowData[];
}

export function ExportTransactionsButton({
  transactions,
}: ExportTransactionsButtonProps) {
  const disabled = transactions.length === 0;
  const [saved, setSaved] = useState<string | null>(null);

  function handleExport() {
    const csv = transactionsToCsv(transactions);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const filename = `tally-transactions-${today()}.csv`;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    const n = transactions.length;
    setSaved(`Saved ${n} ${n === 1 ? "row" : "rows"} to ${filename}`);
  }

  return (
    <>
    <button
      type="button"
      onClick={handleExport}
      disabled={disabled}
      className="inline-flex w-full items-center justify-center gap-2 touch-target rounded border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-4 py-2 text-sm font-medium text-[var(--color-foreground)] transition-colors hover:bg-[var(--color-surface)] disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
    >
      <Download size={16} />
      Export CSV
    </button>
    <span role="status" className="text-sm text-[var(--color-foreground-muted)]">
      {saved}
    </span>
    </>
  );
}
