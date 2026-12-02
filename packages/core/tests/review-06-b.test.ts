// Review 06, probes of file B (docs/reviews/2026-12-02-review-06-review-05-fixes.md, appendix): each probe
// states the correct behaviour and is marked as an expected failure until its fix (review 06 decision 7).
// M1b cannot be built (the seed removed the old right); the migration test of the fix round covers it.
// Review 06, temporary probes of file B (M1 to M4, E1 to E5, W1 to W4, C1, P1). Not product tests: each
// asserts the CORRECT behaviour, so it fails when the suspected defect exists. Each prints one observation
// line (PROBE_LOG=1) and checks a control first ("control ..."), so a failed set-up is not mistaken for the defect.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  announceUpload,
  assignRole as giveRole,
  buildAuthContext,
  clearGrantCache,
  createDepartment,
  createEmployee,
  createMasterValue,
  createPersonnelDocument,
  createTask,
  deactivateAccount,
  disconnectDb,
  getEmployee,
  grantRight,
  newId,
  setUnitDepartment,
  startRepresentation,
  uploadContent,
  type AnnounceInput,
  type CreateEmployeeInput,
} from '../src';
import { systemScope, withScope } from '../src/db/scope';
import { endRoleAssignment } from '../src/modules/access/granting.service';
import { signInWithPassword } from '../src/modules/auth/password.service';
import { authTx, endSession, startSession } from '../src/modules/auth/session.service';
import { changeBank, changeSalary, changeTerms } from '../src/modules/hr/conditions.service';
import { setExitDate } from '../src/modules/hr/employees.service';
import { deactivateNow, runLifecycleTick } from '../src/modules/hr/lifecycle.service';
import { fileCertificate } from '../src/modules/hr/personnel.service';
import { endRepresentation, runRepresentationTick, takeOverTask } from '../src/modules/hr/representation.service';
import { setWorkingTimeModelValues } from '../src/modules/hr/working-time.service';
import { SYSTEM_ACTOR } from '../src/platform/actor';
import { berlinDate } from '../src/platform/dates';
import { stopSenderBoss } from '../src/platform/jobs';
import { changeNotificationSettings, savePushSubscription } from '../src/platform/notifications/preferences.service';
import { sentPushes } from '../src/platform/notifications/push-transport';
import { sendDuePushes } from '../src/platform/notifications/send.service';
import { HR_SETTINGS, NOTIFICATION_SETTINGS } from '../src/platform/settings/catalogue';
import { getSetting, setSetting } from '../src/platform/settings/settings.service';
import { assertTestDatabase, deliverNotifications, ownerPool, ownerQuery, scanUploads } from '../src/testing';
import {
  assignRole,
  atTheSameMoment,
  createUnit,
  createUser,
  createUserWithPassword,
  dayFromToday,
  functionValues,
  system,
} from './helpers';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const pool = ownerPool();
const as = (userId: string, now?: Date) => buildAuthContext(userId, now ? { now } : {});
const code = (error: unknown) => {
  if (error instanceof AppError) {
    const details = error.details?.map((d) => `${d.field}.${d.code}`).join(',');
    return details ? `${error.code}:${details}` : error.code;
  }
  const e = error as { name?: string; code?: string; message?: string };
  const db = e.message?.match(/Code: `(\w+)`. Message: `([^`]*)`/);
  const last =
    (e.message ?? String(error))
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .pop() ?? '';
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : last.slice(0, 160)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const pdf = (seed: string) => Buffer.from(`%PDF-1.7\n% ${seed} ${newId()}\n%%EOF\n`);
const fresh = { stepUpAt: new Date() };
const tag = Date.now().toString(36).slice(-5);
const today = () => berlinDate(new Date());
const day = dayFromToday;
const client = { ip: '127.0.0.1', userAgent: 'Mozilla/5.0 probe r6b' };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const noonOf = (d: string) => new Date(`${d}T12:00:00Z`);
const keys = { p256dh: 'BPublicKeyOfTheDevice', auth: 'authSecret' };
const endpoint = () => `https://fcm.googleapis.com/fcm/send/${newId()}`;

