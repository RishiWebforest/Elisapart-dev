// Prints the per-group checksums of the catalogue, to compare with the same computed inside Figma.
// Usage: node scripts/i18n/checksums.ts ../../../design/03-ui-strings.md
import { groupChecksums, readCatalogue } from './catalogue.ts';

const path = process.argv[2];
if (!path) throw new Error('usage: checksums.ts <catalogue.md>');
process.stdout.write(`${JSON.stringify(groupChecksums(readCatalogue(path)))}\n`);
