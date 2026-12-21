'use client';
// ADM-18's card "Home-Office-Freigaben" (frame 208:36056; build step 6, part 4, T-46, D-8): the hotel's people today,
// each with a switch for home office there (the right time.clock_home_office, given from now). Switching off asks for a
// reason. Someone without an account cannot clock from an own phone; one's own line cannot be switched.
import type { HomeOfficeLine } from '@elisapart/core';
import { User } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { textareaClass } from '@/components/admin/form';
import { ListRow } from '@/components/admin/list-row';
import { Panel } from '@/components/admin/panel';
import { Switch } from '@/components/admin/switch';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';

export function HomeOfficeCard({ hotelId, lines, mayEdit }: { hotelId: string; lines: HomeOfficeLine[]; mayEdit: boolean }) {
  const t = useTranslations('timesettings');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<HomeOfficeLine | null>(null);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>();

  function failed(error: unknown) {
    if (error instanceof ApiError && error.code === 'SELF_GRANT_NOT_ALLOWED') return t('home-office-self');
    if (error instanceof ApiError && error.code === 'INVALID_STATE') return t('home-office-no-account');
    if (error instanceof ApiError && error.code === 'NOT_FOUND') return t('home-office-gone');
    return t('home-office-failed');
  }

  async function send(line: HomeOfficeLine, allowed: boolean, why?: string) {
    if (busy) return;
    setBusy(line.employeeId);
    setProblem(null);
    try {
      await api(`/admin/time/home-office/${line.employeeId}`, {
        method: 'PUT',
        body: { unitId: hotelId, allowed, ...(why ? { reason: why } : {}) },
      });
      setRevoking(null);
      router.refresh();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'REASON_REQUIRED') setReasonError(t('home-office-reason-required'));
      else setProblem(failed(error));
    } finally {
      setBusy(null);
    }
  }

  const meta = (line: HomeOfficeLine) =>
    [
      !line.hasAccount
        ? t('home-office-without-account')
        : line.allowedSince
          ? t('home-office-allowed-since', { date: formatDate(new Date(line.allowedSince)) })
          : t('home-office-not-allowed'),
      !line.allowedSince && line.publishedHomeOfficeShifts > 0 ? t('home-office-shifts', { count: line.publishedHomeOfficeShifts }) : null,
    ]
      .filter(Boolean)
      .join(' · ');

  return (
    <Panel title={t('homeoffice-authorisations')}>
      <p className="text-xs text-fg-muted">{t('only-with-authorisation-and-a')}</p>
      {problem && !revoking ? <Alert tone="danger" title={problem} /> : null}
      {lines.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {lines.map((line) => {
            const name = `${line.firstName} ${line.lastName}`;
            return (
              <ListRow
                key={line.employeeId}
                data-home-office={line.employeeId}
                icon={<User />}
                title={name}
                meta={meta(line)}
                action={
                  <Switch
                    checked={line.allowedSince !== null}
                    label={t('home-office-for', { name })}
                    disabled={!mayEdit || !line.hasAccount || busy !== null}
                    onChange={(next) => {
                      if (next) return void send(line, true);
                      setReason('');
                      setReasonError(undefined);
                      setProblem(null);
                      setRevoking(line);
                    }}
                  />
                }
              />
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-fg-muted">{t('no-people')}</p>
      )}

      <Dialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        title={t('home-office-revoke-title')}
        closeLabel={tCommon('close')}
        footer={
          <>
            <Button variant="outline" onClick={() => setRevoking(null)}>
              {tCommon('cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={busy !== null}
              onClick={() => {
                const why = reason.trim();
                if (!why) return setReasonError(t('home-office-reason-required'));
                if (revoking) void send(revoking, false, why);
              }}
            >
              {t('home-office-revoke')}
            </Button>
          </>
        }
      >
        {problem ? <Alert tone="danger" title={problem} /> : null}
        <p className="text-sm">
          {t('home-office-revoke-text', {
            name: revoking ? `${revoking.firstName} ${revoking.lastName}` : '',
            count: revoking?.publishedHomeOfficeShifts ?? 0,
          })}
        </p>
        <Field label={t('home-office-reason')} htmlFor="home-office-reason" error={reasonError}>
          <textarea
            id="home-office-reason"
            className={textareaClass}
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
      </Dialog>
    </Panel>
  );
}