/** A plain connection as the owner, without any scope (M1, M3). Never printed. */
const REVIEW_06_SQL = readFileSync(
  resolve(import.meta.dirname, '../prisma/migrations/20261203090000_review_06_fixes/migration.sql'),
  'utf8',
);
async function plainOwner<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: assertTestDatabase(process.env.DATABASE_OWNER_URL, 'DATABASE_OWNER_URL') });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}
// Asked as the app role (as atTheSameMoment does): pg_stat_activity shows the wait of another role's session only to a superuser.
const waitingOnLocks = async () =>
  (
    await system(
      (tx) =>
        tx.$queryRaw<
          { n: number }[]
        >`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    )
  )[0]?.n ?? 0;

let unitA: string; // ZYA
let unitB: string; // ZYB
let unitC: string; // ZYC
let depA: string;
let depB: string;
let depC: string;
let functionId: string;
let superAdmin: string;
let directorA: string;
let empRoleId: string;
let model: string;
const types: Record<string, string> = {};
let counter = 0;
const sa = (now?: Date) => as(superAdmin, now);
const person = (overrides: Partial<CreateEmployeeInput> = {}): CreateEmployeeInput => ({
  employeeNumber: `ZY6-${tag}-${(counter += 1)}`,
  firstName: 'Probe',
  lastName: `Sechs B ${counter}`,
  email: `zy6-${newId()}@example.test`,
  phone: '+49 331 555 9601',
  entryDate: day(-200),
  unitId: unitA,
  unitDepartmentId: depA,
  functionValueId: functionId,
  ...overrides,
});
let depCounter = 0;
async function department(unitId: string): Promise<string> {
  depCounter += 1;
  const made = await createDepartment(await sa(), newId(), {
    code: `Y${depCounter}${tag}`.toUpperCase().slice(0, 10),
    name: `Abteilung Y${depCounter} ${tag}`,
  });
  const row = await setUnitDepartment(await sa(), unitId, made.id, true);
  const unitDepartmentId = row.inUnit?.unitDepartmentId;
  if (!unitDepartmentId) throw new Error('setup: department not switched on');
  return unitDepartmentId;
}
async function link(userId: string, employeeId: string) {
  await system((tx) => tx.user.update({ where: { id: userId }, data: { employeeId } }));
  clearGrantCache();
}
async function grant(userId: string, key: string, unitId: string) {
  await grantRight(await sa(), fresh, userId, newId(), {
    permissionKey: key,
    effect: 'GRANT',
    scopeType: 'UNIT',
    scopeUnitId: unitId,
    recordScope: 'ALL',
    validTo: day(20),
    reason: 'Review 06 probe',
  });
  clearGrantCache();
}
async function employeeWithAccount(overrides: Partial<CreateEmployeeInput>, roles: [string, string][]) {
  const made = await createEmployee(await sa(), newId(), person(overrides));
  const userId = await createUser();
  for (const [role, unitId] of roles) await assignRole(userId, role, unitId);
  await link(userId, made.id);
  return { id: made.id, userId };
}
const holdsIn = async (userId: string, key: string, unitId: string) => {
  const info = (await as(userId)).grants.units.get(unitId)?.get(key);
  return info ? `yes(${info.scopes.join('/')})` : 'no';
};
const employeeVersion = async (id: string) =>
  (await system((tx) => tx.employee.findUniqueOrThrow({ where: { id }, select: { version: true } }))).version;
const accountStatus = async (id: string) =>
  (await system((tx) => tx.user.findUniqueOrThrow({ where: { id }, select: { status: true } }))).status;
async function runningRoles(userId: string) {
  const rows = await system((tx) =>
    tx.roleAssignment.findMany({
      where: { userId },
      select: { scopeUnitId: true, endedAt: true, validTo: true, role: { select: { key: true } } },
    }),
  );
  const where = (u: string | null) => (u === unitA ? 'A' : u === unitB ? 'B' : u === unitC ? 'C' : (u ?? 'group'));
  return (
    rows
      .filter((r) => (r.endedAt === null || r.endedAt > new Date()) && (r.validTo === null || r.validTo > new Date()))
      .map((r) => `${r.role.key}@${where(r.scopeUnitId)}`)
      .sort()
      .join(',') || 'none'
  );
}
const repRow = (id: string) =>
  system((tx) =>
    tx.representation.findUnique({ where: { id }, select: { status: true, endReason: true, version: true, substituteUserId: true } }),
  );
async function represent(employeeId: string, substituteUserId: string, days = 30) {
  const id = newId();
  const result = await answer(
    startRepresentation(await sa(), id, {
      employeeId,
      substituteUserId,
      startsAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + days * 86_400_000).toISOString(),
    }),
  );
  clearGrantCache();
  return { id, result };
}
async function endIfRunning(id: string) {
  const row = await repRow(id);
  if (row && (row.status === 'ACTIVE' || row.status === 'SCHEDULED'))
    await answer(endRepresentation(await sa(), id, { version: row.version }));
}
async function put(userId: string, target: AnnounceInput['target'], bytes: Buffer, fileName: string, extra: Partial<AnnounceInput> = {}) {
  const ctx = await as(userId);
  const id = newId();
  const announced = await announceUpload(ctx, id, {
    fileName,
    sizeBytes: bytes.length,
    sha256: sha(bytes),
    target,
    onDuplicate: 'new',
    ...extra,
  });
  if (announced.status !== 'ready') throw new Error(`setup: upload ${fileName} answered ${announced.status}`);
  return uploadContent(ctx, id, bytes);
}
const session = (userId: string, extra: { deviceKey?: string; previousSessionToken?: string } = {}) =>
  authTx((tx) => startSession(tx, { user: { id: userId, kind: 'INTERNAL' }, method: 'PASSWORD', client, ...extra }));
/** An IBAN with correct check digits (ISO 13616). */
function ibanFor(country: string, bban: string): string {
  const digits = `${bban}${country}00`.replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
  let rest = 0;
  for (const digit of digits) rest = (rest * 10 + Number(digit)) % 97;
  return `${country}${String(98 - rest).padStart(2, '0')}${bban}`;
}
const iban = (n: number) => ibanFor('DE', `37040044${String(n).padStart(10, '0')}`);
const deactivationDelay = () => withScope(systemScope('probe'), (tx) => getSetting(tx, HR_SETTINGS.deactivationDelayDays));

beforeAll(async () => {
  functionId = (await functionValues(['Rezeption'])).Rezeption as string;
  unitA = await createUnit('ZYA');
  unitB = await createUnit('ZYB');
  unitC = await createUnit('ZYC');
  const central = await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }));
  if (!central) await createUnit('ZYZ', 'CENTRAL');
  superAdmin = await createUser();
  await assignRole(superAdmin, 'SA');
  directorA = await createUser();
  await assignRole(directorA, 'LA', unitA);
  clearGrantCache();
  depA = await department(unitA);
  depB = await department(unitB);
  depC = await department(unitC);
  empRoleId = (await system((tx) => tx.role.findUniqueOrThrow({ where: { key: 'EMP' }, select: { id: true } }))).id;
  model = (await createMasterValue(await sa(), newId(), { listKey: 'working-time-model', label: `Probemodell ${tag}` })).id;
  await setWorkingTimeModelValues(await sa(), model, { weeklyMinutes: 2400, workdaysPerWeek: 5, defaultAnnualLeaveDays: 26, version: 0 });
  const rows = await system((tx) =>
    tx.masterValue.findMany({
      where: { listKey: 'document-type', unitId: null, documentType: { personnel: true } },
      select: { id: true, code: true },
    }),
  );
  for (const row of rows) types[row.code] = row.id;
  if (!types['personalunterlage-sonstige']) throw new Error('setup: personnel types missing');
});
beforeEach(() => {
  clearGrantCache();
  sentPushes.length = 0;
});
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

// ── M1 ───────────────────────────────────────────────────────────────────

describe('M1 data migrations under forced row-level security without the system scope', () => {
  it('M1a the validity dates of file versions (20261202130000_review_05_version_dates)', async () => {
    const validity = await system((tx) =>
      tx.documentType.findFirst({
        where: { personnel: true, validityDateMode: { not: 'NONE' }, sensitivity: 'NORMAL', value: { unitId: null } },
        select: { valueId: true },
      }),
    );
    if (!validity) throw new Error('setup: no personnel type with a validity date');
    const employee = await createEmployee(await sa(), newId(), person());
    const docId = newId();
    await createPersonnelDocument(await sa(), employee.id, docId, { documentTypeId: validity.valueId, visibility: 'EMPLOYEE_VISIBLE' });
    const file = await put(
      superAdmin,
      { recordType: 'PersonnelDocument', recordId: docId, purpose: 'file' },
      pdf('m1a'),
      `M1a-${tag}.pdf`,
      {
        documentTypeId: validity.valueId,
        validUntil: day(30),
      },
    );
    await scanUploads();
    const [row] = await ownerQuery<{ file_until: string | null; version_id: string | null; version_until: string | null }>(
      pool,
      `SELECT f.valid_until::text AS file_until, f.current_version_id AS version_id, v.valid_until::text AS version_until
         FROM files f LEFT JOIN file_versions v ON v.id = f.current_version_id WHERE f.id = $1`,
      [file.id],
    );
    if (!row?.file_until || !row.version_id) throw new Error(`setup: file row ${JSON.stringify(row)}`);
    const migration = `UPDATE file_versions v SET valid_until = f.valid_until FROM files f WHERE f.current_version_id = v.id AND f.valid_until IS NOT NULL AND v.file_id = $1`;
    try {
      // Looks like a row from before the migration.
      await ownerQuery(pool, `UPDATE file_versions SET valid_until = NULL WHERE id = $1`, [row.version_id]);
      const result = await plainOwner(async (c) => {
        const role = (
          await c.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
            `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
          )
        ).rows[0];
        await c.query('BEGIN');
        await c.query(`SET LOCAL statement_timeout = '10s'`);
        const scope = (await c.query<{ s: string | null }>(`SELECT current_setting('app.scope', true) AS s`)).rows[0]?.s ?? null;
        // Review 06 fixes, part 4 (a change by the plan's fix, named in its status block): the deploy runs the
        // migration that repeats the statement in the system scope; it must reach the row on its own.
        await c.query(REVIEW_06_SQL);
        // Read back in the system scope (the migration resets the scope at its end).
        await c.query(`SELECT set_config('app.scope', 'system', true)`);
        const plain = await c.query(`SELECT 1 FROM file_versions WHERE id = $1 AND valid_until::text = $2`, [
          row.version_id,
          row.file_until,
        ]);
        await c.query('ROLLBACK');
        await c.query('BEGIN');
        await c.query(`SET LOCAL statement_timeout = '10s'`);
        await c.query(`SELECT set_config('app.scope', 'system', true)`);
        const scoped = await c.query(migration, [file.id]);
        const after =
          (await c.query<{ u: string | null }>(`SELECT valid_until::text AS u FROM file_versions WHERE id = $1`, [row.version_id])).rows[0]
            ?.u ?? null;
        await c.query('ROLLBACK');
        return { role, scope, plain: plain.rowCount, scoped: scoped.rowCount, after };
      });
      const obs = `owner rolsuper=${result.role?.rolsuper} rolbypassrls=${result.role?.rolbypassrls} app.scope on the plain connection=${JSON.stringify(result.scope)} | control with system scope: rowCount=${result.scoped} version.valid_until=${result.after} (file ${row.file_until}) | migration UPDATE without scope: rowCount=${result.plain}`;
      out(`M1a ${obs}`);
      expect(result.scoped === 1 && result.after === row.file_until, `control ${obs}`).toBe(true);
      expect(result.plain, `M1a ${obs}`).toBe(1);
    } finally {
      await ownerQuery(pool, `UPDATE file_versions SET valid_until = $2::date WHERE id = $1`, [row.version_id, row.version_until]);
    }
  });

  it("M1b a hotel's exception on the old apartments key (20261202090000_review_05_access)", async (context) => {
    const [exists] = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM permissions WHERE key = 'technology.apartments_manage'`,
    );
    const [newKey] = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM permissions WHERE key = 'admin.locations_manage'`,
    );
    // A row of the same table under another key, to show what the plain owner connection sees of it.
    const proxyId = newId();
    await ownerQuery(
      pool,
      `INSERT INTO role_unit_permissions (id, role_id, unit_id, permission_key, effect, record_scope, reason, set_by_id)
       VALUES ($1, $2, $3, 'admin.locations_manage', 'GRANT', 'ALL', 'Review 06 probe M1b', $4)`,
      [proxyId, empRoleId, unitA, superAdmin],
    );
    let obs = '';
    try {
      const seen = await plainOwner(async (c) => {
        await c.query('BEGIN');
        await c.query(`SET LOCAL statement_timeout = '10s'`);
        const plain = await c.query(`UPDATE role_unit_permissions SET reason = reason WHERE id = $1`, [proxyId]);
        await c.query('ROLLBACK');
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.scope', 'system', true)`);
        const scoped = await c.query(`UPDATE role_unit_permissions SET reason = reason WHERE id = $1`, [proxyId]);
        await c.query('ROLLBACK');
        return { plain: plain.rowCount, scoped: scoped.rowCount };
      });
      obs = `permission technology.apartments_manage rows=${exists?.n} admin.locations_manage rows=${newKey?.n} | proxy (a row of role_unit_permissions under admin.locations_manage, an UPDATE limited to it): with system scope rowCount=${seen.scoped}, without scope rowCount=${seen.plain}`;
    } finally {
      await ownerQuery(pool, `DELETE FROM role_unit_permissions WHERE id = $1`, [proxyId]);
    }
    if (!exists?.n) {
      out(`M1b NOT BUILT: the seed removed technology.apartments_manage, so no row can carry it (foreign key). ${obs}`);
      context.skip();
      return;
    }
    const rowId = newId();
    await ownerQuery(
      pool,
      `INSERT INTO role_unit_permissions (id, role_id, unit_id, permission_key, effect, record_scope, reason, set_by_id)
       VALUES ($1, $2, $3, 'technology.apartments_manage', 'GRANT', 'ALL', 'Review 06 probe M1b', $4)`,
      [rowId, empRoleId, unitB, superAdmin],
    );
    try {
      const counts = await plainOwner(async (c) => {
        await c.query('BEGIN');
        const plain = await c.query(
          `UPDATE role_unit_permissions SET permission_key = 'admin.locations_manage' WHERE permission_key = 'technology.apartments_manage' AND id = $1`,
          [rowId],
        );
        await c.query('ROLLBACK');
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.scope', 'system', true)`);
        const scoped = await c.query(
          `UPDATE role_unit_permissions SET permission_key = 'admin.locations_manage' WHERE permission_key = 'technology.apartments_manage' AND id = $1`,
          [rowId],
        );
        await c.query('ROLLBACK');
        return { plain: plain.rowCount, scoped: scoped.rowCount };
      });
      obs = `${obs} | migration UPDATE: with system scope rowCount=${counts.scoped}, without scope rowCount=${counts.plain}`;
      out(`M1b ${obs}`);
      expect(counts.scoped, `control ${obs}`).toBe(1);
      expect(counts.plain, `M1b ${obs}`).toBe(1);
    } finally {
      await ownerQuery(pool, `DELETE FROM role_unit_permissions WHERE id = $1`, [rowId]);
    }
  });
});

