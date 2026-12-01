// EMP-21 Pay & documents (/documents, build step 3, part 2): the person's own documents marked for them
// and their own uploads (PF-2, PF-4). Payroll documents join with build step 9.
import { myDocuments } from '@elisapart/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePage } from '@/server/pages';
import { MyDocumentsPage } from './my-documents';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('nav');
  return { title: `${t('documents')} · ELISAPART` };
}

export default async function Page() {
  const { ctx } = await requirePage();
  const documents = await myDocuments(ctx);
  return <MyDocumentsPage data={JSON.parse(JSON.stringify(documents))} employee={ctx.principal.employeeId !== null} />;
}
