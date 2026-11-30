'use client';
// COM-21 My data & privacy (slice 2g part 2; DP-1 to DP-4). What is stored about the person (their
// account, roles, since when), the confirmations they were asked for, the privacy contact, that access to
// sensitive areas is logged, and "Request my data" with its state: requested on … · answer by …,
// withdrawn, answered.
import type { AccountProfile, MyPrivacy } from '@elisapart/core';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge } from '@/components/admin/badge';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api';
import { formatDate, formatDay } from '@/lib/format';
import { newId } from '@/lib/ids';
import { textIn } from '@/lib/text-in';

export function PrivacyPage({ profile, privacy }: { profile: AccountProfile; privacy: MyPrivacy }) {
  const t = useTranslations('privacy');
  const tAccount = useTranslations('account');
  const locale = useLocale();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const request = privacy.request;

  async function ask() {
    setBusy(true);
    setProblem(null);
    try {
      await api(`/account/data-requests/${newId()}`, { method: 'PUT' });
      router.refresh();
    } catch (error) {
      setProblem(error instanceof ApiError && error.code === 'DUPLICATE' ? t('error-open') : t('error'));
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!request) return;
    setBusy(true);
    setProblem(null);
    try {
      await api(`/account/data-requests/${request.id}/withdraw`, { method: 'POST', body: { version: request.version } });
      router.refresh();
    } catch {
      setProblem(t('error'));
    } finally {
      setBusy(false);
    }
  }

  const scopeOf = (role: AccountProfile['roles'][number]) =>
    role.unit ?? role.unitGroup ?? (role.scope === 'GROUP_WIDE' ? tAccount('scope-group') : tAccount('scope-all-hotels'));
  const ackState = (state: MyPrivacy['acknowledgments'][number]['state']) =>
    state === 'CONFIRMED' ? (
      <Badge tone="success">{t('ack-confirmed')}</Badge>
    ) : state === 'CANCELLED' ? (
      <Badge tone="neutral">{t('ack-cancelled')}</Badge>
    ) : (
      <Badge tone="warning">{t('ack-open')}</Badge>
    );

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader title={t('my-data-privacy')} subtitle={t('what-is-stored-about-you-now')} />
      {problem ? <Alert tone="danger" title={problem} /> : null}

      <Panel title={t('your-key-data')}>
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[12rem_1fr]">
          <dt className="text-fg-muted">{t('name')}</dt>
          <dd>
            {profile.firstName} {profile.lastName}
          </dd>
          <dt className="text-fg-muted">{tAccount('email')}</dt>
          <dd className="break-all">{profile.email}</dd>
          <dt className="text-fg-muted">{t('roles')}</dt>
          <dd>
            {profile.roles.length === 0
              ? '–'
              : profile.roles.map((role, index) => (
                  <span key={`${role.role.key}-${index}`} className="block">
                    {textIn(role.role.name, locale)} · {scopeOf(role)}
                  </span>
                ))}
          </dd>
          <dt className="text-fg-muted">{t('stored-since')}</dt>
          <dd>{formatDate(new Date(profile.createdAt))}</dd>
        </dl>
        <p className="text-xs text-fg-muted">{t('more-with-personnel-file')}</p>
      </Panel>

      <Panel title={t('your-acknowledgments')}>
        {privacy.acknowledgments.length === 0 ? <p className="text-sm text-fg-muted">{t('no-acknowledgments')}</p> : null}
        <ul className="flex flex-col gap-2 empty:hidden">
          {privacy.acknowledgments.map((row) => (
            <li key={row.id} className="flex flex-wrap items-start gap-3 rounded-md border border-border px-4 py-3 text-sm">
              <div className="min-w-0 flex-1">
                <p className="font-medium break-words">
                  {row.title}
                  {row.version !== null ? <span className="text-fg-muted"> · {t('version', { version: row.version })}</span> : null}
                </p>
                <p className="text-xs text-fg-muted">
                  {t('asked-on', { date: formatDate(new Date(row.requestedAt)) })}
                  {row.confirmedAt ? ` · ${t('confirmed-on', { date: formatDate(new Date(row.confirmedAt)) })}` : ''}
                </p>
              </div>
              {ackState(row.state)}
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title={t('privacy')}>
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[12rem_1fr]">
          <dt className="text-fg-muted">{t('contact')}</dt>
          <dd className="break-words">
            {privacy.contact.name || privacy.contact.email ? (
              <>
                {privacy.contact.name}
                {privacy.contact.name && privacy.contact.email ? ' · ' : ''}
                {privacy.contact.email ? (
                  <a className="text-fg-brand underline" href={`mailto:${privacy.contact.email}`}>
                    {privacy.contact.email}
                  </a>
                ) : null}
              </>
            ) : (
              t('contact-central')
            )}
          </dd>
          <dt className="text-fg-muted">{t('access-export')}</dt>
          <dd>{t('request-answer-within', { days: privacy.answerDays })}</dd>
          <dt className="text-fg-muted">{t('access')}</dt>
          <dd>{t('no-feed-of-who-views')}</dd>
        </dl>
        <div data-testid="data-request" className="flex flex-col gap-3 border-t border-border pt-4">
          {request?.state === 'OPEN' ? (
            <>
              <Alert tone="info" title={t('requested-title')}>
                {t('requested-text', { date: formatDay(request.receivedOn), answerBy: formatDay(request.answerBy) })}
              </Alert>
              {request.source === 'PORTAL' ? (
                <div>
                  <Button variant="outline" disabled={busy} onClick={() => void withdraw()}>
                    {t('withdraw')}
                  </Button>
                </div>
              ) : null}
            </>
          ) : (
            <>
              {request?.state === 'ANSWERED' && request.answeredOn ? (
                <Alert tone="success" title={t('answered-title')}>
                  {t('answered-text', { date: formatDay(request.answeredOn) })}
                </Alert>
              ) : null}
              {request?.state === 'WITHDRAWN' ? <p className="text-sm text-fg-muted">{t('withdrawn-text')}</p> : null}
              <div>
                <Button variant="outline" disabled={busy} onClick={() => void ask()}>
                  {t('request-data-access')}
                </Button>
              </div>
            </>
          )}
        </div>
      </Panel>
    </div>
  );
}
