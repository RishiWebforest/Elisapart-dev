// Home. Built from what exists today: the person's tasks for today, and for those who administer,
// the numbers of employees, accounts and hotels. The designed start pages (EMP-01, ADM-01) come with
// the modules they show (build step 11).
import {
  isAppError,
  isUuid,
  listAccounts,
  listEmployees,
  listTasks,
  listUnits,
  myOpenActions,
  myOpenShiftChanges,
  myRepresentations,
  myReturnSummary,
} from '@elisapart/core';
import { ArrowRight, Building2, CircleCheck, Contact, Users } from 'lucide-react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { ListEmpty } from '@/components/admin/list-empty';
import { OpenActions } from '@/components/acknowledgments/open-actions';
import { InstallHint } from '@/components/app/install-hint';
import { MyRepresentations } from '@/components/representation/my-representations';
import { ReturnSummary } from '@/components/representation/return-summary';
import { ShiftChangeActions } from '@/components/roster/shift-change-actions';
import { buttonVariants } from '@/components/ui/button';
import { pageContext, requirePageSession } from '@/server/session';
import { DuePill } from './tasks/task-bits';

/** A part of the page the person may not see, or that fails, is left out: Home always opens. */
async function optional<T>(holds: boolean, load: () => Promise<T>): Promise<T | null> {
  if (!holds) return null;
  try {
    return await load();
  } catch (error) {
    if (isAppError(error)) return null;
    throw error;
  }
}

