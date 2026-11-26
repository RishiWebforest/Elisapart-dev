// Request schemas of the master data routes (slice 2a part 3).
import { z } from 'zod';

export const listKey = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/);
export const valueLabel = z.string().trim().min(1).max(80);
export const valueSynonyms = z.array(z.string().trim().min(1).max(80)).max(20);
export const version = z.number().int().min(1);
