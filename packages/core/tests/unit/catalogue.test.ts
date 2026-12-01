// The catalogue is transcribed by hand from docs/plans/architecture-permissions.md and seeded into the
// rights tables. These checks catch a slipped row or flag before it becomes somebody's access right.
import { describe, expect, it } from 'vitest';
import { CATALOGUE, MODULE_KEYS, PROFILES, PROTECTED_FIELDS, permissionByKey } from '../../src/platform/rights/catalogue';
import type { Profile } from '../../src/platform/rights/catalogue';

const INTERNAL_PROFILES_BELOW_SA: readonly Profile[] = ['LA', 'DH', 'EMP', 'AST'];

// Group-level keys belong to SA. The document shows one exception: support may open the system status
// screen (admin table, SUP column).
const GROUP_KEY_DEFAULTS_OUTSIDE_SA: Record<string, readonly Profile[]> = {
  'admin.system_status_view': ['SUP'],
};

describe('permission catalogue', () => {
  it('has the counts the document states: 212 keys, 39 sensitive', () => {
    expect(CATALOGUE).toHaveLength(212);
    expect(CATALOGUE.filter((permission) => permission.sensitive)).toHaveLength(39);
  });

  it('has unique keys', () => {
    const keys = CATALOGUE.map((permission) => permission.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('prefixes every key with its module', () => {
    const wrong = CATALOGUE.filter((permission) => !permission.key.startsWith(`${permission.module}.`));
    expect(wrong.map((permission) => permission.key)).toEqual([]);
  });

  it('has at least one key for every module, in MODULE_KEYS order', () => {
    const modulesInOrder = [...new Set(CATALOGUE.map((permission) => permission.module))];
    expect(modulesInOrder).toEqual([...MODULE_KEYS]);
  });

  it('finds a permission by key', () => {
    expect(permissionByKey('hr.salary_view')?.sensitive).toBe(true);
    expect(permissionByKey('hr.does_not_exist')).toBeUndefined();
  });

  it('only requires keys that exist', () => {
    const missing = CATALOGUE.flatMap((permission) =>
      permission.requires.filter((required) => !permissionByKey(required)).map((required) => `${permission.key} → ${required}`),
    );
    expect(missing).toEqual([]);
  });

  it('gives every default profile a record scope the key allows', () => {
    const wrong = CATALOGUE.flatMap((permission) =>
      PROFILES.filter((profile) => {
        const scope = permission.defaults[profile];
        return scope !== undefined && !permission.allowedRecordScopes.includes(scope);
      }).map((profile) => `${permission.key} ${profile}`),
    );
    expect(wrong).toEqual([]);
  });

  it('gives group-level keys to SA only, apart from the exception the document shows', () => {
    const outsideSa = Object.fromEntries(
      CATALOGUE.filter((permission) => permission.scopeKind === 'GROUP')
        .map((permission) => [permission.key, PROFILES.filter((profile) => profile !== 'SA' && permission.defaults[profile])] as const)
        .filter(([, profiles]) => profiles.length > 0),
    );
    expect(outsideSa).toEqual(GROUP_KEY_DEFAULTS_OUTSIDE_SA);
  });

  it('gives no sensitive key to an internal profile below SA', () => {
    const wrong = CATALOGUE.filter((permission) => permission.sensitive).flatMap((permission) =>
      INTERNAL_PROFILES_BELOW_SA.filter((profile) => permission.defaults[profile]).map((profile) => `${permission.key} ${profile}`),
    );
    expect(wrong).toEqual([]);
  });
});

describe('protected fields', () => {
  it('has the rows of §c less job ticket and job bike (step 3, decision 6): 20, with unique keys', () => {
    const keys = PROTECTED_FIELDS.map((field) => field.key);
    expect(keys).toHaveLength(20);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('only names reveal and edit permissions that exist', () => {
    const missing = PROTECTED_FIELDS.flatMap((field) =>
      [...(field.reveal.kind === 'PERMISSIONS' ? field.reveal.allOf : []), field.editPermissionKey]
        .filter((key): key is string => key !== null && !permissionByKey(key))
        .map((key) => `${field.key} → ${key}`),
    );
    expect(missing).toEqual([]);
  });

  it('a permission rule names at least one key, and only the audit rule has no category', () => {
    for (const field of PROTECTED_FIELDS) {
      if (field.reveal.kind === 'PERMISSIONS') expect(field.reveal.allOf.length, field.key).toBeGreaterThan(0);
      expect(field.category === null, field.key).toBe(field.reveal.kind === 'AS_AUDITED_FIELD');
    }
  });

  it('payroll amounts need the salary right as well, and MAX amounts the all-records scope', () => {
    const rule = (key: string) => PROTECTED_FIELDS.find((field) => field.key === key)?.reveal;
    expect(rule('payroll.line.amounts')).toEqual({ kind: 'PERMISSIONS', allOf: ['payroll.month_view', 'hr.salary_view'] });
    expect(rule('max.result.amounts')).toEqual({ kind: 'PERMISSIONS', allOf: ['max.view'], recordScope: 'ALL' });
  });
});
