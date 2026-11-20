// Review of "view as user" through the route wrapper (V-3): every write route that needs a session
// is refused with VIEW_AS_READ_ONLY while a view runs, the admin's own account routes included.
// The routes are found from the files, so a new write route is covered without changing this test.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { disconnectDb, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUser, createUserWithPassword, system } from '@elisapart/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as endView } from '../app/api/v1/admin/view-as/end/route';
import { POST as startView } from '../app/api/v1/admin/view-as/route';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { GET as getSession } from '../app/api/v1/auth/session/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
const API = join(import.meta.dirname, '../app/api/v1');
const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;
type Handler = (request: Request, context?: { params?: Promise<Record<string, string>> }) => Promise<Response>;

const request = (method: string, path: string, options: { body?: unknown; cookie?: string } = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...(options.cookie ? { cookie: options.cookie } : {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
const errorCode = async (response: Response) => ((await response.clone().json()) as { error?: { code: string } }).error?.code;

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return name === 'route.ts' ? [path] : [];
  });
}

interface WriteRoute {
  file: string;
  path: string;
  method: (typeof WRITE_METHODS)[number];
  params: Record<string, string>;
}

/** Write handlers that need a full or restricted session and do not run with the admin's own rights during a view. */
function writeRoutesRefusedDuringView(): WriteRoute[] {
  const routes: WriteRoute[] = [];
  for (const file of routeFiles(API)) {
    const source = readFileSync(file, 'utf8');
    const segments = relative(API, file).split('/').slice(0, -1);
    if (segments.some((s) => s.startsWith('[...'))) continue;
    const params = Object.fromEntries(
      segments.filter((s) => s.startsWith('[')).map((s) => [s.slice(1, -1), s === '[key]' ? 'auth.session.lockAfterMinutes' : newId()]),
    );
    const path = '/api/v1/' + segments.map((s) => (s.startsWith('[') ? (params[s.slice(1, -1)] ?? '') : s)).join('/');
    for (const method of WRITE_METHODS) {
      const match = new RegExp(`export const ${method} = route\\(\\{ auth: '([a-z-]+)'([^)]*)`).exec(source);
      if (!match) continue;
      const [, auth, rest] = match;
      if (auth !== 'session' && auth !== 'session-restricted') continue;
      if (rest?.includes("duringView: 'own'")) continue;
      routes.push({ file: relative(API, file), path, method, params });
    }
  }
  return routes;
}

let unitA: string;
let employee: string;
let viewer: { id: string; cookie: string };

beforeAll(async () => {
  unitA = await createUnit('QWA');
  employee = await createUser();
  await assignRole(employee, 'EMP', unitA);
  const user = await createUserWithPassword(PASSWORD);
  await assignRole(user.id, 'SA');
  const response = await passwordSignIn(request('POST', '/api/v1/auth/password', { body: { email: user.email, password: PASSWORD } }));
  viewer = {
    id: user.id,
    cookie: response.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; '),
  };
});
afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

describe('view as user through the routes', () => {
  it('refuses every write route with VIEW_AS_READ_ONLY, also the admin’s own account and security routes', async () => {
    const started = await startView(
      request('POST', '/api/v1/admin/view-as', { cookie: viewer.cookie, body: { targetUserId: employee, reason: 'Route review' } }),
    );
    expect(started.status).toBe(201);
    const routes = writeRoutesRefusedDuringView();
    // Sanity: the scan found the routes (admin, own account, step-up, hotel switch).
    expect(routes.length).toBeGreaterThan(40);
    for (const expected of [
      'account/password',
      'account/preferences',
      'session/active-unit',
      'auth/step-up/password',
      'account/sessions/[id]',
    ]) {
      expect(routes.map((r) => r.file.replace(/\/route\.ts$/, ''))).toContain(expected);
    }

    const answers: string[] = [];
    for (const route of routes) {
      const routeModule = (await import(/* @vite-ignore */ pathToFileURL(join(API, route.file)).href)) as Record<string, Handler>;
      const handler = routeModule[route.method];
      if (!handler) throw new Error(`${route.method} missing in ${route.file}`);
      const response = await handler(request(route.method, route.path, { cookie: viewer.cookie, body: {} }), {
        params: Promise.resolve(route.params),
      });
      answers.push(`${route.method} ${route.file}: ${response.status} ${(await errorCode(response)) ?? ''}`);
    }
    expect(answers.filter((a) => !a.endsWith(': 403 VIEW_AS_READ_ONLY'))).toEqual([]);

    // Reading still works, and the view is still running afterwards.
    const overview = await getSession(request('GET', '/api/v1/auth/session', { cookie: viewer.cookie }));
    expect(overview.status).toBe(200);
    const running = await system((tx) => tx.viewAsSession.count({ where: { adminUserId: viewer.id, endedAt: null } }));
    expect(running).toBe(1);
    const ended = await endView(request('POST', '/api/v1/admin/view-as/end', { cookie: viewer.cookie }));
    expect(ended.status).toBe(200);
    expect((await endView(request('POST', '/api/v1/admin/view-as/end', { cookie: viewer.cookie }))).status).toBe(404);
  });

  it('the start route refuses oneself, a Super Admin and an external account as targets', async () => {
    const otherAdmin = await createUser();
    await assignRole(otherAdmin, 'SA');
    const office = await createUser({ kind: 'PAYROLL_OFFICE' });
    for (const targetUserId of [viewer.id, otherAdmin, office]) {
      const response = await startView(
        request('POST', '/api/v1/admin/view-as', { cookie: viewer.cookie, body: { targetUserId, reason: 'x' } }),
      );
      expect(response.status, targetUserId).toBe(422);
      expect(await errorCode(response)).toBe('VIEW_AS_TARGET_NOT_ALLOWED');
    }
  });
});
