// A page that fails on purpose (/settings/system/test-error, slice 2h): opened from "Make a test error" on
// System status by who may see it, to prove that a failed page is kept, grouped and shows its reference.
import { systemStatus } from '@elisapart/core';
import { orNotFound } from '@/server/admin-page';
import { pageContext, requirePageSession } from '@/server/session';

export const dynamic = 'force-dynamic';

export default async function Page() {
  const { session } = await requirePageSession();
  const ctx = await pageContext(session);
  // The right to see System status; everyone else gets "page not found".
  await orNotFound(() => systemStatus(ctx));
  throw new Error('Test error made on System status (page)');
}
