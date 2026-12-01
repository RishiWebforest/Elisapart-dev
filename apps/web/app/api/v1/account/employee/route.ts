// /api/v1/account/employee (step 3, COM-20, E-16): the person's own employee record (the salary held back
// until "Show"), and their own phone and address.
import { myEmployeeRecord, updateOwnContact } from '@elisapart/core';
import { z } from 'zod';
import { phone, version } from '@/server/hr-schemas';
import { route } from '@/server/route';

export const dynamic = 'force-dynamic';

const text = (max: number) => z.string().trim().max(max).nullable().optional();
const body = z.object({
  version,
  phone,
  addressStreet: text(120),
  addressPostalCode: text(12),
  addressCity: text(80),
  addressCountry: text(2),
});

export const GET = route({ auth: 'session' }, async ({ ctx }) => ({ data: await myEmployeeRecord(ctx) }));

export const PUT = route({ auth: 'session', body }, async ({ ctx, body }) => ({ data: await updateOwnContact(ctx, body) }));
