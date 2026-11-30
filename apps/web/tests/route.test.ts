// The route wrapper's rules (docs/plans/foundation.md A6).
import { AppError } from '@elisapart/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { route } from '../server/route';

const ORIGIN = 'http://localhost:3000';
const post = (body: string, origin: string | null = ORIGIN) =>
  new Request(`${ORIGIN}/api/v1/things`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
    body,
  });

const create = route({ auth: 'public', body: z.object({ name: z.string().min(1), count: z.number().int() }) }, async ({ body }) => ({
  data: body,
  status: 201,
}));

describe('route wrapper', () => {
  it('passes parsed input to the handler and wraps the result in data', async () => {
    const response = await create(post('{"name":"a","count":2}'));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ data: { name: 'a', count: 2 } });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('answers 400 VALIDATION_ERROR with one detail per field', async () => {
    const response = await create(post('{"name":"","count":1.5}'));
    expect(response.status).toBe(400);
    const { error } = await response.json();
    expect(error.code).toBe('VALIDATION_ERROR');
    expect(error.details.map((d: { field: string }) => d.field).sort()).toEqual(['body.count', 'body.name']);
  });

  it('answers 400 for a body that is not JSON', async () => {
    const response = await create(post('{not json'));
    expect(response.status).toBe(400);
    expect((await response.json()).error.details[0].code).toBe('invalid_json');
  });

  it('refuses a write from another origin (403 ORIGIN_MISMATCH)', async () => {
    const response = await create(post('{"name":"a","count":1}', 'https://evil.example'));
    expect(response.status).toBe(403);
    expect((await response.json()).error).toEqual({
      code: 'ORIGIN_MISMATCH',
      message: 'This request did not come from the portal.',
      details: [],
    });
  });

  it('refuses a write without an Origin header', async () => {
    expect((await create(post('{"name":"a","count":1}', null))).status).toBe(403);
  });

  it('turns an AppError into its status and code', async () => {
    const refuse = route({ auth: 'public' }, async () => {
      throw new AppError('REASON_REQUIRED', 422, 'A reason is required.', [{ field: 'reason', code: 'required', message: 'Required' }]);
    });
    const response = await refuse(new Request(`${ORIGIN}/api/v1/x`));
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe('REASON_REQUIRED');
  });

  it('hides unexpected errors behind INTERNAL_ERROR with a short reference (slice 2h: the failure is kept)', async () => {
    const crash = route({ auth: 'public' }, async () => {
      throw new Error('secret internals');
    });
    const response = await crash(new Request(`${ORIGIN}/api/v1/x`));
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(body.error.message).toMatch(/Reference: E-[2-9A-HJKMNP-Z]{5}$/);
    expect(response.headers.get('x-request-id')).toBeTruthy();
    expect(JSON.stringify(body)).not.toContain('secret internals');
  });

  it('still answers 500 with the request id when the failure cannot be kept (slice 2h, ER-5)', async () => {
    // The database takes no text with a zero byte: keeping this error fails, for real.
    const crash = route({ auth: 'public' }, async () => {
      throw Object.assign(new Error('secret internals'), { name: 'Broken\u0000Kind' });
    });
    const response = await crash(new Request(`${ORIGIN}/api/v1/x`));
    expect(response.status).toBe(500);
    const body = await response.json();
    const requestId = response.headers.get('x-request-id') ?? '';
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.error.code).toBe('INTERNAL_ERROR');
    // No short reference exists: the long request id stands in for it.
    expect(body.error.message).toBe(`Something went wrong. Reference: ${requestId}`);
    expect(body.error.details).toEqual([{ field: 'reference', code: requestId, message: requestId }]);
    expect(JSON.stringify(body)).not.toContain('secret internals');
  });

  it('parses query and params', async () => {
    const show = route(
      { auth: 'public', params: z.object({ id: z.uuid() }), query: z.object({ page: z.coerce.number().int().min(1) }) },
      async ({ params, query }) => ({
        data: { id: params.id, page: query.page },
      }),
    );
    const id = '0195f0c0-0000-7000-8000-000000000001';
    const ok = await show(new Request(`${ORIGIN}/api/v1/x/${id}?page=2`), { params: Promise.resolve({ id }) });
    expect(await ok.json()).toEqual({ data: { id, page: 2 } });
    const bad = await show(new Request(`${ORIGIN}/api/v1/x/nope?page=0`), { params: Promise.resolve({ id: 'nope' }) });
    expect((await bad.json()).error.details.map((d: { field: string }) => d.field)).toEqual(['params.id']);
  });
});
