// Slice 2e part 3: My Approvals (COM-13, COM-14; AP-1 to AP-7). The first source is the review of a
// hotel's local list value: written with the value, seen by who reviews, closed by the review (from
// COM-14 or SA-08, the same rule), cancelled when the value is deactivated; two reviews at once; the
// message to the reviewers; the migration's statement for the values waiting before it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppError, buildAuthContext, clearGrantCache, disconnectDb, getApproval, listApprovals, newId } from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import {
  createMasterValue,
  deactivateMasterValue,
  getMasterValue,
  reactivateMasterValue,
  reviewMasterValue,
  updateMasterValue,
} from '../src/platform/masterdata/masterdata.service';
import { countApprovals } from '../src/platform/approvals/approvals.service';
import { scopeOf } from '../src/platform/rights/engine/context';
import { withScope } from '../src/db/scope';
import { deliverNotifications, ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser } from './helpers';

const LIST = 'employee-function';
let unit: string;
let admin: string;
let director: string;
const owner = ownerPool();
const sa = () => buildAuthContext(admin);
const la = () => buildAuthContext(director);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
let counter = 0;
const name = (word: string) => `${word} ${Date.now().toString(36)}${(counter += 1)}`;
let central: string;
const local = async (label = name('Lokal')) =>
  createMasterValue(await la(), newId(), { listKey: LIST, label, unitId: unit, centralMappingId: central });
const requestsOf = async (valueId: string) =>
  ownerQuery<{ id: string; status: string; outcome: string | null; summary: string; reason: string | null }>(
    owner,
    `SELECT id, status, outcome, summary, reason FROM approval_requests WHERE entity_id = $1 ORDER BY requested_at, id`,
    [valueId],
  );

beforeAll(async () => {
  unit = await createUnit('APA');
  admin = await createUser();
  await assignRole(admin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unit);
  central = (await createMasterValue(await sa(), newId(), { listKey: LIST, label: name('Zentral') })).id;
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await owner.end();
  await disconnectDb();
});

