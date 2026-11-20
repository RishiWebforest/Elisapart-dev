// COM-03 Session lock (/lock). The app sends a locked session here (423) with ?next=<path>.
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LockScreen } from './lock-screen';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth');
  return { title: `${t('unlock')} · ELISAPART` };
}

export default async function LockPage({ searchParams }: { searchParams: Promise<{ next?: string; unsaved?: string }> }) {
  const { next, unsaved } = await searchParams;
  return <LockScreen next={next} unsaved={unsaved === '1'} />;
}
