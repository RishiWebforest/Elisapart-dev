// Review 08, probes of file C (docs/reviews/2026-12-03-review-08-review-07-fixes-and-step-5.md, appendix; the
// review's `zzr8-c.test.ts`): the client demo's copy step and the processor register at the same moment. P-RC (a plain test since decision 8 moved the guide's copy step), P-PS.
// Each probe states the correct behaviour and is marked as an expected failure until its fix (review 08 decision 12);
// each checks a control first ("control ..."), so a failed set-up is not mistaken for the defect, and prints one
// observation line (PROBE_LOG=1).
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  announceUpload,
  AppError,
  buildAuthContext,
  changeProcessor,
  clearGrantCache,
  copyShifts,
  disconnectDb,
  newId,
  saveProcessor,
  uploadContent,
} from '../src';
import { scanBlob } from '../src/platform/files/files.service';
import { stopSenderBoss } from '../src/platform/jobs';
import { scanUploads } from '../src/testing';
import { seedClientHotel } from '../scripts/demo-client-data';
import { assignRole, atTheSameMoment, createUnit, createUser, dayFromToday, system } from './helpers';

const out = (line: string) => {
  if (process.env.PROBE_LOG) process.stderr.write(`[probe] ${line}\n`);
};
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => {
  if (error instanceof AppError) {
    const details = error.details?.map((d) => `${d.field}.${d.code}`).join(',');
    return details ? `${error.code}:${details}` : error.code;
  }
  const e = error as { name?: string; code?: string; message?: string };
  const db = e.message?.match(/Code: `(\w+)`. Message: `([^`]*)`/);
  return `non-app-error: ${e.name} ${e.code ?? ''} ${db ? `${db[1]} ${db[2]}` : (e.message ?? String(error)).replace(/\s+/g, ' ').slice(0, 200)}`;
};
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
/** A database error (the brief): anything that is not an AppError, and the codes 40P01 and 40001. */
const isDbError = (line: string) => line.includes('non-app-error') || /40P01|40001|deadlock/i.test(line);
const tag = Date.now().toString(36).slice(-5);
const DAY = 86_400_000;
const plus = (d: string, days: number) => new Date(Date.parse(`${d}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const pdf = (seed: string) => Buffer.from(`%PDF-1.7\n% ${seed} ${newId()}\n%%EOF\n`);

let admin: string;

