// What every list to pick from takes (picker COM-30, rule PK-1): a search text, the marker of the part
// before, and how many to hand out.
import { z } from 'zod';

export const pickQuery = {
  q: z.string().trim().max(100).optional(),
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
};
