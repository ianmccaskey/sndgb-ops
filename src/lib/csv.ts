/*
 * Minimal RFC-4180 CSV parsing for the Receiving importers: quoted
 * fields, "" escapes, CR/LF/CRLF line ends, BOM stripped, blank lines
 * dropped. FAILS CLOSED on malformed quoting — a stray quote inside an
 * unquoted field, text after a closing quote, or an unclosed quote at
 * EOF returns an error instead of silently shifting data into the
 * wrong columns. No streaming — operator CSVs are small.
 */

export type CsvResult = { rows: string[][]; error: string | null };

export function parseCsv(text: string): CsvResult {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldWasQuoted = false;
  let quoteClosed = false; // just left a quoted field; only , or EOL may follow
  let line = 1;
  const s = text.replace(/^\uFEFF/, '');

  const endField = () => { row.push(field); field = ''; fieldWasQuoted = false; quoteClosed = false; };
  const endRow = () => {
    endField();
    if (row.some(f => f.trim() !== '')) rows.push(row);
    row = [];
  };

  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; }
        else { inQuotes = false; quoteClosed = true; }
      } else {
        if (c === '\n') line++;
        field += c;
      }
    } else if (quoteClosed && c !== ',' && c !== '\n' && c !== '\r') {
      return { rows: [], error: `line ${line}: unexpected text after a closing quote — fix the quoting and re-parse.` };
    } else if (c === '"') {
      if (field !== '' || fieldWasQuoted) {
        return { rows: [], error: `line ${line}: stray quote inside an unquoted field — quote the whole field (and double any inner quotes).` };
      }
      inQuotes = true; fieldWasQuoted = true;
    } else if (c === ',') {
      endField();
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      endRow();
      line++;
    } else {
      field += c;
    }
  }
  if (inQuotes) return { rows: [], error: `line ${line}: unclosed quote at end of input.` };
  endRow();
  return { rows, error: null };
}

/**
 * Find a column by any of several header spellings — matching ignores
 * case, spaces, underscores, and dashes ("Tracking Number" ==
 * tracking_number == trackingnumber). Returns -1 when absent.
 */
export function headerIndex(headers: string[], names: string[]): number {
  const norm = headers.map(h => h.trim().toLowerCase().replace(/[\s_-]+/g, ''));
  for (const n of names) {
    const i = norm.indexOf(n);
    if (i >= 0) return i;
  }
  return -1;
}

/**
 * A cell a spreadsheet must keep exactly as typed although it reads like a
 * number or a date ("007" would show as 7, "3/4" as a date). csvCell writes
 * it as ="…" with every quote doubled: a constant string, so nothing inside
 * it can run, and Excel, Numbers and Sheets all show the text itself.
 */
export type CsvText = { text: string };

const MONTH = '(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*';
/** Would a spreadsheet turn this into a number, date or time? No letters at all, scientific notation, or a month and a day or year. */
export function spreadsheetWouldConvert(s: string): boolean {
  const t = s.trim();
  if (t === '') return false;
  if (!/\p{L}/u.test(t)) return true;
  if (/^[\d.]+e[+-]?\d+$/i.test(t)) return true;
  return new RegExp(`^(\\d{1,4}[\\s\\-/.,]+)?${MONTH}([\\s\\-/.,]+\\d{1,4})*$`, 'i').test(t);
}

/**
 * One spreadsheet cell, quoted when it must be. A value that starts with
 * = + - @ or a tab / carriage return is prefixed with ' so a spreadsheet
 * shows it as text instead of running it as a formula: exports carry text
 * members typed (COA names, websites). A `CsvText` is written as ="…".
 */
export function csvCell(v: unknown): string {
  if (v != null && typeof v === 'object' && typeof (v as CsvText).text === 'string') {
    return `"=""${(v as CsvText).text.replace(/"/g, '""""')}"""`;
  }
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Rows → RFC-4180 CSV text, CRLF line ends, every cell through csvCell. */
export function toCsv(rows: unknown[][]): string {
  return rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