// ── M2 ───────────────────────────────────────────────────────────────────

describe('M2 the apartments migration twins a module-wide technology grant', () => {
  it('M2 a technology grant for OWN records becomes admin.locations_manage with ALL', async () => {
    const t = await createUser();
    await assignRole(t, 'EMP', unitA);
    clearGrantCache();
    const originalId = newId();
    const made: string[] = [originalId];
    await ownerQuery(
      pool,
      `INSERT INTO permission_overrides (id, user_id, permission_key, module, effect, record_scope, scope_type, scope_unit_id, valid_from, valid_to, reason, granted_by_id, source)
       VALUES ($1, $2, NULL, 'technology', 'GRANT', 'OWN', 'UNIT', $3, now() - interval '1 minute', now() + interval '20 days', 'Review 06 probe M2', $4, 'MANUAL')`,
      [originalId, t, unitA, superAdmin],
    );
    try {
      await system((tx) => tx.user.update({ where: { id: t }, data: { rightsVersion: { increment: 1 } } }));
      clearGrantCache();
      const before = await holdsIn(t, 'admin.locations_manage', unitA);
      const ownKey = await holdsIn(t, 'technology.view', unitA);
      const twins = await ownerQuery<{ id: string; record_scope: string | null }>(
        pool,
        `INSERT INTO permission_overrides (
           id, user_id, permission_key, module, effect, record_scope, scope_type, scope_unit_id, scope_unit_group_id,
           subject_employee_id, valid_from, valid_to, reason, granted_by_id, source, source_id)
         SELECT gen_random_uuid(), o.user_id, 'admin.locations_manage', NULL, o.effect,
                CASE WHEN o.effect = 'GRANT' THEN 'ALL'::record_scope END,
                o.scope_type, o.scope_unit_id, o.scope_unit_group_id, NULL, o.valid_from, o.valid_to,
                trim(coalesce(o.reason, '') || ' (review 05: carried over)'), o.granted_by_id, o.source, o.source_id
           FROM permission_overrides o
          WHERE o.module = 'technology' AND o.permission_key IS NULL AND o.revoked_at IS NULL AND o.subject_employee_id IS NULL
            AND (o.valid_to IS NULL OR o.valid_to > now())
            AND o.user_id = $1
            AND NOT EXISTS (
              SELECT 1 FROM permission_overrides t
               WHERE t.user_id = o.user_id AND t.permission_key = 'admin.locations_manage' AND t.effect = o.effect
                 AND t.scope_type = o.scope_type AND t.scope_unit_id IS NOT DISTINCT FROM o.scope_unit_id
                 AND t.scope_unit_group_id IS NOT DISTINCT FROM o.scope_unit_group_id AND t.revoked_at IS NULL)
         RETURNING id, record_scope::text`,
        [t],
      );
      made.push(...twins.map((r) => r.id));
      // Review 06 fixes, part 4 (a change by the plan's fix): the review 06 migration takes such a twin back.
      await plainOwner(async (c) => {
        await c.query(REVIEW_06_SQL);
      });
      await system((tx) => tx.user.update({ where: { id: t }, data: { rightsVersion: { increment: 1 } } }));
      clearGrantCache();
      const after = await holdsIn(t, 'admin.locations_manage', unitA);
      const obs = `module-wide technology GRANT OWN in A: T holds technology key with OWN=${ownKey}; control admin.locations_manage before=${before} | migration INSERT made ${twins.length} twin(s) record_scope=${twins.map((r) => r.record_scope).join(',')} | T holds admin.locations_manage in A after=${after}`;
      out(`M2 ${obs}`);
      expect(before, `control ${obs}`).toBe('no');
      expect(after, `M2 ${obs}`).toBe('no');
    } finally {
      await ownerQuery(pool, `DELETE FROM permission_overrides WHERE id = ANY($1::uuid[]) AND user_id = $2`, [made, t]);
      clearGrantCache();
    }
  });
});

