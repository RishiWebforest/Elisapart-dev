// The routes of slice 2g part 1: languages and the person's settings. Wiring, validation, who may call
// them, the cookies of the first paint. The rules are tested in packages/core/tests/languages-account.test.ts.
import { disconnectDb } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PATCH as patchPreferences } from '../app/api/v1/account/preferences/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { PATCH as patchLanguage, PUT as putLanguage } from '../app/api/v1/languages/[code]/route';
import { GET as getLanguages } from '../app/api/v1/languages/route';
import { messagesFor, offeredLanguages, shippedCoverage } from '../i18n/languages';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
let unit: string;
let admin: { cookie: string; id: string; email: string };
let director: { cookie: string; id: string; email: string };

const request = (method: string, path: string, cookie?: string, body?: unknown) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function signIn(email: string) {
  return passwordSignIn(request('POST', '/api/v1/auth/password', undefined, { email, password: PASSWORD }));
}
async function signedIn(role: string, unitId?: string) {
  const user = await createUserWithPassword(PASSWORD);
  await assignRole(user.id, role, unitId);
  const response = await signIn(user.email);
  const cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { cookie, id: user.id, email: user.email };
}
const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const data = async <T>(response: Response) => ((await response.json()) as { data: T }).data;
const errorCode = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;

beforeAll(async () => {
  unit = await createUnit('LGW');
  admin = await signedIn('SA');
  director = await signedIn('LA', unit);
});

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('the text files (LG-1, LG-4)', () => {
  it('German and English ship complete; a language without a file is not offered', async () => {
    const coverage = await shippedCoverage();
    expect(coverage.de).toEqual({ percent: 100, missing: 0 });
    expect(coverage.en).toEqual({ percent: 100, missing: 0 });
    expect((await offeredLanguages()).map((language) => language.code)).toEqual(expect.arrayContaining(['de', 'en']));
    expect((await messagesFor('en')).account?.['my-profile']).toBe('My profile');
  });
});

describe('language routes', () => {
  it('the list for the Super Admin; refused for a hotel director; a code that is no language', async () => {
    const list = await data<{ code: string; coverage: unknown }[]>(await getLanguages(request('GET', '/api/v1/languages', admin.cookie)));
    expect(list.find((row) => row.code === 'en')?.coverage).toEqual({ percent: 100, missing: 0 });
    expect(await errorCode(await getLanguages(request('GET', '/api/v1/languages', director.cookie)))).toBe('PERMISSION_DENIED');
    const bad = await putLanguage(
      request('PUT', '/api/v1/languages/Turkish', admin.cookie, { name: 'x', nativeName: 'x', direction: 'LTR' }),
      params({ code: 'Turkish' }),
    );
    expect(await errorCode(bad)).toBe('VALIDATION_ERROR');
    const off = await patchLanguage(request('PATCH', '/api/v1/languages/de', admin.cookie, { enabled: false }), params({ code: 'de' }));
    expect(await errorCode(off)).toBe('INVALID_STATE');
  });
});

describe('my settings (PR-2)', () => {
  it('larger text sets its cookie; sign-in brings the appearance and text size along; only offered languages', async () => {
    const changed = await patchPreferences(
      request('PATCH', '/api/v1/account/preferences', director.cookie, { largeText: true, theme: 'DARK' }),
    );
    expect(changed.status).toBe(200);
    expect(changed.headers.getSetCookie().map((c) => c.split(';')[0])).toEqual(expect.arrayContaining(['ep_text=large', 'ep_theme=dark']));
    const again = await signIn(director.email);
    expect(again.headers.getSetCookie().map((c) => c.split(';')[0])).toEqual(
      expect.arrayContaining(['ep_text=large', 'ep_theme=dark', expect.stringMatching(/^ep_locale=/)]),
    );
    const notOffered = await patchPreferences(request('PATCH', '/api/v1/account/preferences', director.cookie, { locale: 'tr' }));
    expect(await errorCode(notOffered)).toBe('VALIDATION_ERROR');
  });
});
