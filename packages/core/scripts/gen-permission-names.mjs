// Copies the names of the rights from the web's texts into core (review 06, F-17), for messages core renders.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const web = resolve(import.meta.dirname, '../../../apps/web/messages');
const names = Object.fromEntries(
  ['de', 'en'].map((lang) => [lang, JSON.parse(readFileSync(resolve(web, `${lang}.json`), 'utf8')).permissions ?? {}]),
);
const block = (lang) =>
  `  ${lang}: {\n${Object.keys(names[lang])
    .sort()
    .map((key) => `    ${JSON.stringify(key)}: ${JSON.stringify(names[lang][key])},`)
    .join('\n')}\n  },`;
const text = `// Generated from apps/web/messages/{de,en}.json (namespace \`permissions\`) by \`pnpm --filter @elisapart/core gen:permission-names\`.
// Do not edit: change the web texts and run the command. \`apps/web/tests/permission-names.test.ts\` fails when the two differ.
// Review 06, F-17: messages rendered in core name a right by its name, not its key.
export const PERMISSION_NAMES: Readonly<Record<'de' | 'en', Readonly<Record<string, string>>>> = {
${block('de')}
${block('en')}
};

/** \`hr.salary_view\` → \`hr-salary-view\`, the key of the web's texts. */
export const permissionTextKey = (key: string) => key.replace(/[._]/g, '-');
`;
writeFileSync(resolve(import.meta.dirname, '../src/platform/rights/catalogue/permission-names.ts'), text);
