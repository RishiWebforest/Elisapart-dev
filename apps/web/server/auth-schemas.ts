// Input shapes shared by the link routes.
import { z } from 'zod';

/** The secret of an e-mailed link (base64url of 32 random bytes). */
export const linkToken = z.string().regex(/^[A-Za-z0-9_-]{20,100}$/);

export const newPassword = { password: z.string().min(1).max(1024), passwordRepeat: z.string().max(1024) };

export const idParams = z.object({ id: z.uuid() });
/** X-4: a record is created under an id the client made, and only a UUID version 7 (time-ordered) is taken. */
export const newId = z.uuidv7();
export const newIdParams = z.object({ id: newId });