describe('My Approvals with the review of local list values (AP-1, AP-2, AP-5)', () => {
  it('a local value waiting for review is a request for who reviews, not for the hotel director', async () => {
    const value = await local();
    const [request] = await requestsOf(value.id);
    expect(request).toMatchObject({ status: 'FOR_APPROVAL', summary: value.label });
    const mine = await listApprovals(await sa());
    expect(mine.items.map((row) => row.entityId)).toContain(value.id);
    expect(mine.counts['masterdata.local-value']).toBeGreaterThan(0);
    expect(mine.items.find((row) => row.entityId === value.id)).toMatchObject({ source: 'masterdata.local-value', unit: { id: unit } });
    expect((await listApprovals(await la())).items).toEqual([]);
    expect(await answer(getApproval(await la(), request?.id ?? ''))).toBe('NOT_FOUND');
    expect((await getApproval(await sa(), request?.id ?? '')).may.decide).toBe(true);
    // The header count (the session overview reads it so).
    const ctx = await sa();
    expect(await withScope(scopeOf(ctx), (tx) => countApprovals(tx, ctx))).toBe(mine.total);
    // A rename changes what the list shows.
    const renamed = await updateMasterValue(await la(), value.id, { version: value.version, label: name('Umbenannt') });
    expect((await requestsOf(value.id))[0]?.summary).toBe(renamed.label);
    // Who reviews is told (AP-5).
    await deliverNotifications();
    const told = await ownerQuery<{ n: string }>(
      owner,
      `SELECT count(*) AS n FROM notifications WHERE event_type_key = 'approvals.requested' AND entity_id = $1 AND recipient_user_id = $2`,
      [request?.id, admin],
    );
    expect(Number(told[0]?.n)).toBe(1);
  });

  it('the review closes its request with its outcome; afterwards the request reads "already decided"', async () => {
    const value = await local();
    const [request] = await requestsOf(value.id);
    await reviewMasterValue(await sa(), value.id, { version: value.version, outcome: 'KEEP_LOCAL', note: 'Passt so' });
    expect((await requestsOf(value.id))[0]).toMatchObject({ status: 'APPROVED', outcome: 'KEPT_LOCAL', reason: 'Passt so' });
    const decided = await getApproval(await sa(), request?.id ?? '');
    expect(decided).toMatchObject({ status: 'APPROVED', outcome: 'KEPT_LOCAL', may: { decide: false } });
    expect(decided.decidedBy).toBeTruthy();
    expect((await listApprovals(await sa())).items.map((row) => row.entityId)).not.toContain(value.id);
  });

  it('two reviews at once: one wins, the other is told it was decided already (AP-3)', async () => {
    const value = await local();
    const results = await Promise.all([
      answer(reviewMasterValue(await sa(), value.id, { version: value.version, outcome: 'MERGE', note: 'Gleich wie zentral' })),
      answer(reviewMasterValue(await sa(), value.id, { version: value.version, outcome: 'KEEP_LOCAL', note: 'Lokal lassen' })),
    ]);
    expect(results.sort()).toEqual(['ALREADY_DECIDED', 'ok']);
    const requests = await requestsOf(value.id);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.status).toBe('APPROVED');
    // Later with the version of then: still "already decided", not a version conflict.
    expect(await answer(reviewMasterValue(await sa(), value.id, { version: value.version, outcome: 'KEEP_LOCAL', note: 'x' }))).toBe(
      'ALREADY_DECIDED',
    );
  });

  it('a value deactivated while it waits: "no longer needed"; active again: it waits again (AP-4)', async () => {
    const value = await local();
    const off = await deactivateMasterValue(await la(), value.id, { version: value.version });
    expect((await requestsOf(value.id))[0]).toMatchObject({ status: 'CANCELLED', reason: 'deactivated' });
    const [cancelled] = await requestsOf(value.id);
    expect((await getApproval(await sa(), cancelled?.id ?? '')).status).toBe('CANCELLED');
    expect(await answer(reviewMasterValue(await sa(), value.id, { version: off.version, outcome: 'KEEP_LOCAL', note: 'x' }))).toBe(
      'INVALID_STATE',
    );
    await reactivateMasterValue(await la(), value.id, { version: off.version });
    const after = await requestsOf(value.id);
    expect(after.map((row) => row.status)).toEqual(['CANCELLED', 'FOR_APPROVAL']);
    expect((await getMasterValue(await sa(), value.id)).may.review).toBe(true);
  });
});

describe('the migration approvals (AP-1 for what waited before)', () => {
  it('writes one open request for each local value waiting for review, none for the others', async () => {
    const file = readFileSync(join(import.meta.dirname, '../prisma/migrations/20261128200000_approvals/migration.sql'), 'utf8');
    const fn = /CREATE OR REPLACE FUNCTION pg_temp\.uuid7\(\)[\s\S]*?\$\$;/.exec(file)?.[0];
    const insert = /INSERT INTO approval_requests[\s\S]*?ORDER BY v\.created_at;/.exec(file)?.[0];
    expect(fn && insert).toBeTruthy();
    const waiting = await local();
    const reviewed = await local();
    await reviewMasterValue(await sa(), reviewed.id, { version: reviewed.version, outcome: 'KEEP_LOCAL', note: 'ok' });
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.scope', 'system', true)`);
      // The state before the migration: nothing waits in My Approvals (rows cannot be deleted).
      await client.query(`UPDATE approval_requests SET status = 'CANCELLED', decided_at = now() WHERE status = 'FOR_APPROVAL'`);
      await client.query(fn as string);
      await client.query(insert as string);
      const rows = await client.query<{ entity_id: string; status: string; source: string }>(
        `SELECT entity_id, status, source FROM approval_requests WHERE entity_id = ANY($1::uuid[]) AND status = 'FOR_APPROVAL'`,
        [[waiting.id, reviewed.id]],
      );
      expect(rows.rows).toEqual([{ entity_id: waiting.id, status: 'FOR_APPROVAL', source: 'masterdata.local-value' }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
