// Slice 2g part 1: languages (LG-1 to LG-6) and the person's own settings (PR-2, PR-3; X-13).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addLanguage,
  AppError,
  authenticateSession,
  buildAuthContext,
  changeLanguage,
  clearGrantCache,
  clearLanguageCache,
  contextForSession,
  disconnectDb,
  languageEntityId,
  languageIn,
  languageRows,
  listLanguages,
  offeredLocale,
  sessionOverview,
  signInWithPassword,
  textIn,
  updatePreferences,
  accountProfile,
} from '../src';
import { stopSenderBoss } from '../src/platform/jobs';
import { ownerPool, ownerQuery } from '../src/testing';
import { assignRole, createUnit, createUser, createUserWithPassword, system } from './helpers';

const pool = ownerPool();
const as = (userId: string) => buildAuthContext(userId);
const code = (error: unknown) => (error instanceof AppError ? error.code : `non-app-error: ${String(error).slice(0, 200)}`);
const answer = (promise: Promise<unknown>) =>
  promise.then(
    () => 'ok',
    (error: unknown) => code(error),
  );
const client = { ip: '203.0.113.81', userAgent: 'Mozilla/5.0 (Macintosh) Chrome/140.0' };
const PASSWORD = 'correct horse battery';
const full = { percent: 100, missing: 0 };
/** A code no real language has, so runs never meet; removed again at the end. */
const letters = 'abcdefghijklmnopqrstuvwxyz';
const testCode = () => `x${letters[Math.floor(Math.random() * 26)]}${letters[Math.floor(Math.random() * 26)]}`;
const made: string[] = [];

let unitA: string;
let unitB: string;
let admin: string;
let director: string;

beforeAll(async () => {
  unitA = await createUnit('LGA');
  unitB = await createUnit('LGB');
  admin = await createUser();
  await assignRole(admin, 'SA');
  director = await createUser();
  await assignRole(director, 'LA', unitA);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  if (made.length > 0) await ownerQuery(pool, `DELETE FROM locales WHERE code = ANY($1)`, [made]);
  await stopSenderBoss();
  await pool.end();
  await disconnectDb();
});

