// Request schemas shared by the admin routes of slice 1b.
import { z } from 'zod';

export const day = z.iso.date();
export const unitCode = z.string().regex(/^[A-Z]{3}$/, 'three capital letters');
export const hexColour = z.string().regex(/^#[0-9A-Fa-f]{6}$/, '#RRGGBB');
export const reason = z.string().trim().min(1).max(500);
export const stage = z.enum(['OFF', 'TEST', 'PILOT', 'PRODUCTION']);
export const unitRowParams = z.object({ id: z.uuid(), row: z.string().regex(/^[a-z-]{2,40}$/) });