// ── M3 ───────────────────────────────────────────────────────────────────

describe('M3 sign-in and a change of the person’s sessions take their locks in opposite order', () => {
  it('M3 a sign-in that ends the earlier session meets "lockPerson, then the sessions"', async () => {
    const password = 'correct horse battery r6b';
    // Control: the same sign-in without a held person.
    const c = await createUserWithPassword(password);
    const c1 = await signInWithPassword({ email: c.email, password, client });
    const control = await answer(
      signInWithPassword({ email: c.email, password, client, deviceKey: c1.deviceKey, previousSessionToken: c1.sessionToken }),
    );

    const u = await createUserWithPassword(password);
    const s = await signInWithPassword({ email: u.email, password, client });
    let signIn = 'not started';
    let ownerSide = 'not run';
    let waited = false;
    await plainOwner(async (holder) => {
      try {
        await holder.query('BEGIN');
        await holder.query(`SET LOCAL statement_timeout = '20s'`);
        await holder.query(`SELECT set_config('app.scope', 'system', true)`);
        // Stands for a request that took lockPerson (changePassword, endSessionsOf).
        await holder.query(`SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE`, [u.id]);
        const pending = answer(
          signInWithPassword({ email: u.email, password, client, deviceKey: s.deviceKey, previousSessionToken: s.sessionToken }),
        );
        for (let tries = 0; tries < 500 && !waited; tries += 1) {
          if ((await waitingOnLocks()) >= 1) waited = true;
          else await pause(10);
        }
        // Stands for endSessionsOf after lockPerson.
        ownerSide = await holder
          .query(`UPDATE sessions SET ended_at = now(), end_reason = 'ENDED_BY_ADMIN' WHERE id = $1`, [s.sessionId])
          .then(
            (r) => `ok rowCount=${r.rowCount}`,
            (e: { code?: string; message?: string }) => `db-error ${e.code} ${e.message?.slice(0, 120)}`,
          );
        await holder.query(ownerSide.startsWith('ok') ? 'COMMIT' : 'ROLLBACK').catch(() => undefined);
        signIn = await pending;
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined);
      }
    });
    const obs = `control sign-in (no held person)=${control} | sign-in waited on a lock=${waited}; owner side (users locked, then UPDATE sessions)=${ownerSide}; sign-in=${signIn}`;
    out(`M3 ${obs}`);
    expect(control === 'ok' && waited, `control ${obs}`).toBe(true);
    expect({ signIn: signIn.startsWith('non-app-error'), owner: ownerSide.startsWith('db-error') }, `M3 ${obs}`).toEqual({
      signIn: false,
      owner: false,
    });
  });
});

// ── M4 ───────────────────────────────────────────────────────────────────

describe('M4 a waiting message whose access check fails unexpectedly', () => {
  it('M4 a bundled push whose task read throws a non-AppError is sent anyway', async () => {
    const anna = await createUser();
    await assignRole(anna, 'EMP', unitA);
    const ben = await createUser();
    await assignRole(ben, 'EMP', unitA);
    clearGrantCache();
    await changeNotificationSettings(await as(anna), { pushMode: 'BUNDLED' });
    const s = await session(anna);
    await savePushSubscription(await as(anna), s.sessionId, newId(), { endpoint: endpoint(), ...keys });
    const task = async (title: string) =>
      createTask(await as(directorA), newId(), { unitId: unitA, title, description: null, assigneeUserId: anna, dueOn: day(3) });
    const kept = await task(`M4 bleibt ${tag}`);
    const lost = await task(`M4 geht ${tag}`);
    const broken = await task(`M4 kaputt ${tag}`);
    await deliverNotifications();
    const rowsOf = () =>
      ownerQuery<{ state: string; last_error: string | null; entity_id: string; due_at: Date }>(
        pool,
        `SELECT d.state::text AS state, d.last_error, n.entity_id::text AS entity_id, d.due_at
           FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id
          WHERE d.user_id = $1 AND d.channel = 'PUSH'`,
        [anna],
      );
    const before = await rowsOf();
    const held = before.every((r) => r.state === 'QUEUED_BUNDLE' || r.state === 'HELD_QUIET_HOURS') && before.length === 3;
    if (!held) throw new Error(`setup: deliveries ${JSON.stringify(before.map((r) => r.state))}`);
    // Lost: the task goes to someone else before the slot (an AppError for anna: NOT_FOUND).
    await ownerQuery(pool, `UPDATE tasks SET assignee_user_id = $2 WHERE id = $1`, [lost.id, ben]);
    // Broken: reading this one task raises a plain database error (a restrictive policy, removed below).
    const fn = `zzr6_m4_${tag}`;
    await pool.query(`
      CREATE FUNCTION ${fn}(t uuid) RETURNS boolean LANGUAGE plpgsql AS $$
      BEGIN
        IF t = '${broken.id}'::uuid THEN RAISE EXCEPTION 'zzr6 probe: the read of this task fails'; END IF;
        RETURN true;
      END $$;
      GRANT EXECUTE ON FUNCTION ${fn}(uuid) TO PUBLIC;
      CREATE POLICY ${fn} ON tasks AS RESTRICTIVE FOR SELECT USING (${fn}(id));`);
    let result = '';
    try {
      const slot = new Date(Math.max(Date.now(), ...before.map((r) => new Date(r.due_at).getTime())) + 1000);
      result = JSON.stringify(await sendDuePushes({ userId: anna, now: slot }));
    } finally {
      await pool.query(`DROP POLICY ${fn} ON tasks; DROP FUNCTION ${fn}(uuid);`);
    }
    const after = await rowsOf();
    const stateOf = (id: string) => {
      const r = after.find((row) => row.entity_id === id);
      return r ? `${r.state}${r.last_error ? `(${r.last_error})` : ''}` : 'none';
    };
    const obs = `deliveries before=${before.map((r) => r.state).join(',')} sendDuePushes=${result} pushes=${sentPushes.length} body=${JSON.stringify(sentPushes.map((p) => p.message.body))} | control kept=${stateOf(kept.id)} lost=${stateOf(lost.id)} | broken (read throws)=${stateOf(broken.id)}`;
    out(`M4 ${obs}`);
    expect(stateOf(kept.id).startsWith('SENT') && stateOf(lost.id).startsWith('SKIPPED'), `control ${obs}`).toBe(true);
    expect(stateOf(broken.id).startsWith('SENT'), `M4 ${obs}`).toBe(false);
  });
});

