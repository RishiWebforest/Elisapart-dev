// Route handlers are tested by calling the exported function; core has the rules' own tests.
// Runs after core's suite has migrated the test database (pnpm test runs packages one at a time).
import { disconnectDb } from '@elisapart/core';
import { afterAll, describe, expect, it } from 'vitest';
import { GET } from '../app/api/v1/health/route';

afterAll(disconnectDb);

describe('GET /api/v1/health', () => {
  it('answers ok when the database is reachable', async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { status: 'ok', database: 'ok' } });
  });
});
