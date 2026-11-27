'use client';
// The file rule of a document type (slice 2c, DT-1), in the value's detail on "Master data": whether a
// file of this type has no validity date, may have one, or must have one. Saved at once.
import type { DocumentTypeRulesView, ValidityMode } from '@elisapart/core';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { selectClass } from '@/components/admin/form';
import { Field } from '@/components/ui/label';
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

  const change = async (validity: ValidityMode) => {
    if (!rules) return;
    setBusy(true);
    setProblem(false);
    try {
      setRules(
        await api<DocumentTypeRulesView>(`/admin/document-types/${valueId}`, {
          method: 'PUT',
          body: { validity, retentionCategory: rules.retentionCategory, version: rules.version },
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
          onChange={(event) => void change(event.target.value as ValidityMode)}
        >
          <option value="NONE">{t('validity-none')}</option>
          <option value="OPTIONAL">{t('validity-optional')}</option>
          <option value="REQUIRED">{t('validity-required')}</option>
        </select>
      </Field>
    </div>
  );
}