// ── E1 ───────────────────────────────────────────────────────────────────

describe('E1 the exit date and hand-given rights beyond the director’s hotel', () => {
  it('E1 a director of A sets a future exit for a person who holds a right given by hand in B', async () => {
    const director = await createUser();
    await assignRole(director, 'LA', unitA);
    clearGrantCache();
    await grant(director, 'admin.users_manage', unitA);
    const plain = await employeeWithAccount({}, [['EMP', unitA]]);
    const p = await employeeWithAccount({}, [['EMP', unitA]]);
    await grant(p.userId, 'hr.employee_view', unitB);
    const delay = await deactivationDelay();
    const controlDeactivate = await answer(deactivateAccount(await as(director), p.userId, { reason: 'Review 06 probe' }));
    const controlPlain = await answer(
      setExitDate(await as(director), plain.id, { version: await employeeVersion(plain.id), exitDate: day(2) }),
    );
    const set = await answer(setExitDate(await as(director), p.id, { version: await employeeVersion(p.id), exitDate: day(2) }));
    let tick = 'not run';
    if (set === 'ok') {
      try {
        tick = JSON.stringify(await runLifecycleTick(noonOf(day(2 + delay))));
      } catch (error) {
        tick = `threw ${code(error)}`;
      }
    }
    const status = await accountStatus(p.userId);
    const obs = `delay=${delay} control deactivateAccount(director of A with users_manage, P)=${controlDeactivate} setExitDate(director, plain EMP of A, +2)=${controlPlain} | setExitDate(director, P with a right in B, +2)=${set} tick at exit+delay=${tick} P account after=${status} P holds in B=${status === 'ACTIVE' ? await holdsIn(p.userId, 'hr.employee_view', unitB) : 'account not active'}`;
    out(`E1 ${obs}`);
    expect(controlDeactivate !== 'ok' && controlPlain === 'ok', `control ${obs}`).toBe(true);
    expect(set, `E1 ${obs}`).not.toBe('ok');
  });
});

// ── E2 ───────────────────────────────────────────────────────────────────

describe('E2 a leaver whose account stays active keeps rights given by hand in the hotel left', () => {
  it('E2 hr.employee_view given by hand in A survives the exit from A', async () => {
    const p = await employeeWithAccount({}, [
      ['EMP', unitA],
      ['EMP', unitC],
    ]);
    await grant(p.userId, 'hr.employee_view', unitA);
    const before = await holdsIn(p.userId, 'hr.employee_view', unitA);
    const set = await answer(
      setExitDate(await sa(), p.id, { version: await employeeVersion(p.id), exitDate: day(-40), reason: 'Review 06 probe' }),
    );
    if (set !== 'ok') throw new Error(`setup: exit ${set}`);
    const tick = JSON.stringify(await runLifecycleTick());
    clearGrantCache();
    const status = (await getEmployee(await sa(), p.id)).status;
    const account = await accountStatus(p.userId);
    const roles = await runningRoles(p.userId);
    const after = account === 'ACTIVE' ? await holdsIn(p.userId, 'hr.employee_view', unitA) : 'account not active';
    const rightsInA = account === 'ACTIVE' ? [...((await as(p.userId)).grants.units.get(unitA)?.keys() ?? [])].sort().join(',') : '-';
    const obs = `before: holds hr.employee_view in A=${before} | tick=${tick} employee=${status} account=${account} running roles=${roles} | holds hr.employee_view in A after=${after} all keys in A after=[${rightsInA}]`;
    out(`E2 ${obs}`);
    expect(status === 'DEACTIVATED' && !roles.includes('@A') && account === 'ACTIVE', `control ${obs}`).toBe(true);
    expect(rightsInA, `E2 ${obs}`).toBe('');
  });
});

// ── E3 ───────────────────────────────────────────────────────────────────

describe('E3 a director reaches "deactivate now" by setting the exit a day short of the delay', () => {
  it('E3 D1 sets D2’s exit to today minus delay plus one', async () => {
    const d1 = await employeeWithAccount({}, [['LA', unitA]]);
    const d2 = await employeeWithAccount({}, [['LA', unitA]]);
    const delay = await deactivationDelay();
    const d1Holds = `D1 holds offboarding_manage=${await holdsIn(d1.userId, 'hr.offboarding_manage', unitA)} users_manage=${await holdsIn(d1.userId, 'admin.users_manage', unitA)}`;
    const now1 = await answer(
      deactivateNow(await as(d1.userId), d2.id, { version: await employeeVersion(d2.id), reason: 'Review 06 probe' }),
    );
    const pastFull = await answer(
      setExitDate(await as(d1.userId), d2.id, { version: await employeeVersion(d2.id), exitDate: day(-delay), reason: 'Review 06 probe' }),
    );
    const exit = day(-delay + 1);
    const set = await answer(
      setExitDate(await as(d1.userId), d2.id, { version: await employeeVersion(d2.id), exitDate: exit, reason: 'Review 06 probe' }),
    );
    let tick = 'not run';
    if (set === 'ok') {
      try {
        tick = JSON.stringify(await runLifecycleTick(new Date(Date.now() + 86_400_000)));
      } catch (error) {
        tick = `threw ${code(error)}`;
      }
    }
    const employee = (await getEmployee(await sa(), d2.id)).status;
    const account = await accountStatus(d2.userId);
    const obs = `delay=${delay} ${d1Holds} | control deactivateNow(D1, D2)=${now1} setExitDate(D1, D2, today-${delay})=${pastFull} | setExitDate(D1, D2, ${exit} = today-${delay}+1)=${set} deactivation day=${day(1)} tick(tomorrow)=${tick} D2 employee=${employee} account=${account}`;
    out(`E3 ${obs}`);
    expect(now1 !== 'ok' && pastFull !== 'ok', `control ${obs}`).toBe(true);
    expect(set !== 'ok' || account === 'ACTIVE', `E3 ${obs}`).toBe(true);
  });
});

