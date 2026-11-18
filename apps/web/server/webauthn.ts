// Shapes of the WebAuthn messages the browser sends (from @simplewebauthn/browser). Only the outline
// is checked here; the content is verified cryptographically in core.
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { z } from 'zod';

const base64url = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(8192);
const credential = {
  id: base64url,
  rawId: base64url,
  type: z.literal('public-key'),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
};

export const assertionSchema = z
  .object({
    ...credential,
    response: z.object({ clientDataJSON: base64url, authenticatorData: base64url, signature: base64url, userHandle: base64url.optional() }),
  })
  .transform((value) => value as AuthenticationResponseJSON);

export const attestationSchema = z
  .object({
    ...credential,
    response: z.looseObject({ clientDataJSON: base64url, attestationObject: base64url, transports: z.array(z.string()).optional() }),
  })
  .transform((value) => value as RegistrationResponseJSON);

export const verifyBody = z.object({ challengeId: z.uuid(), response: assertionSchema });
