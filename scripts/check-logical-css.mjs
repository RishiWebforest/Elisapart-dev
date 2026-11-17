// Fails if a component uses a physical-direction Tailwind class (ml-, pr-, left-, text-right…).
// The layout must work right-to-left (PLAT-55, spec §19.4): use ms-/me-/ps-/pe-/start-/end-/text-start.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const roots = ['apps/web/app', 'apps/web/components'];
const physical =
  /(?<![\w-])-?(?:ml|mr|pl|pr|left|right|border-l|border-r|rounded-l|rounded-r|rounded-tl|rounded-tr|rounded-bl|rounded-br|scroll-ml|scroll-mr|scroll-pl|scroll-pr)-[\w./[\]-]+|(?<![\w-])(?:text-left|text-right|float-left|float-right|clear-left|clear-right)(?![\w-])/g;

function* files(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.(tsx|ts|jsx|js|css)$/.test(entry)) yield path;
  }
}

const problems = [];
for (const root of roots) {
  for (const file of files(root)) {
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        for (const match of line.matchAll(physical)) problems.push(`${file}:${index + 1}  ${match[0]}`);
      });
  }
}
if (problems.length) {
  process.stderr.write(
    `Physical-direction classes found (use logical ones: ms-, me-, ps-, pe-, start-, end-, text-start, text-end):\n${problems.join('\n')}\n`,
  );
  process.exit(1);
}
process.stdout.write('logical CSS check passed\n');
