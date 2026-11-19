// The module rows of SA-03 and SA-17 (decision D-1, 19 Nov 2026): the 12 rows of the design, where
// some rows switch two modules together, plus the six modules the design doesn't show. A row's
// modules always share one stage; every stage change writes all of them.
import { ALWAYS_ON_MODULES, NEVER_OFF_MODULES, type ModuleKey } from '../../platform/rights/catalogue/types';

export interface ModuleRow {
  /** Stable id, also the text key `modules.<key>`. */
  key: string;
  modules: readonly ModuleKey[];
  /** hr and tasks: stages, but no off switch. */
  neverOff: boolean;
}

const row = (key: string, ...modules: ModuleKey[]): ModuleRow => ({
  key,
  modules,
  neverOff: modules.some((m) => NEVER_OFF_MODULES.includes(m)),
});

export const MODULE_ROWS: readonly ModuleRow[] = [
  row('hr', 'hr'),
  row('roster-time', 'roster', 'time'),
  row('absence', 'absence'),
  row('max', 'max'),
  row('payroll', 'payroll'),
  row('notices-knowledge', 'notices', 'knowledge'),
  row('tasks', 'tasks'),
  row('technology', 'technology'),
  row('accounting-budget', 'accounting', 'budget'),
  row('purchasing-stock', 'purchasing', 'stock'),
  row('contracts', 'contracts'),
  row('complaints', 'complaints'),
  row('meetings', 'meetings'),
  row('training', 'training'),
  row('conversations', 'conversations'),
  row('media', 'media'),
  row('reports', 'reports'),
  row('emergency', 'emergency'),
];

const BY_KEY = new Map(MODULE_ROWS.map((r) => [r.key, r]));

export function moduleRow(key: string): ModuleRow | undefined {
  return BY_KEY.get(key);
}

/** Every module with a stage is in exactly one row (checked by a unit test). */
export const STAGED_MODULES: readonly ModuleKey[] = MODULE_ROWS.flatMap((r) => r.modules);

/** Modules without a stage (no row). */
export const UNSTAGED_MODULES = ALWAYS_ON_MODULES;
