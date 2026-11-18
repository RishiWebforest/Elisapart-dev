// Input shapes shared by the link routes.
import { z } from 'zod';

/** The secret of an e-mailed link (base64url of 32 random bytes). */
export const linkToken = z.string().regex(/^[A-Za-z0-9_-]{20,100}$/);

export const newPassword = { password: z.string().min(1).max(1024), passwordRepeat: z.string().max(1024) };

export const idParams = z.object({ id: z.uuid() });
