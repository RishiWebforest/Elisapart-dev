'use client';
// The file rule of a document type (slice 2c, DT-1), in the value's detail on "Master data": whether a
// file of this type has no validity date, may have one, or must have one. Saved at once.
import type { DocumentTypeRulesView, ValidityMode } from '@elisapart/core';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { selectClass } from '@/components/admin/form';
import { Field } from '@/components/ui/label';
import { Switch } from '@/components/admin/switch';
import { api } from '@/lib/api';

export function DocumentTypeRules({ valueId, editable }: { valueId: string; editable: boolean }) {
  const t = useTranslations('files');
  const [rules, setRules] = useState<DocumentTypeRulesView | null>(null);
  const [problem, setProblem] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api<DocumentTypeRulesView>(`/admin/document-types/${valueId}`).then(
      (next) => {
        if (alive) setRules(next);
      },
      () => {
        if (alive) setProblem(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [valueId]);

  const change = async (patch: Partial<Pick<DocumentTypeRulesView, 'validity' | 'personnel' | 'sensitivity' | 'requiredAtOnboarding'>>) => {
    if (!rules) return;
    setBusy(true);
    setProblem(false);
    try {
      setRules(
        await api<DocumentTypeRulesView>(`/admin/document-types/${valueId}`, {
          method: 'PUT',
          body: {
            validity: patch.validity ?? rules.validity,
            retentionCategory: rules.retentionCategory,
            personnel: patch.personnel ?? rules.personnel,
            sensitivity: patch.sensitivity ?? rules.sensitivity,
            requiredAtOnboarding: patch.requiredAtOnboarding ?? rules.requiredAtOnboarding,
            version: rules.version,
          },
        }),
      );
    } catch {
      setProblem(true);
    } finally {
      setBusy(false);
    }
  };

  if (!rules) return null;
  return (
    <div data-document-type-rules>
      <Field
        label={t('validity-rule')}
        htmlFor="document-type-validity"
        error={problem ? t('save-failed') : undefined}
        hint={t('validity-rule-hint')}
      >
        <select
          id="document-type-validity"
          className={selectClass}
          value={rules.validity}
          disabled={!editable || busy}
          onChange={(event) => void change({ validity: event.target.value as ValidityMode })}
        >
          <option value="NONE">{t('validity-none')}</option>
          <option value="OPTIONAL">{t('validity-optional')}</option>
          <option value="REQUIRED">{t('validity-required')}</option>
        </select>
      </Field>
      <div className="mt-3 flex flex-col gap-3" data-personnel-type>
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm font-medium">{t('personnel-type')}</span>
          <Switch
            checked={rules.personnel}
            disabled={!editable || busy}
            label={t('personnel-type')}
            onChange={(personnel) => void change({ personnel, ...(personnel ? {} : { requiredAtOnboarding: false }) })}
          />
        </div>
        {rules.personnel ? (
          <>
            <Field label={t('sensitivity')} htmlFor="document-type-sensitivity" hint={t('sensitivity-hint')}>
              <select
                id="document-type-sensitivity"
                className={selectClass}
                value={rules.sensitivity}
                disabled={!editable || busy}
                onChange={(event) => void change({ sensitivity: event.target.value as 'NORMAL' | 'DISCIPLINARY' })}
              >
                <option value="NORMAL">{t('sensitivity-normal')}</option>
                <option value="DISCIPLINARY">{t('sensitivity-disciplinary')}</option>
              </select>
            </Field>
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium">{t('required-at-onboarding')}</span>
              <Switch
                checked={rules.requiredAtOnboarding}
                disabled={!editable || busy}
                label={t('required-at-onboarding')}
                onChange={(requiredAtOnboarding) => void change({ requiredAtOnboarding })}
              />
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
