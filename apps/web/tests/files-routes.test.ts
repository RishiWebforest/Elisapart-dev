// The routes of files (slice 2c; review 04, F-11): the content of an upload is read only after the upload
// was checked, and never beyond what was announced (UP-6); a download is always a download the browser
// neither runs nor shows inside the portal (FL-9). The rules of files are tested in packages/core.
import { createHash } from 'node:crypto';
import { announceUpload, buildAuthContext, clearGrantCache, createTask, disconnectDb, newId } from '@elisapart/core';
import { stopSenderBoss } from '@elisapart/core/jobs';
import { assignRole, createUnit, createUserWithPassword, dayFromToday, ownerPool, ownerQuery, scanUploads } from '@elisapart/core/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { POST as passwordSignIn } from '../app/api/v1/auth/password/route';
import { GET as getContent } from '../app/api/v1/files/[id]/versions/[no]/content/route';
import { PUT as putContent } from '../app/api/v1/uploads/[id]/content/route';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery';
const pool = ownerPool();
let unit: string;
let director: { cookie: string; id: string };
let anna: { cookie: string; id: string };
let ben: { cookie: string; id: string };
let elsewhere: { cookie: string; id: string };

const jsonRequest = (method: string, path: string, cookie?: string, body?: unknown) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function signedIn(role: string, unitId?: string) {
  const user = await createUserWithPassword(PASSWORD);
  await assignRole(user.id, role, unitId);
  const response = await passwordSignIn(jsonRequest('POST', '/api/v1/auth/password', undefined, { email: user.email, password: PASSWORD }));
  const cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { cookie, id: user.id };
}
const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const errorOf = async (response: Response) => ((await response.json()) as { error: { code: string } }).error.code;
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const pdf = (seed = newId()) => Buffer.from(`%PDF-1.7\n% ${seed}\n%%EOF\n`);

/**
 * A body that says how much of it was asked for. Nothing is produced before the reader asks (no buffer
 * ahead), so `read` stays 0 when a route answers without touching the content.
 */
function watchedBody(bytes: Buffer, pieceSize = 16) {
  const state = { read: 0 };
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (offset >= bytes.length) return controller.close();
        const piece = bytes.subarray(offset, offset + pieceSize);
        offset += piece.length;
        state.read += piece.length;
        controller.enqueue(piece);
      },
    },
    { highWaterMark: 0 },
  );
  return { state, stream };
}
function send(
  uploadId: string,
  cookie: string | undefined,
  body: ReadableStream<Uint8Array> | Buffer,
  headers: Record<string, string> = {},
) {
  const request = new Request(`${ORIGIN}/api/v1/uploads/${uploadId}/content`, {
    method: 'PUT',
    headers: { origin: ORIGIN, 'content-type': 'application/octet-stream', ...(cookie ? { cookie } : {}), ...headers },
    body: body instanceof Buffer ? new Uint8Array(body) : body,
    duplex: 'half',
  } as RequestInit);
  return putContent(request, params({ id: uploadId }));
}
async function announced(userId: string, bytes: Buffer, fileName = 'beleg.pdf') {
  const task = await createTask(await buildAuthContext(director.id), newId(), {
    unitId: unit,
    title: `Ablage ${newId().slice(-6)}`,
    assigneeUserId: userId,
    dueOn: dayFromToday(2),
  });
  const id = newId();
  const result = await announceUpload(await buildAuthContext(userId), id, {
    fileName,
    sizeBytes: bytes.length,
    sha256: sha(bytes),
    target: { recordType: 'Task', recordId: task.id },
    onDuplicate: 'new',
  });
  if (result.status !== 'ready') throw new Error(result.status);
  return id;
}

beforeAll(async () => {
  unit = await createUnit('DVA');
  const other = await createUnit('DVB');
  director = await signedIn('LA', unit);
  anna = await signedIn('EMP', unit);
  ben = await signedIn('EMP', unit);
  elsewhere = await signedIn('LA', other);
});
beforeEach(() => clearGrantCache());
afterAll(async () => {
  await pool.end();
  await stopSenderBoss();
  await disconnectDb();
});

