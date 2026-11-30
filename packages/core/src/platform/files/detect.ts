// What a file really is, read from its first bytes, never from its name (UP-1). Only the kinds of
// `FILE_KINDS` are recognised; everything else (programs, scripts, old Office files, archives) is not.
import { unzipSync } from 'fflate';
import { FILE_KINDS, type FileKind } from './catalogue';

const startsWith = (bytes: Buffer, prefix: number[], offset = 0) => prefix.every((byte, i) => bytes[offset + i] === byte);
const ascii = (bytes: Buffer, start: number, end: number) => bytes.subarray(start, end).toString('latin1');

/**
 * Office files are zip archives: the names of their parts tell Word from Excel, and macros from none.
 * The names are read from the archive's own list (FL-12; review 04, F-20), never searched for in the
 * bytes: a zip that only contains the text "word/document.xml" somewhere is not a Word file. Nothing is
 * unpacked. An archive that cannot be read is no Office file.
 */
function officeKind(bytes: Buffer): FileKind | 'macros' | undefined {
  const names: string[] = [];
  try {
    unzipSync(bytes, {
      filter: (entry) => {
        names.push(entry.name);
        return false;
      },
    });
  } catch {
    return undefined;
  }
  const has = (name: string) => names.includes(name);
  if (names.some((name) => /(^|\/)(vbaProject\.bin|vbaData\.xml)$/i.test(name))) return 'macros';
  if (!has('[Content_Types].xml')) return undefined;
  if (has('word/document.xml')) return FILE_KINDS.docx;
  if (has('xl/workbook.xml')) return FILE_KINDS.xlsx;
  return undefined;
}

/** Plain UTF-8 text without control characters (other than tab, line feed, carriage return). */
function isPlainText(bytes: Buffer): boolean {
  const text = bytes.toString('utf8');
  if (text.includes('�')) return false;
  // eslint-disable-next-line no-control-regex -- control characters are what this looks for
  return !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text);
}

/** An SVG drawing: XML text whose first element is <svg>. */
function isSvg(bytes: Buffer): boolean {
  if (!isPlainText(bytes)) return false;
  const text = bytes
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .replace(/<\?xml[\s\S]*?\?>/, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/i, '')
    .trimStart();
  return /^<svg[\s>]/i.test(text);
}

export type Detected = { kind: FileKind } | { refused: 'macros' | 'unknown' };

/**
 * The kind of a file by its content. A name ending is used only to tell CSV from other plain text,
 * which has no signature of its own.
 */
export function detectKind(bytes: Buffer, fileName: string): Detected {
  if (bytes.length === 0) return { refused: 'unknown' };
  if (ascii(bytes, 0, 5) === '%PDF-') return { kind: FILE_KINDS.pdf };
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { kind: FILE_KINDS.jpeg };
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: FILE_KINDS.png };
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return { kind: FILE_KINDS.webp };
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    const office = officeKind(bytes);
    if (office === 'macros') return { refused: 'macros' };
    return office ? { kind: office } : { refused: 'unknown' };
  }
  if (isSvg(bytes)) return { kind: FILE_KINDS.svg };
  if (fileName.toLowerCase().endsWith('.csv') && isPlainText(bytes)) return { kind: FILE_KINDS.csv };
  return { refused: 'unknown' };
}

/** Does the name's ending fit the kind? (A program renamed to .pdf is not a PDF; a PDF renamed to .jpg is refused too.) */
export const endingFits = (kind: FileKind, fileName: string): boolean =>
  kind.endings.some((ending) => fileName.toLowerCase().endsWith(ending));
