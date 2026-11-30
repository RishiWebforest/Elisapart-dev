// SA-13 Audit search (/settings/audit; slice 2d, AU-1 to AU-4). The Super Admin searches every hotel,
// the entries without a hotel and the access log; a hotel director the hotels where he holds the audit
// right (decision 8 of 25 Nov 2026). Someone who holds only "view as user" is sent to that tab.
import { ACCESS_KINDS, AUDIT_ACTIONS, AUDIT_MODULES, auditReach, searchAudit } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { redirect } from 'next/navigation';
import { requirePage } from '@/server/pages';
import { AuditSearch } from './audit-search';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('audit');
  return { title: `${t('title')} · ELISAPART` };
}

export default async function Page() {
  const { ctx, overview } = await requirePage();
  const viewAs = ctx.grants.group.get('admin.view_as');
  const mayViewAs = viewAs !== undefined && viewAs.missing.length === 0 && viewAs.scopes.length > 0;
  const status = ctx.grants.group.get('admin.system_status_view');
  const mayStatus = status !== undefined && status.missing.length === 0 && status.scopes.length > 0;
  const reach = auditReach(ctx);
  if (!reach) redirect('/settings/view-as');
  const first = await searchAudit(ctx, {});
  const units = (overview.units ?? [])
    .filter((unit) => reach.central || reach.units.includes(unit.id))
    .map((unit) => ({ id: unit.id, label: unit.shortName }));
  return (
    <AuditSearch
      initial={JSON.parse(JSON.stringify(first))}
      units={units}
      modules={[...AUDIT_MODULES]}
      actions={[...AUDIT_ACTIONS]}
      accessKinds={[...ACCESS_KINDS]}
      mayViewAs={mayViewAs && !ctx.viewAs}
      mayStatus={mayStatus && !ctx.viewAs}
    />
  );
}