describe('PUT /uploads/:id/content: checked before the content is read (UP-6)', () => {
  it('not signed in, never announced, announced by someone else: refused, and not a byte was read', async () => {
    const bytes = pdf();
    const id = await announced(anna.id, bytes);

    const anonymous = watchedBody(bytes);
    expect((await send(id, undefined, anonymous.stream)).status).toBe(401);
    expect(anonymous.state.read).toBe(0);

    const unknown = watchedBody(bytes);
    const never = await send(newId(), anna.cookie, unknown.stream);
    expect([never.status, await errorOf(never)]).toEqual([404, 'NOT_FOUND']);
    expect(unknown.state.read).toBe(0);

    const foreign = watchedBody(bytes);
    const notMine = await send(id, ben.cookie, foreign.stream);
    expect([notMine.status, await errorOf(notMine)]).toEqual([404, 'NOT_FOUND']);
    expect(foreign.state.read).toBe(0);

    // The one who announced it sends it: accepted.
    expect((await send(id, anna.cookie, bytes)).status).toBe(201);
  });

  it('the time of the upload ran out, or the right to upload is gone: refused, and not a byte was read', async () => {
    const bytes = pdf();
    const late = await announced(anna.id, bytes);
    await ownerQuery(pool, `UPDATE upload_sessions SET expires_at = now() - interval '1 minute' WHERE id = $1`, [late]);
    const body = watchedBody(bytes);
    const expired = await send(late, anna.cookie, body.stream);
    expect([expired.status, await errorOf(expired)]).toEqual([409, 'INVALID_STATE']);
    expect(body.state.read).toBe(0);

    // Someone who announced an upload and then lost the role that let them upload.
    const leaver = await signedIn('EMP', unit);
    const other = pdf();
    const open = await announced(leaver.id, other);
    await ownerQuery(pool, `DELETE FROM role_assignments WHERE user_id = $1`, [leaver.id]);
    clearGrantCache();
    const second = watchedBody(other);
    const denied = await send(open, leaver.cookie, second.stream);
    expect(denied.status).toBe(403);
    expect(second.state.read).toBe(0);
  });

  it('more than was announced: refused by the announced length without reading; without a length, reading stops at the announced size', async () => {
    const bytes = pdf();
    const id = await announced(anna.id, bytes);
    const flood = Buffer.alloc(200_000, 65);

    // The request says how long it is: longer than announced, so nothing is read.
    const told = watchedBody(flood);
    const byLength = await send(id, anna.cookie, told.stream, { 'content-length': String(flood.length) });
    expect([byLength.status, await errorOf(byLength)]).toEqual([413, 'PAYLOAD_TOO_LARGE']);
    expect(told.state.read).toBe(0);

    // The request does not say: reading stops with the first piece past the announced size.
    const untold = watchedBody(flood, 64);
    const byReading = await send(id, anna.cookie, untold.stream);
    expect([byReading.status, await errorOf(byReading)]).toEqual([413, 'PAYLOAD_TOO_LARGE']);
    expect(untold.state.read).toBeLessThanOrEqual(bytes.length + 64);

    // The upload is still open: the announced content is accepted, and the same request again answers the
    // file without reading the content a second time.
    const first = await send(id, anna.cookie, bytes);
    expect(first.status).toBe(201);
    const fileId = ((await first.json()) as { data: { id: string } }).data.id;
    const again = watchedBody(bytes);
    const repeated = await send(id, anna.cookie, again.stream);
    expect(repeated.status).toBe(201);
    expect(((await repeated.json()) as { data: { id: string } }).data.id).toBe(fileId);
    expect(again.state.read).toBe(0);
  });

  it('content that is not what was announced is refused', async () => {
    const bytes = pdf();
    const id = await announced(anna.id, bytes);
    const other = Buffer.from(bytes);
    other[other.length - 2] = 88;
    const wrong = await send(id, anna.cookie, other);
    expect([wrong.status, await errorOf(wrong)]).toEqual([422, 'UPLOAD_MISMATCH']);
  });
});

describe('GET /files/:id/versions/:no/content: always a download (FL-4, FL-5, FL-9)', () => {
  it('not before the virus check; then the bytes, with the headers that keep the browser from running them; only for who sees the file', async () => {
    const bytes = pdf();
    const id = await announced(anna.id, bytes, 'Prüfbericht März "final".pdf');
    const made = await send(id, anna.cookie, bytes);
    const fileId = ((await made.json()) as { data: { id: string } }).data.id;
    const get = (cookie?: string, no = '1') =>
      getContent(jsonRequest('GET', `/api/v1/files/${fileId}/versions/${no}/content`, cookie), params({ id: fileId, no }));

    const early = await get(anna.cookie);
    expect([early.status, await errorOf(early)]).toEqual([409, 'FILE_NOT_READY']);
    await scanUploads();

    const response = await get(anna.cookie);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-length')).toBe(String(bytes.length));
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-request-id')).toBeTruthy();
    // An attachment, with a plain name for old browsers and the real one beside it; quotes cannot end the name.
    const disposition = response.headers.get('content-disposition') ?? '';
    expect(disposition.startsWith('attachment; filename="Pr_fbericht M_rz _final_.pdf"; ')).toBe(true);
    expect(disposition).toContain(`filename*=UTF-8''${encodeURIComponent('Prüfbericht März "final".pdf')}`);

    expect((await get()).status).toBe(401);
    const stranger = await get(elsewhere.cookie);
    expect([stranger.status, await errorOf(stranger)]).toEqual([404, 'NOT_FOUND']);
    expect((await get(anna.cookie, '7')).status).toBe(404);
    const bad = await getContent(
      jsonRequest('GET', `/api/v1/files/${fileId}/versions/x/content`, anna.cookie),
      params({ id: fileId, no: 'x' }),
    );
    expect(bad.status).toBe(400);
  });
});