describe('the languages (LG-1 to LG-6)', () => {
  it('lists German as the default, adds a language switched off, switches it on only with its file', async () => {
    const shipped = { de: full, en: full };
    const list = await listLanguages(await as(admin), shipped);
    expect(list.find((row) => row.code === 'de')).toMatchObject({ isDefault: true, enabled: true, may: { switchOff: false } });
    expect(list.find((row) => row.code === 'en')).toMatchObject({ enabled: true, coverage: full, may: { switchOff: true } });

    let newCode = testCode();
    while (list.some((row) => row.code === newCode)) newCode = testCode();
    made.push(newCode);
    const added = await addLanguage(await as(admin), newCode, { name: 'Test', nativeName: 'Tést', direction: 'RTL' }, shipped);
    expect(added).toMatchObject({ enabled: false, direction: 'RTL', coverage: null, may: { switchOn: false } });
    expect(await answer(addLanguage(await as(admin), newCode, { name: 'Again', nativeName: 'Again', direction: 'LTR' }, shipped))).toBe(
      'DUPLICATE',
    );
    // LG-3: no file, no switching on; with a file (half translated), yes.
    expect(await answer(changeLanguage(await as(admin), newCode, { enabled: true }, shipped))).toBe('LANGUAGE_NOT_READY');
    const withFile = { ...shipped, [newCode]: { percent: 50, missing: 10 } };
    const on = await changeLanguage(await as(admin), newCode, { enabled: true }, withFile);
    expect(on).toMatchObject({ enabled: true, coverage: { percent: 50, missing: 10 } });
    expect((await languageRows()).find((row) => row.code === newCode)).toMatchObject({ enabled: true, direction: 'RTL' });
    // The share is kept on the row for readers without the files.
    await listLanguages(await as(admin), withFile);
    const [row] = await ownerQuery<{ ui_coverage: string }>(pool, `SELECT ui_coverage FROM locales WHERE code = $1`, [newCode]);
    expect(Number(row?.ui_coverage)).toBe(50);
    // Off again; German never.
    expect((await changeLanguage(await as(admin), newCode, { enabled: false, direction: 'LTR' }, withFile)).enabled).toBe(false);
    expect(await answer(changeLanguage(await as(admin), 'de', { enabled: false }, shipped))).toBe('INVALID_STATE');
    // LG-6: in the audit log, as a central setting of that language.
    const entries = await ownerQuery<{ action: string }>(
      pool,
      `SELECT action FROM audit.entries WHERE entity_id = $1 ORDER BY occurred_at, id`,
      [languageEntityId(newCode)],
    );
    expect(entries.map((entry) => entry.action)).toEqual(['CREATE', 'CONFIG_CHANGE', 'CONFIG_CHANGE']);
  });

  it('refuses a code that is no language code, and everyone but the Super Admin', async () => {
    expect(await answer(addLanguage(await as(admin), 'Turkish', { name: 'x', nativeName: 'x', direction: 'LTR' }, {}))).toBe(
      'VALIDATION_ERROR',
    );
    expect(await answer(addLanguage(await as(admin), 'xq', { name: ' ', nativeName: 'x', direction: 'LTR' }, {}))).toBe('VALIDATION_ERROR');
    expect(await answer(listLanguages(await as(director), {}))).toBe('PERMISSION_DENIED');
    expect(await answer(addLanguage(await as(director), 'xq', { name: 'x', nativeName: 'x', direction: 'LTR' }, {}))).toBe(
      'PERMISSION_DENIED',
    );
    expect(await answer(changeLanguage(await as(director), 'en', { enabled: false }, {}))).toBe('PERMISSION_DENIED');
    expect(await answer(changeLanguage(await as(admin), 'zz', { enabled: false }, {}))).toBe('NOT_FOUND');
  });

  it('core texts follow the person’s language where they exist, else German', () => {
    expect(textIn({ de: 'Hallo', en: 'Hello' }, 'en')).toBe('Hello');
    expect(textIn({ de: 'Hallo', en: 'Hello' }, 'tr')).toBe('Hallo');
    expect(textIn({ de: 'Hallo', tr: 'Merhaba' }, 'tr')).toBe('Merhaba');
    expect(languageIn({ de: 1, en: 2 }, 'ar')).toBe('de');
    expect(languageIn({ de: 1, en: 2 }, 'en')).toBe('en');
  });
});

