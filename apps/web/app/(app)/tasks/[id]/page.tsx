// COM-10 Task detail (/tasks/[id]).
import { getTask, isUuid, recordFiles } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { orNotFound } from '@/server/admin-page';
import { pageContext, requirePageSession } from '@/server/session';
import { TaskView } from './task-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('shell');
  return { title: `${t('task')} · ELISAPART` };
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const raw = await searchParams;
  // A search hit inside a file (slice 2f, SE-7): open it at its page.
  const file = typeof raw.file === 'string' && isUuid(raw.file) ? raw.file : null;
  const pageNo = typeof raw.page === 'string' ? Number.parseInt(raw.page, 10) : Number.NaN;
  if (!isUuid(id)) notFound();
  const { session, overview } = await requirePageSession();
  const ctx = await pageContext(session);
  const task = await orNotFound(() => getTask(ctx, id));
  const files = await recordFiles(ctx, 'Task', id);
  return (
    <TaskView
      task={JSON.parse(JSON.stringify(task))}
      userId={overview.user.id ?? ''}
      files={JSON.parse(JSON.stringify(files))}
      openFile={file ? { fileId: file, page: Number.isFinite(pageNo) && pageNo > 0 ? pageNo : null } : null}
    />
  );
}