// ── E4 ───────────────────────────────────────────────────────────────────

describe('E4 working conditions or a salary under the id of another hotel’s row', () => {
  it('E4 changeTerms and changeSalary with the ids of rows of an employee of B', async () => {
    for (const key of ['hr.salary_view', 'hr.salary_edit', 'hr.bank_view', 'hr.bank_edit']) await grant(directorA, key, unitA);
    const inB = await createEmployee(await sa(), newId(), person({ unitId: unitB, unitDepartmentId: depB }));
    const inA = await createEmployee(await sa(), newId(), person());
    const termsX = newId();
    const salaryY = newId();
    const bankZ = newId();
    const base = { workingTimeModelId: model, jobTicket: false, jobBike: false };
    await changeTerms(await sa(), inB.id, termsX, { ...base, effectiveFrom: inB.entryDate ?? day(-200) });
    await changeSalary(await sa(), inB.id, salaryY, { effectiveFrom: day(-200), monthlyGrossCents: 300_000 });
    await changeBank(await sa(), inB.id, bankZ, { accountHolder: 'Probe B', iban: iban(1) });
    const controlOwn = await answer(changeTerms(await as(directorA), inA.id, newId(), { ...base, effectiveFrom: day(-200) }));
    const controlBank = await answer(changeBank(await as(directorA), inA.id, bankZ, { accountHolder: 'Probe A', iban: iban(2) }));
    const terms = await answer(changeTerms(await as(directorA), inA.id, termsX, { ...base, effectiveFrom: day(1) }));
    const salary = await answer(
      changeSalary(await as(directorA), inA.id, salaryY, { effectiveFrom: day(-200), monthlyGrossCents: 310_000 }),
    );
    const obs = `control changeTerms(LA of A, own employee, new id)=${controlOwn} changeBank(LA of A, B's bank id)=${controlBank} | changeTerms(B's terms id)=${terms} changeSalary(B's salary id)=${salary}`;
    out(`E4 ${obs}`);
    expect(controlOwn === 'ok' && controlBank === 'NOT_FOUND', `control ${obs}`).toBe(true);
    expect({ terms, salary }, `E4 ${obs}`).toEqual({ terms: 'NOT_FOUND', salary: 'NOT_FOUND' });
  });
});

// ── E5 ───────────────────────────────────────────────────────────────────

describe('E5 bank details: an office row entered earlier for a later day', () => {
  it('E5 Y from +20 entered first, X from +10 entered second', async () => {
    const shown = async (employeeId: string, offset: number) => {
      const at = offset === 0 ? new Date() : noonOf(day(offset));
      const bank = (await getEmployee(await sa(at), employeeId)).bank;
      return bank
        ? `${bank.last4 || '-'} from ${bank.effectiveFrom || '-'}${bank.planned ? ` planned ${bank.planned.last4} from ${bank.planned.effectiveFrom}` : ''}`
        : 'none';
    };
    // Control: one row planned for +10 counts from its day.
    const c = await createEmployee(await sa(), newId(), person());
    await changeBank(await sa(), c.id, newId(), { accountHolder: 'Probe', iban: iban(10), effectiveFrom: today() });
    await changeBank(await sa(), c.id, newId(), { accountHolder: 'Probe', iban: iban(11), effectiveFrom: day(10) });
    const control = { d0: await shown(c.id, 0), d15: await shown(c.id, 15) };
    const z = iban(20).slice(-4);
    const y = iban(21).slice(-4);
    const x = iban(22).slice(-4);
    const e = await createEmployee(await sa(), newId(), person());
    await changeBank(await sa(), e.id, newId(), { accountHolder: 'Probe', iban: iban(20), effectiveFrom: today() });
    await changeBank(await sa(), e.id, newId(), { accountHolder: 'Probe', iban: iban(21), effectiveFrom: day(20) });
    await pause(5);
    await changeBank(await sa(), e.id, newId(), { accountHolder: 'Probe', iban: iban(22), effectiveFrom: day(10) });
    const seen = { d0: await shown(e.id, 0), d15: await shown(e.id, 15), d25: await shown(e.id, 25) };
    const obs = `control (Z today, then W from +10): today=${control.d0} +15=${control.d15} | Z=${z} today, Y=${y} from +20 entered first, X=${x} from +10 entered second: today=${seen.d0} | +15=${seen.d15} | +25=${seen.d25}`;
    out(`E5 ${obs}`);
    expect(control.d15.startsWith(iban(11).slice(-4)) && control.d0.includes(`planned ${iban(11).slice(-4)}`), `control ${obs}`).toBe(true);
    expect(seen.d25.startsWith(y), `E5 ${obs}`).toBe(true);
  });
});

// ── W1 ───────────────────────────────────────────────────────────────────

describe('W1 a planned role end counts as already over', () => {
  it('W1 the substitute’s only role in A ends in 45 days', async () => {
    const made: string[] = [];
    try {
      // Control: an immediate end of the substitute's role ends the representation (F-10).
      const p2 = await employeeWithAccount({}, [['LA', unitA]]);
      const s2 = await createUser();
      const s2Role = newId();
      await giveRole(await sa(), fresh, s2, s2Role, { roleId: empRoleId, scopeType: 'UNIT', scopeUnitId: unitA });
      const r2 = await represent(p2.id, s2);
      made.push(r2.id);
      const end2 = await answer(endRoleAssignment(await sa(), s2, s2Role, { reason: 'Review 06 probe' }));
      const control = `${r2.result} end now=${end2} rep=${(await repRow(r2.id))?.status}`;

      // Probe.
      const p = await employeeWithAccount({}, [['LA', unitA]]);
      const s = await createUser();
      const sRole = newId();
      await giveRole(await sa(), fresh, s, sRole, { roleId: empRoleId, scopeType: 'UNIT', scopeUnitId: unitA });
      clearGrantCache();
      const r = await represent(p.id, s);
      made.push(r.id);
      const task = await createTask(await sa(), newId(), {
        unitId: unitA,
        title: `W1 ${tag}`,
        description: null,
        assigneeUserId: p.userId,
        dueOn: day(3),
      });
      const take = await answer(takeOverTask(await as(s), r.id, task.id));
      const end = await answer(endRoleAssignment(await sa(), s, sRole, { endOn: day(45), reason: 'Review 06 probe' }));
      clearGrantCache();
      const stillHolds = `S still holds a role right in A=${await holdsIn(s, 'tasks.view', unitA)}`;
      const tick = JSON.stringify(await runRepresentationTick());
      const rep = await repRow(r.id);
      const assignee = (await system((tx) => tx.task.findUniqueOrThrow({ where: { id: task.id }, select: { assigneeUserId: true } })))
        .assigneeUserId;
      const p3 = await employeeWithAccount({}, [['EMP', unitA]]);
      const r3 = await represent(p3.id, s, 3);
      made.push(r3.id);
      const obs = `control (role ended now): ${control} | probe: start=${r.result} takeOver=${take} endRoleAssignment(endOn +45)=${end} ${stillHolds} tick=${tick} rep=${rep?.status}(${rep?.endReason}) task with=${assignee === s ? 'S' : assignee === p.userId ? 'P' : assignee} | name S for another person for 3 days=${r3.result}`;
      out(`W1 ${obs}`);
      expect(
        r2.result === 'ok' && end2 === 'ok' && control.endsWith('rep=ENDED') && r.result === 'ok' && take === 'ok' && end === 'ok',
        `control ${obs}`,
      ).toBe(true);
      expect({ rep: rep?.status, task: assignee === s ? 'S' : 'other', named: r3.result }, `W1 ${obs}`).toEqual({
        rep: 'ACTIVE',
        task: 'S',
        named: 'ok',
      });
    } finally {
      for (const id of made) await endIfRunning(id);
    }
  });
});

