// GET /api/v1/errors/reference?digest=…: the short reference of the signed-in person's own failed page,
// by the framework's code the error page holds (slice 2h; ER-2). Someone else's failure is not found.
import { AppError, errorReferenceFor } from '@elisapart/core';
import { z } from 'zod';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const query = z.object({ digest: z.string().min(1).max(100) });

export const GET = route({ auth: 'session', query }, async ({ session, query }) => {
  const reference = await errorReferenceFor(session.userId, query.digest);
  if (!reference) throw new AppError('NOT_FOUND', 404, 'No reference for this failure.');
  return { data: { reference } };
});
