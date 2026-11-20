// /api/v1/admin/users/:id: one account (SA-04). PUT creates an invited account with a client id and
// its first roles (U-1…U-3, U-8, U-9); PATCH corrects name, address or language (version required).
import { createAccount, getAccount, updateAccount } from '@elisapart/core';
import { z } from 'zod';
import { accountKind, email, personName, roleAssignment } from '@/server/admin-schemas';
import { idParams, newIdParams } from '@/server/auth-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

export const GET = route({ auth: 'session', params: idParams }, async ({ ctx, params }) => ({ data: await getAccount(ctx, params.id) }));

const locale = z.enum(['de', 'en']);
const organisation = z.string().trim().max(120).nullable().optional();

const create = z.object({
  kind: accountKind,
  email,
  firstName: personName,
  lastName: personName,
  organisationName: organisation,
  locale: locale.optional(),
  assignments: z
    .array(roleAssignment.extend({ id: z.uuidv7() }))
    .max(30)
    .optional(),
});

export const PUT = route({ auth: 'session', params: newIdParams, body: create }, async ({ ctx, session, params, body }) => ({
  data: await createAccount(ctx, session, params.id, body),
  status: 201,
}));

const update = z.object({
  version: z.number().int().min(1),
  firstName: personName.optional(),
  lastName: personName.optional(),
  email: email.optional(),
  organisationName: organisation,
  locale: locale.optional(),
});

export const PATCH = route({ auth: 'session', params: idParams, body: update }, async ({ ctx, params, body }) => ({
  data: await updateAccount(ctx, params.id, body),
}));
