// The filters of the audit search, as the address carries them (shared by the search, its people and
// the export of slice 2d-3).
import { z } from 'zod';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const auditQuery = z.object({
  from: day.optional(),
  to: day.optional(),
  unit: z.string().max(64).optional(),
  module: z.string().max(40).optional(),
  action: z.string().max(40).optional(),
  actor: z.string().max(80).optional(),
  q: z.string().max(100).optional(),
  cursor: z.string().max(200).optional(),
});

export const accessQuery = z.object({
  from: day.optional(),
  to: day.optional(),
  unit: z.string().max(64).optional(),
  person: z.string().max(64).optional(),
  kind: z.string().max(40).optional(),
  cursor: z.string().max(200).optional(),
});
