'use client';
// EMP-21: my documents. The payroll documents come with build step 9 (a note says so); the personnel
// documents marked for the person, and their own uploads, which they may remove until they are official.
import type { MyDocuments } from '@elisapart/core';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { PersonnelDocuments } from '@/components/personnel/personnel-documents';
import { Alert } from '@/components/ui/alert';

export function MyDocumentsPage({ data, employee }: { data: MyDocuments; employee: boolean }) {
  const t = useTranslations('personnel');
  const tNav = useTranslations('nav');
  const router = useRouter();
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader title={tNav('documents')} subtitle={t('my-subtitle')} />
      {!employee ? <Alert tone="info" title={t('no-employee')} /> : null}
      <Panel title={t('payroll-documents')}>
        <p className="text-sm text-fg-muted">{t('payroll-later')}</p>
      </Panel>
      <Panel title={t('personnel-documents')}>
        <PersonnelDocuments
          mode={{ kind: 'own' }}
          documents={data.documents}
          types={data.types}
          may={{ add: data.types.length > 0, internal: false }}
          onChanged={() => router.refresh()}
        />
      </Panel>
    </div>
  );
}
