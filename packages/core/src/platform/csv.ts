// Writing CSV for Excel in German and English: semicolons, every value quoted, a byte-order mark for UTF-8.
// EX-6 (review 04, F-16): a cell that starts with "=", "+", "-", "@", a tab or a line break would be read
// by a spreadsheet as a formula. Such a cell is written with a leading apostrophe, so it is shown as the
// text it is. A plain number or a phone number ("+49 331 555 1004", "-12,5") stays as it is: it can call
// nothing.
const FORMULA_START = /^[=+\-@\t\r\n]/;
// Review 05, F-38: only a plain number ("-12,5", "-1.250,00") or a phone number ("+49 331 555 1004") stays
// as it is; anything else that starts like a formula, also arithmetic of digits ("-1-1", "-10/2"), is text.
const PLAIN_NUMBER = /^-?\d+(?:[.,]\d{3})*(?:[.,]\d+)?$/;
const PHONE_NUMBER = /^\+\d[\d ()]*$/;

/** One cell, quoted, with its quotes doubled, and made harmless when it could be a formula. */
export function csvCell(value: string): string {
  const safe = FORMULA_START.test(value) && !PLAIN_NUMBER.test(value) && !PHONE_NUMBER.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** The lines of a CSV file as text, without the byte-order mark. */
export const csvText = (lines: readonly (readonly string[])[]): string =>
  `${lines.map((line) => line.map(csvCell).join(';')).join('\r\n')}\r\n`;

/** The UTF-8 byte-order mark: Excel then reads umlauts right. */
export const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

/** The whole file. */
export const csvFile = (lines: readonly (readonly string[])[]): Buffer => Buffer.concat([UTF8_BOM, Buffer.from(csvText(lines), 'utf8')]);
