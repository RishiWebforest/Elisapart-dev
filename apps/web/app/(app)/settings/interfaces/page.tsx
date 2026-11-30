// SA-12 Interfaces (/settings/interfaces, slice 2h part 2; IF-1 to IF-8, decisions D-1 to D-3): the
// services the portal works with, each with its state from the regular checks. The Super Admin sees
// and changes them; a hotel director sees the list.
import { listInterfaces } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { orNotFound } from '@/server/admin-page';
import { requirePage } from '@/server/pages';
import { InterfacesPage } from './interfaces-page';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('interfaces')} · ELISAPART` };
}

const STATES = ['ACTIVE', 'ERROR', 'UNKNOWN', 'MANUAL', 'INACTIVE'] as const;

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const one = (name: string) => (typeof raw[name] === 'string' ? raw[name] : undefined);
  const { ctx } = await requirePage();
  // Every interface the reader may see: the banners and the hotel filter need them all; the list is short.
  const interfaces = await orNotFound(() => listInterfaces(ctx));
  const group = ctx.grants.group;
  const holds = (key: string) => {
    const info = group.get(key);
    return info !== undefined && info.missing.length === 0 && info.scopes.length > 0;
  };
  return (
    <InterfacesPage
      key={one('open') ?? 'list'}
      interfaces={JSON.parse(JSON.stringify(interfaces))}
      query={{ hotel: one('hotel') ?? null, state: STATES.find((value) => value === one('state')?.toUpperCase()) ?? null }}
      open={one('open') ?? null}
      tabs={{ processors: holds('admin.processors_manage') }}
      status={holds('admin.system_status_view')}
      now={ctx.now.toISOString()}
    />
  );
}
