// Route handlers are tested by calling the exported function; core has the rules' own tests.
// Runs after core's suite has migrated the test database (pnpm test runs packages one at a time).
import { disconnectDb } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { afterAll, describe, expect, it } from 'vitest';
import { GET as health } from '../app/api/v1/health/route';
import { GET as ready } from '../app/api/v1/health/ready/route';
import { POST as unknownPost } from '../app/api/v1/[...path]/route';

afterAll(async () => {
  await stopSenderBoss();
  await disconnectDb();
});

const get = (path: string) => new Request(`http://localhost:3000${path}`);

describe('GET /api/v1/health', () => {
  it('answers ok when the database is reachable', async () => {
    const response = await health(get('/api/v1/health'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { status: 'ok', database: 'ok' } });
    expect(response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('GET /api/v1/health/ready', () => {
  it('is ready when the database and the job schema are there', async () => {
    const response = await ready(get('/api/v1/health/ready'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { status: 'ready', database: 'ok', jobs: 'ok' } });
  });
});

describe('unknown API paths', () => {
  it('answer 404 in the API error format', async () => {
    const response = await unknownPost(
      new Request('http://localhost:3000/api/v1/nothing', { method: 'POST', headers: { origin: 'http://localhost:3000' } }),
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'This address does not exist.', details: [] } });
  });
});
