import { formatMinor, type Minor } from '../../domain/finance'

/**
 * CSV text for the report and transaction files (spec 13.1 item 10). Pure: no DOM, no downloads (see downloadCsv).
 * UTF-8 with a byte-order mark, comma separated, CRLF line ends, RFC 4180 quoting.
 */

/** A text cell (the default, a plain string) or a number already formatted by us (`numberCell` / `moneyCell`), which is never prefixed. */
export type CsvCell = string | { number: string }

/** Peso amount from minor units as "1234.50" / "-0.05": integer arithmetic only (formatMinor), no currency symbol or grouping. */
export const moneyCell = (minor: Minor): CsvCell => ({ number: formatMinor(minor) })
/** A count or other integer. */
export const numberCell = (n: number): CsvCell => ({ number: String(n) })

export const BOM = '﻿'
const FORMULA_START = /^[=+\-@\t\r]/

/** A text cell that spreadsheets could run as a formula is prefixed with an apostrophe. Numbers never go through this. */
export const guardFormula = (text: string): string => (FORMULA_START.test(text) ? `'${text}` : text)

/** Quotes only when needed (comma, quote, CR or LF); a quote inside is doubled. */
const quote = (s: string): string => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)

export const csvCell = (c: CsvCell): string => (typeof c === 'string' ? quote(guardFormula(c)) : c.number)

/** Header row plus rows, CRLF after every line (including the last), preceded by the byte-order mark. */
export function buildCsv(header: readonly string[], rows: readonly (readonly CsvCell[])[]): string {
  return BOM + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

/** "2026-10-01" -> "2026-10" (file names use YYYY-MM). */
export const monthStamp = (month: string): string => month.slice(0, 7)

/** moneywhere-<report>-<from>-to-<to>.csv. Months are YYYY-MM; wallet names are never in the name. */
export const csvFilename = (report: string, from: string, to: string): string => `moneywhere-${report}-${monthStamp(from)}-to-${monthStamp(to)}.csv`
