// SA-16 System status (/settings/system, slice 2h part 1; ER-1 to ER-9, PB-1 to PB-4): a tab of "Audit &
// Support". Errors grouped, the problem reports, the backups and restore tests (part 3; BK-1 to BK-6), the
// environment and the jobs.
import { listErrorGroups, listProblemReports, systemStatus } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { SystemStatusPage } from './system-status';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('system-status')} · ELISAPART` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : undefined);
  const page = (name: string) => Math.max(1, Number.parseInt(one(name) ?? '1', 10) || 1);
  const { ctx } = await requirePage();
  const errorState = one('errors') === 'completed' ? ('COMPLETED' as const) : ('OPEN' as const);
  const reportState = (['OPEN', 'IN_PROGRESS', 'COMPLETED'] as const).find((value) => value === one('reports')?.toUpperCase());
  const status = await orNotFound(() => systemStatus(ctx));
  const errors = await orNotFound(() => listErrorGroups(ctx, { state: errorState, page: page('ep'), limit: 10 }));
  const reports = await orNotFound(() => listProblemReports(ctx, { state: reportState, page: page('rp'), limit: 10 }));
  const group = ctx.grants.group;
  const holds = (key: string) => {
    const info = group.get(key);
    return info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
  };
  return (
    <SystemStatusPage
      status={JSON.parse(JSON.stringify(status))}
      errors={JSON.parse(JSON.stringify(errors))}
      reports={JSON.parse(JSON.stringify(reports))}
      query={{ errors: errorState, reports: reportState ?? null }}
      open={{ error: one('error') ?? null, report: one('report') ?? null }}
      tabs={{ audit: holds('admin.audit_search_central'), viewAs: holds('admin.view_as') && !ctx.viewAs }}
      viewing={Boolean(ctx.viewAs)}
    />
  );
}
