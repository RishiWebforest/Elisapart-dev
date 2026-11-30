// IM-2 (slice 2g, decision D-9): reading a CSV file without a package. UTF-8 (with or without a byte-order
// mark), else Windows-1252, which German Excel writes; comma or semicolon, found from the header line;
// quoted cells with doubled quotes and line breaks inside; CRLF or LF; empty lines at the end ignored.

export interface CsvTable {
  header: string[];
  rows: string[][];
  encoding: 'utf-8' | 'windows-1252';
  separator: ',' | ';';
}

export class CsvError extends Error {
  constructor(readonly reason: 'empty' | 'unreadable') {
    super(reason);
  }
}

function decode(bytes: Uint8Array): { text: string; encoding: CsvTable['encoding'] } {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { text: text.charCodeAt(0) === 0xfeff ? text.slice(1) : text, encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252' };
  }
}

/** The separator the header line uses most, outside quotes. */
function separatorOf(text: string): CsvTable['separator'] {
  let commas = 0;
  let semicolons = 0;
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === '\n' || char === '\r')) break;
    else if (!quoted && char === ',') commas += 1;
    else if (!quoted && char === ';') semicolons += 1;
  }
  return semicolons > commas ? ';' : ',';
}

export function readCsv(bytes: Uint8Array): CsvTable {
  if (bytes.length === 0) throw new CsvError('empty');
  const { text, encoding } = decode(bytes);
  if (text.includes('\u0000')) throw new CsvError('unreadable');
  const separator = separatorOf(text);
  const lines: string[][] = [];
  let line: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] as string;
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === separator) {
      line.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      line.push(cell);
      lines.push(line);
      line = [];
      cell = '';
    } else cell += char;
  }
  if (quoted) throw new CsvError('unreadable');
  if (cell !== '' || line.length > 0) {
    line.push(cell);
    lines.push(line);
  }
  const filled = lines.filter((entry) => entry.some((value) => value.trim() !== ''));
  const [header, ...rows] = filled;
  if (!header) throw new CsvError('empty');
  return { header: header.map((name) => name.trim().toLowerCase()), rows, encoding, separator };
}

/** A CSV file for Excel in German: semicolons, every value quoted, a UTF-8 byte-order mark. */
export function writeCsv(lines: string[][]): Uint8Array {
  const text = lines.map((line) => line.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(';')).join('\r\n');
  return new TextEncoder().encode(`\uFEFF${text}\r\n`);
}