describe('my settings (PR-2, PR-3)', () => {
  it('larger text and appearance are saved; two changes at once keep both', async () => {
    const person = await createUserWithPassword(PASSWORD);
    await assignRole(person.id, 'EMP', unitA);
    const signed = await signInWithPassword({ email: person.email, password: PASSWORD, client });
    expect(signed.display).toEqual({ theme: 'SYSTEM', largeText: false });
    const session = await authenticateSession(signed.sessionToken);
    const ctx = await contextForSession(session);
    await Promise.all([updatePreferences(session, ctx, { largeText: true }), updatePreferences(session, ctx, { theme: 'DARK' })]);
    const profile = await accountProfile(session, ctx);
    expect(profile.preferences).toMatchObject({ largeText: true, theme: 'DARK' });
    expect(profile.roles).toEqual([expect.objectContaining({ role: expect.objectContaining({ key: 'EMP' }), unit: expect.any(String) })]);
    expect((await sessionOverview(session)).user.largeText).toBe(true);
    // The next sign-in brings both along, for the cookies of the first paint.
    expect((await signInWithPassword({ email: person.email, password: PASSWORD, client })).display).toEqual({
      theme: 'DARK',
      largeText: true,
    });
  });

  it('the start hotel opens the session there; a hotel taken away counts as all hotels', async () => {
    const person = await createUserWithPassword(PASSWORD);
    await assignRole(person.id, 'LA', unitA);
    await assignRole(person.id, 'LA', unitB);
    let session = await authenticateSession((await signInWithPassword({ email: person.email, password: PASSWORD, client })).sessionToken);
    let ctx = await contextForSession(session);
    expect(await answer(updatePreferences(session, ctx, { defaultUnitId: unitB, startAllHotels: false }))).toBe('ok');
    session = await authenticateSession((await signInWithPassword({ email: person.email, password: PASSWORD, client })).sessionToken);
    expect(session.activeUnitId).toBe(unitB);
    expect((await sessionOverview(session)).session.activeUnitId).toBe(unitB);

    // Potsdam's role ends: the session's hotel is no longer theirs.
    await system((tx) => tx.roleAssignment.updateMany({ where: { userId: person.id, scopeUnitId: unitB }, data: { endedAt: new Date() } }));
    clearGrantCache();
    expect((await sessionOverview(session)).session.activeUnitId).toBeNull();

    // A hotel not theirs is refused; "All hotels" with one hotel too.
    ctx = await contextForSession(session);
    expect(await answer(updatePreferences(session, ctx, { defaultUnitId: unitB }))).toBe('UNIT_OUT_OF_SCOPE');
    expect(await answer(updatePreferences(session, ctx, { startAllHotels: true }))).toBe('UNIT_OUT_OF_SCOPE');
  });
});

// Review 04, F-26 (rule LG-7), each point first seen failing.
describe('review 04: small points of languages (LG-7)', () => {
  it('a language that was switched off no longer drives a person’s e-mails and exports: they get German', async () => {
    const shipped = { de: full, en: full };
    const person = await createUser();
    await assignRole(person, 'LA', unitA);
    await ownerQuery(pool, `UPDATE users SET locale = 'en' WHERE id = $1`, [person]);
    clearGrantCache();
    // Control: English is offered, and the person's own texts are English.
    expect((await as(person)).principal.locale).toBe('en');
    expect(await offeredLocale('en')).toBe('en');
    await changeLanguage(await as(admin), 'en', { enabled: false }, shipped);
    try {
      clearGrantCache();
      expect(await offeredLocale('en')).toBe('de');
      expect((await as(person)).principal.locale).toBe('de');
      // Their choice is kept: it counts again once the language is back.
      const [row] = await ownerQuery<{ locale: string }>(pool, `SELECT locale FROM users WHERE id = $1`, [person]);
      expect(row?.locale).toBe('en');
    } finally {
      await changeLanguage(await as(admin), 'en', { enabled: true }, shipped);
    }
    clearGrantCache();
    expect((await as(person)).principal.locale).toBe('en');
    // A code nobody added, and no language at all, are German.
    expect(await offeredLocale('zz')).toBe('de');
    expect(await offeredLocale(null)).toBe('de');
  });

  it('a read of the languages that began before a change does not put the old rows back', async () => {
    // A code no row has yet, as the first test draws it (review 10 F-25).
    const taken = (await listLanguages(await as(admin), { de: full })).map((row) => row.code);
    let code = testCode();
    while (taken.includes(code) || made.includes(code)) code = testCode();
    made.push(code);
    await addLanguage(await as(admin), code, { name: 'Probe', nativeName: 'Probe', direction: 'LTR' }, { de: full });
    for (let round = 0; round < 6; round += 1) {
      clearLanguageCache();
      const name = `Probe ${round}`;
      // A read is under way …
      const early = languageRows();
      // … while the language is changed and the shared read is dropped.
      await ownerQuery(pool, `UPDATE locales SET name = $2 WHERE code = $1`, [code, name]);
      clearLanguageCache();
      await early;
      // The next reader gets the row as it is now, not what the early read saw.
      expect((await languageRows()).find((row) => row.code === code)?.name, `round ${round}`).toBe(name);
    }
  });
});
