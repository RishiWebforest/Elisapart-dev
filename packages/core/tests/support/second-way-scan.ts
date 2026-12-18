// Rule X-21's scan (review 07, F-07, decision 6): which functions write the rows a second way could reach.
// It reads each source file with the TypeScript compiler and answers `file#function` for every function that
// writes one of the watched tables, by any of these:
// - a client call `<any name>.<model>.<write method>(…)`, also through `db()` or a variable not named `tx`;
// - a nested write under another table (`roleAssignments: { create: … }`);
// - SQL in a string or template, in any case, quoted or not, across lines (`UPDATE "role_assignments"`);
// - a deactivation: `status` or `lifecycleStatus` set to anything that names `DEACTIVATED` inside `data`.
// What it cannot see (AGENT.md §6): a write built at run time from a table name held in a variable, and a call
// into a function of another package. A function without a name (an arrow passed as an argument) is counted
// for the named function around it.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

/** The Prisma models whose rows X-21 watches, and their tables. */
export const WATCHED_MODELS: Record<string, string> = {
  roleAssignment: 'role_assignments',
  permissionOverride: 'permission_overrides',
  rolePermission: 'role_permissions',
  departmentHead: 'department_heads',
  representation: 'representations',
  fileLink: 'file_links',
  documentType: 'document_types',
  personnelDocument: 'personnel_documents',
  // Review 08, decision 9 (F-18): the roster's shifts and published shifts.
  shift: 'shifts',
  publishedShift: 'published_shifts',
  // Build step 6, part 2: a press and a status come from the reception phone, the own phone, an admin and the minute
  // job; every way runs the one writer (`applyPress`, `writeStatus`).
  clockEvent: 'clock_events',
  timeRecord: 'time_records',
  timeRecordPause: 'time_record_pauses',
  presenceStatusEntry: 'presence_status_entries',
  // Part 3: every version of a record through `writeRecordVersion`; corrections and MAX facts through their services.
  correctionRequest: 'correction_requests',
  timeMaxSignal: 'time_max_signals',
};
const WRITE_METHODS = new Set([
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
  'delete',
  'deleteMany',
]);
const NESTED_WRITES = new Set(['create', 'createMany', 'connectOrCreate', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany', 'set']);
// The relation names a nested write would use: the model's plural (roleAssignments) or its name.
const RELATIONS = new Set(Object.keys(WATCHED_MODELS).flatMap((model) => [model, `${model}s`]));
const SQL_WRITE = new RegExp(
  `\\b(update|insert\\s+into|delete\\s+from)\\s+(?:"?public"?\\s*\\.\\s*)?"?(${Object.values(WATCHED_MODELS).join('|')})"?\\b`,
  'i',
);
/** A write to a table named by a variable (`UPDATE ${Prisma.raw(use.table)}`): counted, since it may be any table. */
const DYNAMIC_TABLE = /\b(update|insert\s+into|delete\s+from)\s*\$\{\s*Prisma\.raw\(\s*use\.table\s*\)/i;

function functionName(node: ts.Node): string | null {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) return node.name ? node.name.getText() : null;
  if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && node.parent) {
    const parent = node.parent;
    if (ts.isVariableDeclaration(parent)) return parent.name.getText();
    if (ts.isPropertyAssignment(parent)) return parent.name.getText();
  }
  return null;
}

function insideData(node: ts.Node): boolean {
  for (let up: ts.Node | undefined = node.parent; up; up = up.parent) {
    if (ts.isPropertyAssignment(up) && up.name.getText() === 'data') return true;
    if (ts.isCallExpression(up)) return false;
  }
  return false;
}

function writes(node: ts.Node): boolean {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const method = node.expression.name.text;
    const target = node.expression.expression;
    if (WRITE_METHODS.has(method) && ts.isPropertyAccessExpression(target) && target.name.text in WATCHED_MODELS) return true;
  }
  if (ts.isPropertyAssignment(node) && RELATIONS.has(node.name.getText()) && ts.isObjectLiteralExpression(node.initializer)) {
    if (node.initializer.properties.some((p) => p.name && NESTED_WRITES.has(p.name.getText()))) return true;
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return SQL_WRITE.test(node.text);
  if (ts.isTemplateExpression(node)) {
    const text = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(' ');
    if (SQL_WRITE.test(text) || DYNAMIC_TABLE.test(node.getText())) return true;
  }
  if (ts.isTaggedTemplateExpression(node)) {
    const text = ts.isNoSubstitutionTemplateLiteral(node.template)
      ? node.template.text
      : [node.template.head.text, ...node.template.templateSpans.map((span) => span.literal.text)].join(' ');
    if (SQL_WRITE.test(text) || DYNAMIC_TABLE.test(node.template.getText())) return true;
  }
  if (
    ts.isPropertyAssignment(node) &&
    ['status', 'lifecycleStatus'].includes(node.name.getText()) &&
    /DEACTIVATED/.test(node.initializer.getText()) &&
    insideData(node)
  )
    return true;
  return false;
}

/** `function` names (in `file`'s text) that write a watched row. */
export function writersOf(file: string, text: string): string[] {
  const found = new Set<string>();
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node, owner: string) => {
    const named = functionName(node);
    const here = named && owner === '(module)' ? named : named ? `${owner}.${named}` : owner;
    if (writes(node)) found.add(here);
    ts.forEachChild(node, (child) => visit(child, here));
  };
  visit(source, '(module)');
  return [...found].sort();
}

/** `file#function` (relative to `root`) for every function under `dirs` that writes a watched row. */
export function secondWayWriters(root: string, dirs: string[]): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (name === 'generated' || name === 'node_modules') continue;
      if (statSync(path).isDirectory()) walk(path);
      else if (path.endsWith('.ts') && !path.endsWith('.d.ts')) files.push(path);
    }
  };
  for (const dir of dirs) walk(join(root, dir));
  return files.flatMap((path) => writersOf(path, readFileSync(path, 'utf8')).map((name) => `${relative(root, path)}#${name}`)).sort();
}
