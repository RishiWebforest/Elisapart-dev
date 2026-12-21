'use client';
// ADM-18's card "Arbeitszeitmodelle im Einsatz" (frame 208:36056, drawer 208:38207; build step 6, part 4, T-48 part):
// the central working-time models the hotel's people use today, with how many use each. Read only: only Central changes
// a model (master data). The drawer's "Anspruch je Mitarbeiter anpassen" belongs to the vacation entitlement (step 7).
import type { ModelInUse } from '@elisapart/core';
import { Clock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ListRow } from '@/components/admin/list-row';
import { FieldRow, Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { formatDays, formatHours } from '@/lib/format';

export function ModelsCard({ models }: { models: ModelInUse[] }) {
  const t = useTranslations('timesettings');
  const tCommon = useTranslations('common');
  const [shown, setShown] = useState<ModelInUse | null>(null);

  const contract = (model: ModelInUse) =>
    t('model-contract', {
      hours: formatHours(model.weeklyMinutes),
      days: formatDays(model.workdaysPerWeek),
      perDay: formatHours(model.workdaysPerWeek > 0 ? model.weeklyMinutes / model.workdaysPerWeek : 0),
    });
  const leave = (model: ModelInUse) => t('model-leave-days', { days: formatDays(model.defaultAnnualLeaveDays) });

  return (
    <Panel title={t('workingtime-models-in-use')}>
      <p className="text-xs text-fg-muted">{t('models-intro')}</p>
      {models.length > 0 ? (
        <>
          {/* U-3 exception: the few models a hotel uses, a short table that never outgrows the screen. */}
          <div className="hidden overflow-x-auto rounded-md border border-border md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-muted text-fg-muted">
                  <th className="px-3 py-2 text-start font-medium">{t('model')}</th>
                  <th className="px-3 py-2 text-start font-medium">{t('contract-per-week')}</th>
                  <th className="px-3 py-2 text-start font-medium">{t('vacation-entitlement-days')}</th>
                  <th className="px-3 py-2 text-start font-medium">{t('employees')}</th>
                  <th className="w-24" />
                </tr>
              </thead>
              <tbody>
                {models.map((model) => (
                  <tr key={model.valueId} data-model={model.valueId} className="border-t border-border">
                    <td className="px-3 py-3 font-medium">{model.name}</td>
                    <td className="px-3 py-3">{contract(model)}</td>
                    <td className="px-3 py-3">{leave(model)}</td>
                    <td className="px-3 py-3">{model.people}</td>
                    <td className="px-3 py-2 text-end">
                      <Button variant="ghost" size="small" onClick={() => setShown(model)}>
                        {t('model-show')}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="flex flex-col gap-3 md:hidden">
            {models.map((model) => (
              <ListRow
                key={model.valueId}
                icon={<Clock />}
                title={model.name}
                meta={`${contract(model)} · ${t('model-people', { count: model.people })}`}
                action={
                  <Button variant="ghost" size="small" onClick={() => setShown(model)}>
                    {t('model-show')}
                  </Button>
                }
              />
            ))}
          </ul>
        </>
      ) : (
        <p className="text-sm text-fg-muted">{t('models-none')}</p>
      )}

      <Sheet
        open={shown !== null}
        onClose={() => setShown(null)}
        title={shown?.name ?? ''}
        subtitle={shown ? `${t('model-people', { count: shown.people })} · ${t('model-central')}` : undefined}
        closeLabel={tCommon('close')}
        onSubmit={(event) => event.preventDefault()}
        footer={
          <Button variant="outline" onClick={() => setShown(null)}>
            {tCommon('close')}
          </Button>
        }
      >
        {shown ? (
          <>
            <Alert tone="info" title={t('model-in-use-by', { count: shown.people })}>
              {t('changes-to-days-per-week')}
            </Alert>
            <dl>
              <FieldRow label={t('days-per-week')}>{formatDays(shown.workdaysPerWeek)}</FieldRow>
              <FieldRow label={t('contract-per-week')}>{contract(shown)}</FieldRow>
              <FieldRow label={t('vacation-entitlement-days')}>{formatDays(shown.defaultAnnualLeaveDays)}</FieldRow>
            </dl>
          </>
        ) : null}
      </Sheet>
    </Panel>
  );
}