// ── W2 ───────────────────────────────────────────────────────────────────

describe('W2 ending a representation and deactivating its substitute at the same moment', () => {
  it('W2 endRepresentation and deactivateAccount meet at the representation row, 12 rounds', async () => {
    const outcomes: string[] = [];
    let raw = 0;
    let notEnded = 0;
    let helper = 0;
    for (let round = 0; round < 12; round += 1) {
      const p = await employeeWithAccount({}, [['EMP', unitA]]);
      const s = await createUser();
      await assignRole(s, 'EMP', unitA);
      clearGrantCache();
      const r = await represent(p.id, s);
      if (r.result !== 'ok') throw new Error(`setup: representation ${r.result}`);
      const version = (await repRow(r.id))?.version ?? 0;
      const ctx = await sa();
      let results: string[];
      try {
        results = await atTheSameMoment(
          (tx) => tx.$queryRawUnsafe(`SELECT 1 AS locked FROM representations WHERE id = $1::uuid FOR UPDATE`, r.id),
          [() => answer(endRepresentation(ctx, r.id, { version })), () => answer(deactivateAccount(ctx, s, { reason: 'Review 06 probe' }))],
        );
      } catch (error) {
        helper += 1;
        results = [`helper: ${String(error).slice(0, 80)}`];
      }
      outcomes.push(results.join(' + '));
      if (results.some((x) => x.startsWith('non-app-error'))) raw += 1;
      if ((await repRow(r.id))?.status !== 'ENDED') notEnded += 1;
      await endIfRunning(r.id);
    }
    const obs = `12 rounds (endRepresentation + deactivateAccount): rawErrors=${raw} repNotEnded=${notEnded} outcomes=${JSON.stringify([...new Set(outcomes)])}`;
    out(`W2 ${obs}`);
    expect(helper, `control (calls met at the lock) ${obs}`).toBe(0);
    expect(raw, `W2 ${obs}`).toBe(0);
  });
});

// ── W3 ───────────────────────────────────────────────────────────────────

describe('W3 a substitute whose role is renewed back to back', () => {
  it('W3 EMP until +9 (end of day) and EMP from +10, a representation to +20', async () => {
    const made: string[] = [];
    try {
      const pc = await employeeWithAccount({}, [['LA', unitA]]);
      const sc = await createUser();
      await giveRole(await sa(), fresh, sc, newId(), { roleId: empRoleId, scopeType: 'UNIT', scopeUnitId: unitA });
      const control = await represent(pc.id, sc, 20);
      made.push(control.id);

      const p = await employeeWithAccount({}, [['LA', unitA]]);
      const s = await createUser();
      const first = await answer(
        giveRole(await sa(), fresh, s, newId(), { roleId: empRoleId, scopeType: 'UNIT', scopeUnitId: unitA, validTo: day(9) }),
      );
      const second = await answer(
        giveRole(await sa(), fresh, s, newId(), { roleId: empRoleId, scopeType: 'UNIT', scopeUnitId: unitA, validFrom: day(10) }),
      );
      clearGrantCache();
      const probe = await represent(p.id, s, 20);
      made.push(probe.id);
      const obs = `control (one open EMP)=${control.result} | roles: until +9=${first} from +10=${second} -> startRepresentation(to +20)=${probe.result}`;
      out(`W3 ${obs}`);
      expect(control.result === 'ok' && first === 'ok' && second === 'ok', `control ${obs}`).toBe(true);
      expect(probe.result, `W3 ${obs}`).toBe('ok');
    } finally {
      for (const id of made) await endIfRunning(id);
    }
  });
});

// ── W4 ───────────────────────────────────────────────────────────────────

describe('W4 the person stood in for is never checked', () => {
  it('W4 an INVITED person, and a person without a role in A (observation)', async () => {
    const made: string[] = [];
    try {
      const s = await createUser();
      await assignRole(s, 'EMP', unitA);
      clearGrantCache();
      const control = await employeeWithAccount({}, [['EMP', unitA]]);
      const rc = await represent(control.id, s, 3);
      made.push(rc.id);
      await endIfRunning(rc.id);

      const invited = await employeeWithAccount({}, [['EMP', unitA]]);
      await system((tx) => tx.user.update({ where: { id: invited.userId }, data: { status: 'INVITED' } }));
      const ri = await represent(invited.id, s, 3);
      made.push(ri.id);
      const riBefore = (await repRow(ri.id))?.status ?? 'none';

      const roleless = await employeeWithAccount({}, []);
      const rr = await represent(roleless.id, s, 3);
      made.push(rr.id);
      const rrBefore = (await repRow(rr.id))?.status ?? 'none';

      const tick = JSON.stringify(await runRepresentationTick());
      const riAfter = await repRow(ri.id);
      const rrAfter = await repRow(rr.id);
      const obs = `control (active EMP of A)=${rc.result} | INVITED person: start=${ri.result} status=${riBefore} after tick=${riAfter?.status ?? 'none'}(${riAfter?.endReason ?? ''}) | person without a role in A: start=${rr.result} status=${rrBefore} after tick=${rrAfter?.status ?? 'none'}(${rrAfter?.endReason ?? ''}) | tick=${tick}`;
      out(`W4 ${obs}`);
      expect(rc.result, `control ${obs}`).toBe('ok');
      expect({ invited: ri.result === 'ok', roleless: rr.result === 'ok' }, `W4 ${obs}`).toEqual({ invited: false, roleless: false });
    } finally {
      for (const id of made) await endIfRunning(id);
    }
  });
});

// ── C1 ───────────────────────────────────────────────────────────────────

