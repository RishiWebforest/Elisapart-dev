// The guard of a page of the menu (rule N-1): the same check that put the page into the menu decides
// whether it opens, for the hotel the person looks at. A refusal answers 403 and shows the "no access"
// or "module not enabled" page (app/(app)/forbidden.tsx). Single records keep answering "not found"
// (orNotFound), so nothing reveals that a record exists.
import { accessToPath, type AuthContext } from '@elisapart/core';
import { forbidden } from 'next/navigation';
import { pageContext, requirePageSession, type PageSession } from './session';

export async function requirePage(): Promise<PageSession & { ctx: AuthContext }> {
  const page = await requirePageSession();
  const ctx = await pageContext(page.session);
  const { access } = await accessToPath(ctx, page.path, page.overview.session.activeUnitId ?? null);
  if (access !== 'ok') forbidden();
  return { ...page, ctx };
}
