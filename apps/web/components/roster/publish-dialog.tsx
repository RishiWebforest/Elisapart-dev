'use client';
// ADM-04 Publish roster (build step 5, part 2; R-8 to R-13; TIME-03, TIME-05 to TIME-07, OQ-12, OQ-22): what the
// publication changes for whom (confirmation needed or information), the deadline (the hotel's rule, or a number
// of hours before the shift, decision 3), and further weeks with drafts to publish in the same go. All or nothing.
import type { PublicationPreview, PublishedWeek } from '@elisapart/core';
import { User } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { checkClass, selectClass } from '@/components/admin/form';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { api, ApiError } from '@/lib/api';
import { newId } from '@/lib/ids';

type Mode = 'SETTING' | 'BEFORE_SHIFT_START' | 'HOURS_BEFORE_SHIFT';

export function PublishDialog({
  unitId,
  weekStart,
  onClose,
  onDone,
}: {
  unitId: string;
  weekStart: string;
  onClose: () => void;
  onDone: (result: PublishedWeek[]) => void;
}) {
  const t = useTranslations('publishroster');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const [weeks, setWeeks] = useState<string[]>([weekStart]);
  const [preview, setPreview] = useState<PublicationPreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('SETTING');
  const [hours, setHours] = useState('24');
  const [busy, setBusy] = useState(false);
  const [requestId] = useState(() => newId());
  const dayMonth = new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });

  useEffect(() => {
    let alive = true;
    api<PublicationPreview>(`/admin/roster/publication?unitId=${unitId}&weeks=${weeks.join(',')}`).then(
      (next) => {
        if (!alive) return;
        setPreview(next);
        setHours((current) => (current === '24' ? String(next.deadline.hours) : current));
      },
      () => {
        if (alive) setProblem(t('load-failed'));
      },
    );
    return () => {
      alive = false;
    };
  }, [unitId, weeks, t]);

  const publishable = (preview?.weeks ?? []).filter((week) => week.nextVersionNo !== null && week.weekId);
  const settingLabel =
    preview?.deadline.mode === 'HOURS_BEFORE_SHIFT'
      ? t('hours-before-setting', { hours: preview.deadline.hours })
      : t('before-start-setting');
  const confirmations = publishable.reduce((sum, week) => sum + week.changes.filter((c) => c.needsConfirmation).length, 0);
  const single = publishable.length === 1 ? publishable[0] : null;

  async function publish() {
    if (publishable.length === 0) return;
    const hoursNumber = Number(hours);
    if (mode === 'HOURS_BEFORE_SHIFT' && (!Number.isInteger(hoursNumber) || hoursNumber < 1 || hoursNumber > 336)) {
      setProblem(t('hours-invalid'));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const result = await api<PublishedWeek[]>(`/admin/roster/publications/${requestId}`, {
        body: {
          unitId,
          weeks: publishable.map((week) => ({ weekId: week.weekId, version: week.version })),
          ...(mode === 'SETTING' ? {} : { deadlineMode: mode, deadlineHours: mode === 'HOURS_BEFORE_SHIFT' ? hoursNumber : null }),
        },
      });
      onDone(result);
    } catch (error) {
      setProblem(
        error instanceof ApiError && error.code === 'NOTHING_TO_PUBLISH'
          ? t('nothing-to-publish')
          : error instanceof ApiError && error.code === 'VERSION_CONFLICT'
            ? t('changed-meanwhile')
            : t('failed-nothing-published'),
      );
      setBusy(false);
    }
  }

  const title = single && !single.first ? t('publish-again-title') : t('publish-title');
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      closeLabel={tCommon('close')}
      className="w-[min(100%-2rem,36rem)]"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {tCommon('cancel')}
          </Button>
          <Button disabled={busy || publishable.length === 0} onClick={() => void publish()} data-publish>
            {single ? t('publish-version', { version: single.nextVersionNo ?? 1 }) : t('publish-weeks', { count: publishable.length })}
          </Button>
        </>
      }
    >
      {problem ? <Alert tone="danger" title={problem} /> : null}
      {!preview ? <p className="text-sm text-fg-muted">{t('loading')}</p> : null}
      {preview?.weeks.map((week) => (
        <section key={week.weekStart} className="flex flex-col gap-2" data-publish-week={week.weekStart}>
          <p className="text-sm text-fg-muted">
            {week.nextVersionNo === null
              ? t('week-nothing', { week: week.isoWeek })
              : week.first
                ? t('week-first', { week: week.isoWeek, count: week.shiftCount })
                : t('week-next', { week: week.isoWeek, version: week.nextVersionNo, previous: week.latestVersionNo })}
          </p>
          {!week.first && week.changes.length > 0 ? (
            <>
              <p className="text-sm font-medium">{t('changes-since', { version: week.latestVersionNo })}</p>
              <ul className="flex max-h-64 flex-col gap-2 overflow-y-auto">
                {week.changes.map((change) => (
                  <li
                    key={`${change.key}-${change.employeeId}`}
                    className="flex items-start gap-3 rounded-sm border border-border px-3 py-2"
                  >
                    <User className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <div className="min-w-0 text-sm">
                      <p className="font-medium">
                        {change.name} · {dayMonth.format(new Date(`${change.day}T00:00:00Z`))}
                      </p>
                      <p className="text-xs text-fg-muted">
                        {change.kind === 'ADDED'
                          ? t('added', { after: `${change.afterModel ? `${change.afterModel} ` : ''}${change.after}` })
                          : change.kind === 'REMOVED'
                            ? t('removed', { before: `${change.beforeModel ? `${change.beforeModel} ` : ''}${change.before}` })
                            : `${change.beforeModel ? `${change.beforeModel} ` : ''}${change.before} → ${change.afterModel ? `${change.afterModel} ` : ''}${change.after}`}
                        {' · '}
                        {change.needsConfirmation ? t('needs-confirmation') : t('information-only')}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
              {week.replaces > 0 ? <p className="text-xs text-fg-muted">{t('replaces', { count: week.replaces })}</p> : null}
            </>
          ) : null}
        </section>
      ))}
      {preview && preview.alsoWeeks.length > 0 ? (
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-medium">{t('also-publish')}</legend>
          {preview.alsoWeeks.map((week) => (
            <label key={week.weekStart} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className={checkClass}
                checked={weeks.includes(week.weekStart)}
                onChange={(e) =>
                  setWeeks((current) => (e.target.checked ? [...current, week.weekStart] : current.filter((w) => w !== week.weekStart)))
                }
              />
              {t('week-short', { week: week.isoWeek })}
            </label>
          ))}
        </fieldset>
      ) : null}
      {preview && (confirmations > 0 || publishable.some((week) => !week.first)) ? (
        <div className="flex flex-col gap-2">
          <label htmlFor="publish-deadline" className="text-sm font-medium">
            {t('deadline')}
          </label>
          <select id="publish-deadline" className={selectClass} value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
            <option value="SETTING">{settingLabel}</option>
            {preview.deadline.mode === 'HOURS_BEFORE_SHIFT' ? <option value="BEFORE_SHIFT_START">{t('before-start')}</option> : null}
            <option value="HOURS_BEFORE_SHIFT">{t('hours-before')}</option>
          </select>
          {mode === 'HOURS_BEFORE_SHIFT' ? (
            <div className="flex items-center gap-2">
              <Input
                aria-label={t('hours')}
                inputMode="numeric"
                className="w-24"
                value={hours}
                onChange={(e) => setHours(e.target.value.replace(/\D/g, '').slice(0, 3))}
              />
              <span className="text-sm">{t('hours-before-start')}</span>
            </div>
          ) : null}
        </div>
      ) : null}
      <p className="text-xs text-fg-muted">{t('publication-note')}</p>
    </Dialog>
  );
}