describe('C1 a certificate filed twice under the same id, and under another hotel’s id', () => {
  it('C1 the payroll office files certificates in C', async () => {
    const payroll = await createUser({ kind: 'PAYROLL_OFFICE' });
    await assignRole(payroll, 'PO', unitC);
    const goLiveId = newId();
    const moduleId = newId();
    const [existing] = await ownerQuery<{ n: number }>(
      pool,
      `SELECT count(*)::int AS n FROM unit_modules WHERE unit_id = $1 AND module = 'payroll'`,
      [unitC],
    );
    if (existing?.n) throw new Error('setup: payroll already set for C');
    await system(async (tx) => {
      await tx.goLiveRecord.create({
        data: {
          id: goLiveId,
          unitId: unitC,
          module: 'payroll',
          effectiveDate: new Date(),
          approvedById: superAdmin,
          releaseVersion: 'test',
        },
      });
      await tx.unitModule.create({
        data: { id: moduleId, unitId: unitC, module: 'payroll', stage: 'PRODUCTION', currentGoLiveId: goLiveId },
      });
    });
    clearGrantCache();
    try {
      const empC = await createEmployee(await sa(), newId(), person({ unitId: unitC, unitDepartmentId: depC }));
      const otherC = await createEmployee(await sa(), newId(), person({ unitId: unitC, unitDepartmentId: depC }));
      const empB = await createEmployee(await sa(), newId(), person({ unitId: unitB, unitDepartmentId: depB }));
      const ctx = await as(payroll);
      const control = await answer(fileCertificate(ctx, empC.id, newId()));
      // (a) the same request twice at the same moment, 12 rounds.
      const outcomes: string[] = [];
      let bad = 0;
      let helper = 0;
      for (let round = 0; round < 12; round += 1) {
        const id = newId();
        let results: string[];
        try {
          results = await atTheSameMoment(
            (tx) => tx.$queryRawUnsafe(`SELECT 1 AS locked FROM employees WHERE id = $1::uuid FOR UPDATE`, empC.id),
            [() => answer(fileCertificate(ctx, empC.id, id)), () => answer(fileCertificate(ctx, empC.id, id))],
          );
        } catch (error) {
          helper += 1;
          results = [`helper: ${String(error).slice(0, 80)}`];
        }
        const [n] = await ownerQuery<{ n: number }>(pool, `SELECT count(*)::int AS n FROM personnel_documents WHERE id = $1`, [id]);
        outcomes.push(`${results.join('+')} docs=${n?.n}`);
        if (!(results.length === 2 && results.every((x) => x === 'ok') && n?.n === 1)) bad += 1;
      }
      // (b) the id of a personnel document of another hotel, and of another person of C.
      const docB = newId();
      await createPersonnelDocument(await sa(), empB.id, docB, {
        documentTypeId: types['personalunterlage-sonstige'] as string,
        visibility: 'EMPLOYEE_VISIBLE',
      });
      const docOther = newId();
      await createPersonnelDocument(await sa(), otherC.id, docOther, {
        documentTypeId: types['personalunterlage-sonstige'] as string,
        visibility: 'EMPLOYEE_VISIBLE',
      });
      const otherPerson = await answer(fileCertificate(ctx, empC.id, docOther));
      const otherHotel = await answer(fileCertificate(ctx, empC.id, docB));
      const obs = `control fileCertificate(PO, C)=${control} | (a) 12 rounds same id at the same moment: bad=${bad} outcomes=${JSON.stringify([...new Set(outcomes.map((o) => o.replace(/docs=\d+/, (m) => m)))])} | (b) id of another person's document in C=${otherPerson}, id of a document in B=${otherHotel}`;
      out(`C1 ${obs}`);
      expect(control === 'ok' && helper === 0, `control ${obs}`).toBe(true);
      expect({ bad, otherHotel }, `C1 ${obs}`).toEqual({ bad: 0, otherHotel: 'NOT_FOUND' });
    } finally {
      await ownerQuery(pool, `DELETE FROM unit_modules WHERE id = $1 AND unit_id = $2`, [moduleId, unitC]);
      await ownerQuery(pool, `DELETE FROM go_live_records WHERE id = $1 AND unit_id = $2`, [goLiveId, unitC]);
      clearGrantCache();
    }
  });
});

// ── P1 ───────────────────────────────────────────────────────────────────

describe('P1 the push device limit and signing out and in again', () => {
  it('P1 three browsers one after another with a limit of 2', async () => {
    const setTo = (value: number) =>
      withScope(systemScope('probe'), (tx) =>
        setSetting(tx, SYSTEM_ACTOR, NOTIFICATION_SETTINGS.pushMaxDevicesPerAccount, value, { reason: 'review 06 probe' }),
      );
    const original = await withScope(systemScope('probe'), (tx) => getSetting(tx, NOTIFICATION_SETTINGS.pushMaxDevicesPerAccount));
    await setTo(2);
    try {
      // Control: two open devices with push, a third is refused.
      const c = await createUser();
      await assignRole(c, 'EMP', unitA);
      clearGrantCache();
      for (let n = 0; n < 2; n += 1) {
        const s = await session(c);
        await savePushSubscription(await as(c), s.sessionId, newId(), { endpoint: endpoint(), ...keys });
      }
      const third = await session(c);
      const control = await answer(savePushSubscription(await as(c), third.sessionId, newId(), { endpoint: endpoint(), ...keys }));

      const u = await createUser();
      await assignRole(u, 'EMP', unitA);
      clearGrantCache();
      await changeNotificationSettings(await as(u), { pushMode: 'IMMEDIATE' });
      const browsers: Array<{ key: string; endpoint: string; saved: string }> = [];
      for (let n = 0; n < 3; n += 1) {
        const s = await session(u);
        const address = endpoint();
        const saved = await answer(savePushSubscription(await as(u), s.sessionId, newId(), { endpoint: address, ...keys }));
        await authTx((tx) => endSession(tx, s.sessionId, 'LOGOUT'));
        browsers.push({ key: s.deviceKey, endpoint: address, saved });
      }
      const again = [];
      for (const b of browsers) again.push(await session(u, { deviceKey: b.key }));
      const sameKeys = again.every((s, i) => s.deviceKey === browsers[i]?.key);
      const [active] = await ownerQuery<{ n: number }>(
        pool,
        `SELECT count(*)::int AS n FROM push_subscriptions WHERE user_id = $1 AND revoked_at IS NULL`,
        [u],
      );
      await createTask(await as(directorA), newId(), {
        unitId: unitA,
        title: `P1 ${tag}`,
        description: null,
        assigneeUserId: u,
        dueOn: day(3),
      });
      await deliverNotifications();
      const due = await ownerQuery<{ due_at: Date }>(
        pool,
        `SELECT due_at FROM notification_deliveries WHERE user_id = $1 AND channel = 'PUSH'`,
        [u],
      );
      const at = new Date(Math.max(Date.now(), ...due.map((r) => new Date(r.due_at).getTime())) + 1000);
      sentPushes.length = 0;
      const sent = JSON.stringify(await sendDuePushes({ userId: u, now: at }));
      const mine = new Set(browsers.map((b) => b.endpoint));
      const pushed = sentPushes.filter((p) => mine.has(p.target.endpoint)).length;
      const obs = `limit 2; control (two open devices, a third)=${control} | three browsers, sign out after each: saved=${browsers.map((b) => b.saved).join(',')} | signed in again on all three keepsKeys=${sameKeys} active subscriptions=${active?.n} deliveries=${due.length} sendDuePushes=${sent} pushed to ${pushed} devices`;
      out(`P1 ${obs}`);
      expect(control.startsWith('PUSH_DEVICE_LIMIT') && sameKeys, `control ${obs}`).toBe(true);
      expect(pushed, `P1 ${obs}`).toBeLessThanOrEqual(2);
    } finally {
      await setTo(original);
      const back = await withScope(systemScope('probe'), (tx) => getSetting(tx, NOTIFICATION_SETTINGS.pushMaxDevicesPerAccount));
      if (back !== original) out(`P1 WARNING: setting not put back: ${back} vs ${original}`);
    }
  });
});
