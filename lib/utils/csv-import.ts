/**
 * Reading back the CSV that transactionsToCsv writes.
 *
 * Pure: no store, no session. It turns the file into rows shaped like the
 * add-expense form's input, with the line each came from, and leaves every
 * rule about what a valid expense is to validateTransactionInput. Only the
 * export's own format is accepted; this is not a general bank-statement
 * importer.
 */

import { CSV_HEADERS, LEGACY_CSV_HEADERS } from "./csv";
import { optionalIsoDate } from "./fields";
import { isIsoDate } from "./input";
import type { TransactionInput } from "./transaction-input";

export const MAX_IMPORT_BYTES = 512 * 1024;
export const MAX_IMPORT_ROWS = 2000;

export interface CsvRecord {
  /** 1-based line in the file where the record starts. */
  line: number;
  cells: string[];
}

export type CsvParse =
  | { ok: true; records: CsvRecord[] }
  | { ok: false; error: string };

/**
 * RFC 4180: quoted cells, "" for a quote inside one, commas and line breaks
 * inside quotes, CRLF or LF. A leading BOM (Excel adds one) is dropped and
 * blank lines are skipped. A quote anywhere else makes the whole file
 * unreadable, since everything after it would be cut in the wrong places.
 */
export function parseCsv(text: string): CsvParse {
  // Windows tools turn every LF into CRLF, the ones inside a quoted note too.
  const source = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replaceAll("\r\n", "\n");
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = "";
  let line = 1;
  let start = 1;
  let quoteLine = 0;
  let inQuotes = false;

  const endRecord = () => {
    cells.push(cell);
    if (cells.length > 1 || cells[0] !== "") records.push({ line: start, cells });
    cells = [];
    cell = "";
  };

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"' && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
        const next = source[i + 1];
        if (next !== undefined && next !== "," && next !== "\n" && next !== "\r") {
          return { ok: false, error: strayQuote(line) };
        }
      } else {
        if (ch === "\n" || ch === "\r") line++;
        cell += ch;
      }
    } else if (ch === '"') {
      if (cell !== "") return { ok: false, error: strayQuote(line) };
      inQuotes = true;
      quoteLine = line;
    } else if (ch === ",") {
      cells.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      endRecord();
      line++;
      start = line;
    } else {
      cell += ch;
    }
  }

  if (inQuotes) {
    return { ok: false, error: `The quote opened on line ${quoteLine} is never closed.` };
  }
  endRecord();
  return { ok: true, records };
}

function strayQuote(line: number): string {
  return `Line ${line} has a quote in the wrong place, so the file can't be read.`;
}

export interface ImportRow {
  line: number;
  input: TransactionInput;
  /** The category as the file names it, for showing back to the user. */
  categoryName: string;
  /** The stop the file carries on this row, if any. */
  endsOn: string | null;
}

export interface ImportRejection {
  line: number;
  reason: string;
}

export type ImportFile =
  | { ok: true; rows: ImportRow[]; rejected: ImportRejection[] }
  | { ok: false; error: string };

export const IMPORT_TOO_BIG = `That file is over ${MAX_IMPORT_BYTES / 1024} KB. Split it into smaller files.`;

/**
 * The file as rows to validate, or why none of it can be used. `categories`
 * are the ones the user can see; a row naming any other is turned down
 * rather than creating a category behind the user's back.
 */
export function readImportFile(
  text: string,
  categories: ReadonlyArray<{ id: string; name: string }>
): ImportFile {
  if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) {
    return { ok: false, error: IMPORT_TOO_BIG };
  }

  const parsed = parseCsv(text);
  if (!parsed.ok) return parsed;
  const [header, ...records] = parsed.records;
  if (!header) return { ok: false, error: "That file is empty." };

  const names = header.cells.map((c) => c.trim().toLowerCase());
  const columns = names.join(",") === LEGACY_CSV_HEADERS.join(",") ? LEGACY_CSV_HEADERS.length : CSV_HEADERS.length;
  if (names.join(",") !== CSV_HEADERS.slice(0, columns).join(",")) {
    return {
      ok: false,
      error: `That isn't a Tally export: the first line should be ${CSV_HEADERS.join(",")}.`,
    };
  }
  if (records.length > MAX_IMPORT_ROWS) {
    return {
      ok: false,
      error: `That file has ${records.length} rows; import at most ${MAX_IMPORT_ROWS} at a time.`,
    };
  }

  const byName = new Map<string, string>();
  // Presets come first in listVisible, so a custom category can't shadow one.
  for (const c of categories) {
    if (!byName.has(c.name.toLowerCase())) byName.set(c.name.toLowerCase(), c.id);
  }

  const rows: ImportRow[] = [];
  const rejected: ImportRejection[] = [];
  for (const { line, cells } of records) {
    if (cells.length !== columns) {
      rejected.push({
        line,
        reason: `Expected ${columns} columns, found ${cells.length}.`,
      });
      continue;
    }
    const [date, amount, category, merchant, description, recurrence, endsText = ""] = cells.map(unguard);

    // Number() would also take "1e3", "0x10" and "Infinity".
    if (!/^\d+(\.\d+)?$/.test(amount.trim())) {
      rejected.push({ line, reason: `"${amount}" isn't an amount.` });
      continue;
    }
    const categoryName = category.trim();
    if (!categoryName) {
      rejected.push({ line, reason: "It has no category." });
      continue;
    }
    const categoryId = byName.get(categoryName.toLowerCase());
    if (!categoryId) {
      rejected.push({ line, reason: `There's no category called "${categoryName}".` });
      continue;
    }

    const ends = optionalIsoDate(endsText.trim(), `"${endsText}" isn't an end date.`);
    if (!ends.ok) {
      rejected.push({ line, reason: ends.error });
      continue;
    }
    if (ends.value && isIsoDate(date.trim()) && ends.value < date.trim()) {
      rejected.push({ line, reason: "Its end date is before its date." });
      continue;
    }

    rows.push({
      line,
      categoryName,
      endsOn: ends.value,
      input: {
        date: date.trim(),
        amount: amount.trim(),
        category_id: categoryId,
        merchant,
        description,
        recurrence: recurrence.trim() || null,
      },
    });
  }
  return { ok: true, rows, rejected };
}

// The export puts a ' before text a spreadsheet would run as a formula; take
// exactly that one back off. The export also doubles the ' on a note that
// really starts with ' followed by one of those characters, so it survives.
function unguard(value: string): string {
  return /^'+[=+\-@\t\r]/.test(value) ? value.slice(1) : value;
}
