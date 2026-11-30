// PUT /api/v1/uploads/:id/content: step 2 of an upload (slice 2c, UP-2): the bytes of the file, as they
// are (no form encoding). They must be what step 1 announced. Answers the file (201); the same again
// returns it. UP-6 (review 04, F-11): the upload is checked before a byte of its content is read (it was
// announced by this person, is still open, the person may upload there), and at most the announced size
// is read: more answers 413.
import { uploadContent, uploadExpectation } from '@elisapart/core';
import { idParams } from '@/server/auth-schemas';
import { readBytes, route } from '@/server/route';

/** The transport's ceiling: the largest value the size setting allows. The setting itself is checked in step 1. */
const CEILING = 104_857_600;

export const PUT = route({ auth: 'session', params: idParams, maxBodyBytes: CEILING }, async ({ ctx, params, request }) => {
  const expected = await uploadExpectation(ctx, params.id);
  // Sent before and finished: the file is answered without reading the content again.
  const bytes = expected.done ? Buffer.alloc(0) : await readBytes(request, Math.min(expected.sizeBytes, CEILING), { expected: true });
  return { data: await uploadContent(ctx, params.id, bytes), status: 201 };
});