function Tile({ href, icon, title, children }: { href: string; icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <Link href={href} className="flex items-start gap-3 rounded-lg border border-border bg-surface p-4 hover:border-border-control">
      <span className="mt-0.5 text-fg-brand [&_svg]:size-5">{icon}</span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">{title}</span>
        <span className="text-sm text-fg-muted">{children}</span>
      </span>
    </Link>
  );
}

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const confirm = (await searchParams).confirm;
  const t = await getTranslations('shell');
  const tHome = await getTranslations('home');
  const { session, overview } = await requirePageSession();
  const ctx = await pageContext(session);
  const units = overview.units ?? [];
  const unitId = (units.length === 1 ? units[0] : units.find((u) => u.id === overview.session.activeUnitId))?.id ?? null;
  const holds = (key: string) =>
    Object.entries(overview.permissions ?? {}).some(([scope, keys]) => scope !== 'group' && keys.includes(key));
  // N-3: with the display filter on "Personal" the administration numbers are put away, as in the menu.
  const admin = overview.user.displayFilter !== 'PERSONAL';
  const administers = (key: string) => admin && holds(key);

  // COM-33 (step 3, part 3, RS-2): a return summary waiting comes before Home, until it is confirmed.
  const summary = await optional(true, () => myReturnSummary(ctx));
  if (summary) return <ReturnSummary summary={JSON.parse(JSON.stringify(summary))} />;
  const representing = await optional(true, () => myRepresentations(ctx));

  const [actions, shiftChanges, today, overdue, employees, accounts, hotels] = await Promise.all([
    optional(true, () => myOpenActions(ctx)),
    // Step 5, part 2 (decision 8): shift changes waiting for the person's confirmation.
    optional(holds('roster.acknowledge_own'), () => myOpenShiftChanges(ctx)),
    optional(holds('tasks.view'), () => listTasks(ctx, { tab: 'today', unitId, limit: 5 })),
    optional(holds('tasks.view'), () => listTasks(ctx, { tab: 'overdue', unitId, limit: 5 })),
    optional(administers('hr.employee_edit'), () => listEmployees(ctx, { unitId, limit: 1 })),
    optional(administers('admin.users_view'), () => listAccounts(ctx, { filter: 'ALL', page: 1, limit: 1 })),
    optional(administers('admin.settings_view'), () => listUnits(ctx)),
  ]);
  const tasks = [...(overdue?.items ?? []), ...(today?.items ?? [])].slice(0, 6);
  const hotelRows = hotels?.units.filter((unit) => unit.type === 'HOTEL') ?? [];
  const stageSum = (stage: 'PRODUCTION' | 'PILOT') => hotelRows.reduce((sum, unit) => sum + (unit.rowsByStage[stage] ?? 0), 0);
  const tiles = employees || accounts || hotels;

  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <h1 className="text-2xl font-semibold">{t('welcome', { name: overview.viewAs?.targetName ?? overview.user.displayName })}</h1>
      {/* COM-05 install hint, once per device; not in a view as another person. */}
      {overview.viewAs ? null : <InstallHint />}
      {/* Slice 2d (AK-2): requests to confirm, overdue first; a message opens its dialog. */}
      <OpenActions
        initial={JSON.parse(JSON.stringify(actions ?? []))}
        openId={typeof confirm === 'string' && isUuid(confirm) ? confirm : null}
      />
      <ShiftChangeActions changes={JSON.parse(JSON.stringify(shiftChanges ?? []))} />
      {/* RE-4 (step 3, part 3): who the person stands in for now, with that person's open tasks. */}
      {representing && representing.length > 0 ? <MyRepresentations rows={JSON.parse(JSON.stringify(representing))} /> : null}

      {today ? (
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold">{tHome('today-heading')}</h2>
            {/* With nothing at all the block below says so; the line is kept for what it adds. */}
            {tasks.length > 0 || today.counts['for-review'] > 0 ? (
              <p className="text-sm text-fg-muted">
                {tHome('tasks-today', { count: today.counts.today })}
                {today.counts.overdue > 0 ? ` · ${tHome('tasks-overdue', { count: today.counts.overdue })}` : ''}
                {today.counts['for-review'] > 0 ? ` · ${tHome('tasks-for-review', { count: today.counts['for-review'] })}` : ''}
              </p>
            ) : null}
          </div>
          {tasks.length === 0 ? (
            <ListEmpty
              on="page"
              icon={CircleCheck}
              title={tHome('nothing-today')}
              action={
                <Link href="/tasks" className={buttonVariants({ variant: 'outline', size: 'small' })}>
                  {tHome('open-tasks')}
                </Link>
              }
            />
          ) : null}
          <ul className="flex flex-col gap-2 empty:hidden">
            {tasks.map((task) => (
              <li key={task.id}>
                <Link
                  href={`/tasks/${task.id}`}
                  className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-surface px-4 py-3 hover:border-border-control"
                >
                  <span className="min-w-0 flex-1 basis-48">
                    <span className="line-clamp-2 font-medium">{task.title}</span>
                    <span className="block truncate text-xs text-fg-muted">
                      {task.number} · {task.createdBy.displayName}
                    </span>
                  </span>
                  <DuePill task={task} />
                </Link>
              </li>
            ))}
          </ul>
          {tasks.length > 0 ? (
            <Link href="/tasks" className="inline-flex items-center gap-1 self-start text-sm font-medium text-fg-brand hover:underline">
              {tHome('open-tasks')}
              <ArrowRight aria-hidden className="size-4 rtl:rotate-180" />
            </Link>
          ) : null}
        </section>
      ) : null}

      {tiles ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">{tHome('overview-heading')}</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {employees ? (
              <Tile href="/admin/employees" icon={<Contact aria-hidden />} title={tHome('tile-employees')}>
                {tHome('tile-employees-text', { active: employees.counts.active, leaving: employees.counts.exitScheduled })}
              </Tile>
            ) : null}
            {accounts ? (
              <Tile href="/settings/users" icon={<Users aria-hidden />} title={tHome('tile-accounts')}>
                {tHome('tile-accounts-text', { accounts: accounts.totals.accounts })}
              </Tile>
            ) : null}
            {hotels ? (
              <Tile href="/settings/rollout" icon={<Building2 aria-hidden />} title={tHome('tile-hotels')}>
                {tHome('tile-hotels-text', { hotels: hotelRows.length, live: stageSum('PRODUCTION'), pilot: stageSum('PILOT') })}
              </Tile>
            ) : null}
          </div>
        </section>
      ) : null}

      <p className="text-sm text-fg-muted">{tHome('more-coming')}</p>
    </div>
  );
}
