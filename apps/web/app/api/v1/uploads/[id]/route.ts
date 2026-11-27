// PUT /api/v1/uploads/:id: step 1 of an upload (slice 2c, UP-1 to UP-3): name, size, fingerprint and
// where the file goes. Refuses what is too large or of a kind not allowed before a byte travels, and
// offers a file with the same content that the person may see. Safe to repeat with the same id.
import { announceUpload } from '@elisapart/core';
import { z } from 'zod';
import { newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

const body = z.object({
  fileName: z.string().min(1).max(400),
  sizeBytes: z.number().int().min(0),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  target: z.union([
    z.object({ recordType: z.string().max(40), recordId: z.string().max(64), purpose: z.string().max(30).optional() }),
    z.object({ fileId: z.uuid() }),
  ]),
  title: z.string().max(200).nullable().optional(),
  tags: z.array(z.string().max(100)).max(50).optional(),
  note: z.string().max(500).nullable().optional(),
  source: z.enum(['UPLOAD', 'CAMERA']).optional(),
  documentTypeId: z.uuid().nullable().optional(),
  validUntil: z.string().max(10).nullable().optional(),
  onDuplicate: z.enum(['ask', 'link', 'new']).optional(),
});

export const PUT = route({ auth: 'session', params: newIdParams, body }, async ({ ctx, params, body }) => {
  const result = await announceUpload(ctx, params.id, body);
  return { data: result, status: result.status === 'linked' ? 201 : 200 };
});