beforeAll(async () => {
  const central = await system((tx) => tx.unit.findFirst({ where: { type: 'CENTRAL' }, select: { id: true } }));
  if (!central) await createUnit('ZXZ', 'CENTRAL');
  admin = await createUser();
  await assignRole(admin, 'SA');
  clearGrantCache();
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

// ── P-RC ─────────────────────────────────────────────────────────────────

describe('P-RC the demo guide’s copy step (stop 6, QA 17o.7; review 08 decision 8)', () => {
  // Decision 8 moved the guide's step: the week after next is already planned by the seed, so a copy there skips
  // every day (a copy never overwrites); the guide copies the week after next into the first empty week instead.
  it('P-RC as Miriam: the week after next into the first empty week (scope WEEK, default SKIP)', async () => {
    const hotel = await createUnit('ZXH');
    const email = (await system((tx) => tx.user.findUniqueOrThrow({ where: { id: admin }, select: { email: true } }))).email;
    const suffix = `R8${tag.slice(-3)}`.toUpperCase();
    await seedClientHotel({ userId: admin, email }, hotel, { suffix });
    clearGrantCache();
    const miriam = await system((tx) =>
      tx.employee.findFirstOrThrow({
        where: { firstName: 'Miriam', assignments: { some: { unitId: hotel } } },
        select: { user: { select: { id: true } } },
      }),
    );
    const planner = miriam.user?.id;
    if (!planner) throw new Error('setup: Miriam has no account');
    // The seed's weeks (scripts/demo-roster.ts): this week and next published, the week after next a draft.
    const thisWeek = (() => {
      const d = new Date(`${dayFromToday(0, new Date())}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
      return d.toISOString().slice(0, 10);
    })();
    const afterNext = plus(thisWeek, 14);
    const firstEmpty = plus(afterNext, 7);
    const shiftsIn = async (monday: string) =>
      system((tx) => tx.shift.count({ where: { week: { unitId: hotel, weekStart: new Date(`${monday}T00:00:00Z`) } } }));
    const sourceCount = await shiftsIn(afterNext);
    const emptyBefore = await shiftsIn(firstEmpty);
    const guide = await copyShifts(await as(planner), newId(), {
      unitId: hotel,
      sourceWeekStart: afterNext,
      targetWeekStart: firstEmpty,
      scope: 'WEEK',
    }).then(
      (r) => ({ answer: 'ok', created: r.created, skipped: r.skipped }),
      (error: unknown) => ({ answer: code(error), created: 0, skipped: 0 }),
    );
    const obs = `seeded: week after next ${afterNext} shifts=${sourceCount}, first empty week ${firstEmpty} shifts=${emptyBefore} | guide's copy ${afterNext} -> ${firstEmpty}: ${guide.answer} created=${guide.created} skipped=${guide.skipped}`;
    out(`P-RC ${obs}`);
    expect(sourceCount > 0 && emptyBefore === 0, `control ${obs}`).toBe(true);
    expect({ answer: guide.answer, created: guide.created, skipped: guide.skipped }, `P-RC ${obs}`).toEqual({
      answer: 'ok',
      created: sourceCount,
      skipped: 0,
    });
  }, 240_000);
});

// ── P-PS ─────────────────────────────────────────────────────────────────

describe('P-PS the processor’s state after the date and a document’s virus check at the same moment (write skew)', () => {
  const service = (name: string) => ({
    name,
    kind: 'transcription',
    purpose: 'Protokolle aus Besprechungen',
    dataCategories: 'Sprache und Namen der Teilnehmenden',
  });
  /** A document on the service, as the page uploads it; checked (`scan`) or left waiting for its virus check. */
  async function upload(processorId: string, purpose: 'agreement' | 'privacy', scan: boolean) {
    const ctx = await as(admin);
    const bytes = pdf(purpose);
    const id = newId();
    const announced = await announceUpload(ctx, id, {
      fileName: `${purpose}.pdf`,
      sizeBytes: bytes.length,
      sha256: sha(bytes),
      target: { recordType: 'Processor', recordId: processorId, purpose },
    });
    if (announced.status !== 'ready') throw new Error(`setup: upload not ready: ${announced.status}`);
    await uploadContent(ctx, id, bytes);
    if (scan) await scanUploads();
  }
  /** A service with its agreement on file and checked, its privacy information uploaded and still PENDING, no date. */
  async function setUp(n: string) {
    const id = newId();
    await saveProcessor(await as(admin), id, service(`Probe R8 ${tag} ${n}`));
    await upload(id, 'agreement', true);
    await upload(id, 'privacy', false);
    const link = await system((tx) =>
      tx.fileLink.findFirstOrThrow({
        where: { entityType: 'Processor', entityId: id, purpose: 'privacy', unlinkedAt: null },
        select: { file: { select: { currentVersion: { select: { blobId: true, blob: { select: { scanStatus: true } } } } } } },
      }),
    );
    const blobId = link.file.currentVersion?.blobId;
    if (!blobId || link.file.currentVersion?.blob.scanStatus !== 'PENDING') throw new Error('setup: the privacy blob is not waiting');
    const row = await system((tx) => tx.processor.findUniqueOrThrow({ where: { id }, select: { version: true, state: true } }));
    return { id, blobId, version: row.version, stateBefore: row.state };
  }
  const after = (id: string, blobId: string) =>
    system(async (tx) => {
      const row = await tx.processor.findUniqueOrThrow({ where: { id }, select: { state: true, agreementSignedOn: true } });
      const blob = await tx.fileBlob.findUniqueOrThrow({ where: { id: blobId }, select: { scanStatus: true } });
      return `${row.state} (date=${row.agreementSignedOn ? 'set' : 'none'} privacy=${blob.scanStatus})`;
    });
  const signedOn = dayFromToday(-10);

  // KNOWN-ISSUE: review 08, F-09 (P-PS)

  it.fails(
    'P-PS changeProcessor(agreementSignedOn) and scanBlob(privacy) each read before the other commits, up to 12 rounds',
    async () => {
      // Control: one after the other.
      const c = await setUp('control');
      const cDate = await answer(changeProcessor(await as(admin), c.id, { version: c.version, agreementSignedOn: signedOn }));
      const cScan = await scanBlob({ blobId: c.blobId }).then((r) => r.verdict, code);
      const cState = await after(c.id, c.blobId);
      // Probe.
      const lines: string[] = [];
      let wrong = 0;
      let dbRounds = 0;
      let helper = 0;
      let n = 0;
      for (; n < 12; n += 1) {
        const p = await setUp(String(n));
        const ctx = await as(admin);
        let results: string[];
        try {
          results = await atTheSameMoment(
            async (tx) => {
              await tx.$queryRawUnsafe(`SELECT 1 AS locked FROM processors WHERE id = $1::uuid FOR UPDATE`, p.id);
              await tx.$queryRawUnsafe(`SELECT 1 AS locked FROM file_blobs WHERE id = $1::uuid FOR UPDATE`, p.blobId);
            },
            [
              () => answer(changeProcessor(ctx, p.id, { version: p.version, agreementSignedOn: signedOn })).then((x) => `date ${x}`),
              () =>
                scanBlob({ blobId: p.blobId }).then(
                  (r) => `scan ${r.verdict}`,
                  (error: unknown) => `scan ${code(error)}`,
                ),
            ],
          );
        } catch (error) {
          results = [`helper: ${String(error).slice(0, 80)}`];
          helper += 1;
        }
        const state = await after(p.id, p.blobId);
        if (!state.startsWith('DOCUMENTED')) wrong += 1;
        lines.push(`${results.join(' + ')} -> ${state}`);
        if (results.some(isDbError)) {
          dbRounds += 1;
          n += 1;
          break;
        }
      }
      const obs = `control (date, then the scan): state before=${c.stateBefore} date=${cDate} scan=${cScan} -> ${cState} | same moment: rounds=${n} roundsNotDocumented=${wrong} roundsWithDbError=${dbRounds} helperFailures=${helper} outcomes=${JSON.stringify([...new Set(lines)])}`;
      out(`P-PS ${obs}`);
      expect(cDate === 'ok' && cScan === 'CLEAN' && cState.startsWith('DOCUMENTED') && helper === 0, `control ${obs}`).toBe(true);
      expect({ notDocumented: wrong, dbErrors: dbRounds }, `P-PS ${obs}`).toEqual({ notDocumented: 0, dbErrors: 0 });
    },
    180_000,
  );
});
