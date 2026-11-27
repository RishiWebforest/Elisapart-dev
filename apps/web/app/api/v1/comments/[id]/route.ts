// /api/v1/comments/:id (slice 2d, COM-15). PUT writes a comment under the id the page made (CM-2; the
// same again returns it); PATCH changes its text, category or mentions within the edit window (CM-3).
import { COMMENT_CATEGORIES, editComment, writeComment } from '@elisapart/core';
import { z } from 'zod';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const params = z.object({ id: z.string().max(64) });
// A new comment's id is made by the page, as every new record's (UUID v7).
const newParams = newIdParams;
const category = z.enum(COMMENT_CATEGORIES).nullable().optional();
const mentions = z.array(z.string().max(64)).max(20).optional();

const write = z.object({
  record: z.object({ type: z.string().regex(/^[A-Z][A-Za-z]{1,40}$/), id: z.string().max(64) }),
  body: z.string().max(20_000),
  category,
  mentions,
  correctsId: z.string().max(64).nullable().optional(),
});

const edit = z.object({ version: z.number().int().min(1), body: z.string().max(20_000), category, mentions });

export const PUT = route({ auth: 'session', params: newParams, body: write }, async ({ ctx, params, body }) => ({
  data: await writeComment(ctx, params.id, body),
  status: 201,
}));

export const PATCH = route({ auth: 'session', params, body: edit }, async ({ ctx, params, body }) => ({
  data: await editComment(ctx, params.id, body),
}));
