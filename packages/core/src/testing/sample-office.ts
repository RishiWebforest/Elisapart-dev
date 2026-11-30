// Small Office files for tests: real zip archives with the parts a Word or Excel file names (FL-12).
import { strToU8, zipSync } from 'fflate';

const TYPES = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>';

/** A Word file, an Excel file, or a Word file with macros; `marker` makes the content its own. */
export function sampleOffice(kind: 'docx' | 'xlsx' | 'macros', marker = ''): Buffer {
  const main = kind === 'xlsx' ? 'xl/workbook.xml' : 'word/document.xml';
  return Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8(TYPES),
      [main]: strToU8(`<?xml version="1.0" encoding="UTF-8"?><x>${marker}</x>`),
      ...(kind === 'macros' ? { 'word/vbaProject.bin': strToU8('macro') } : {}),
    }),
  );
}

/** A zip archive that is no Office file, with the given parts. */
export function sampleZip(parts: Record<string, string>): Buffer {
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, strToU8(text)])), { level: 0 }));
}
