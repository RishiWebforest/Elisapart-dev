// /api/v1/admin/document-types/:id (slice 2c, DT-1): the file rules of a value of the list
// `document-type`: whether a validity date is not used, optional or required, and its retention
// category. Changed with the right that keeps the value (central or the hotel's own).
import { documentTypeRules, setDocumentTypeRules } from '@elisapart/core';
import { z } from 'zod';
import { idParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const body = z.object({
  validity: z.enum(['NONE', 'OPTIONAL', 'REQUIRED']),
  retentionCategory: z.string().max(40).nullable().optional(),
  personnel: z.boolean().optional(),
  sensitivity: z.enum(['NORMAL', 'DISCIPLINARY']).optional(),
  requiredAtOnboarding: z.boolean().optional(),
  version: z.number().int().min(0),
});

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({
  data: await documentTypeRules(ctx, params.id),
}));

export const PUT = route({ auth: 'session', params: idParams, body }, async ({ ctx, params, body }) => ({
  data: await setDocumentTypeRules(ctx, params.id, body),
}));
