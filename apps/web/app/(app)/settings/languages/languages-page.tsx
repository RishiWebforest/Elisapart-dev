'use client';
// SA-23 Languages (slice 2g part 1; LG-1 to LG-6, decision D-1). The languages with their direction, how
// much of the portal's texts they have, on or off, and German as the default. "Add language" adds one
// switched off; a language is switched on once its text file is part of the portal. The RTL
// preview shows parts of the portal mirrored, with the current texts (no translation exists yet).
// Translating content automatically comes with the notices module (step 17, settled difference 8).
import type { LanguageView } from '@elisapart/core';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge } from '@/components/admin/badge';
import { CentralDataTabs } from '@/components/admin/central-data-tabs';
import { Choices, noErrors, SheetFooter } from '@/components/admin/form';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { proposedDirection } from '@/i18n/locales';
import type { FormErrors } from '@/lib/admin-errors';
import { api, ApiError } from '@/lib/api';

type OpenSheet = { kind: 'add' } | { kind: 'edit'; language: LanguageView } | { kind: 'preview' } | null;

const CODE = /^[a-z]{2,3}(-[A-Z]{2})?$/;

/** The name of a language in another language, as the browser knows it; empty when it does not. */
function nameOf(code: string, inLanguage: string): string {
  try {
    const name = new Intl.DisplayNames([inLanguage], { type: 'language', fallback: 'none' }).of(code);
    return name ? name.charAt(0).toLocaleUpperCase(inLanguage) + name.slice(1) : '';
  } catch {
    return '';
  }
}

export function LanguagesPage({
  languages,
  tabs,
  viewing,
}: {
  languages: LanguageView[];
  tabs: { masterData: boolean; templates: boolean };
  viewing: boolean;
}) {
  const t = useTranslations('languages');
  const tCommon = useTranslations('common');
  const tNav = useTranslations('nav');
  const tShell = useTranslations('shell');
  const locale = useLocale();
  const router = useRouter();
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [form, setForm] = useState({ code: '', name: '', nativeName: '', direction: 'LTR' as 'LTR' | 'RTL' });

  const on = languages.filter((language) => language.enabled);
  const missing = on.filter((language) => (language.coverage?.missing ?? 0) > 0);

  const open = (next: NonNullable<OpenSheet>) => {
    setErrors(noErrors);
    setBusy(false);
    if (next.kind === 'edit')
      setForm({
        code: next.language.code,
        name: next.language.name,
        nativeName: next.language.nativeName,
        direction: next.language.direction,
      });
    else setForm({ code: '', name: '', nativeName: '', direction: 'LTR' });
    setSheet(next);
  };
  const close = () => setSheet(null);

  /** Typing a code proposes the names and the direction; each stays editable. */
  function typeCode(code: string) {
    const valid = CODE.test(code);
    setForm({
      code,
      name: valid ? nameOf(code, locale) || form.name : form.name,
      nativeName: valid ? nameOf(code, code) || form.nativeName : form.nativeName,
      direction: valid ? proposedDirection(code) : form.direction,
    });
  }

  function say(error: unknown) {
    if (error instanceof ApiError && error.code === 'DUPLICATE') return t('error-duplicate');
    if (error instanceof ApiError && error.code === 'LANGUAGE_NOT_READY') return t('error-not-ready');
    if (error instanceof ApiError && error.code === 'INVALID_STATE') return t('error-default');
    return t('error');
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!sheet || sheet.kind === 'preview') return close();
    const fields: Record<string, string> = {};
    if (sheet.kind === 'add' && !CODE.test(form.code)) fields.code = t('error-code');
    if (!form.name.trim()) fields.name = t('required');
    if (!form.nativeName.trim()) fields.nativeName = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    setBusy(true);
    setErrors(noErrors);
    try {
      const body = { name: form.name.trim(), nativeName: form.nativeName.trim(), direction: form.direction };
      if (sheet.kind === 'add') await api(`/languages/${form.code}`, { method: 'PUT', body });
      else await api(`/languages/${sheet.language.code}`, { method: 'PATCH', body });
      close();
      router.refresh();
    } catch (error) {
      setErrors({ form: say(error), fields: {} });
      setBusy(false);
    }
  }

  async function switchTo(language: LanguageView, enabled: boolean) {
    setProblem(null);
    try {
      await api(`/languages/${language.code}`, { method: 'PATCH', body: { enabled } });
      router.refresh();
    } catch (error) {
      setProblem(say(error));
    }
  }

  const direction = (value: 'LTR' | 'RTL') => (value === 'RTL' ? t('rtl') : t('ltr'));
  const translated = (language: LanguageView) =>
    language.coverage
      ? `${new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 }).format(Math.floor(language.coverage.percent))} %`
      : t('no-file');
  const status = (language: LanguageView) => (
    <Badge tone={language.enabled ? (language.coverage && language.coverage.missing > 0 ? 'warning' : 'success') : 'neutral'}>
      {language.enabled ? (language.coverage && language.coverage.missing > 0 ? t('status-missing') : t('status-on')) : t('status-off')}
    </Badge>
  );
  const actions = (language: LanguageView) =>
    viewing ? null : (
      <div className="flex flex-wrap gap-2">
        {language.may.switchOn ? (
          <Button size="small" variant="outline" onClick={() => void switchTo(language, true)}>
            {t('switch-on')}
            <span className="sr-only">: {language.nativeName}</span>
          </Button>
        ) : null}
        {language.may.switchOff ? (
          <Button size="small" variant="outline" onClick={() => void switchTo(language, false)}>
            {t('switch-off')}
            <span className="sr-only">: {language.nativeName}</span>
          </Button>
        ) : null}
        <Button size="small" variant="ghost" onClick={() => open({ kind: 'edit', language })}>
          {t('edit')}
          <span className="sr-only">: {language.nativeName}</span>
        </Button>
      </div>
    );

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle', { count: on.length })}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => open({ kind: 'preview' })}>
              {t('rtl-preview')}
            </Button>
            {viewing ? null : <Button onClick={() => open({ kind: 'add' })}>{t('add')}</Button>}
          </div>
        }
      />
      <CentralDataTabs current="/settings/languages" masterData={tabs.masterData} templates={tabs.templates} languages />
      {problem ? <Alert tone="danger" title={problem} /> : null}
      {missing.map((language) => (
        <Alert
          key={language.code}
          tone="warning"
          title={t('missing-title', { count: language.coverage?.missing ?? 0, language: language.name })}
        >
          {t('missing-text')}
        </Alert>
      ))}

      <Panel title={t('interface-languages')}>
        {/* U-3 exception: a short list of languages, never longer than the screen; cards on the phone. */}
        <div className="hidden md:block">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-fg-muted">
                <th className="px-3 py-2 text-start font-medium">{t('language')}</th>
                <th className="px-3 py-2 text-start font-medium">{t('direction')}</th>
                <th className="px-3 py-2 text-start font-medium">{t('translated')}</th>
                <th className="px-3 py-2 text-start font-medium">{t('status')}</th>
                <th className="px-3 py-2 text-start font-medium">{t('default')}</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {languages.map((language) => (
                <tr key={language.code} data-language={language.code} className="border-t border-border">
                  <td className="px-3 py-3">
                    <span className="font-medium" lang={language.code}>
                      {language.nativeName}
                    </span>
                    <span className="block text-xs text-fg-muted">
                      {language.name} · {language.code}
                    </span>
                  </td>
                  <td className="px-3 py-3">{direction(language.direction)}</td>
                  <td className="px-3 py-3">
                    {translated(language)}
                    {language.coverage && language.coverage.missing > 0 ? (
                      <span className="block text-xs text-fg-muted">{t('texts-missing', { count: language.coverage.missing })}</span>
                    ) : null}
                  </td>
                  <td className="px-3 py-3">{status(language)}</td>
                  <td className="px-3 py-3">{language.isDefault ? t('is-default') : '–'}</td>
                  <td className="px-3 py-3">{actions(language)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="flex flex-col gap-2 md:hidden">
          {languages.map((language) => (
            <li
              key={language.code}
              data-language={language.code}
              className="flex flex-col gap-2 rounded-md border border-border px-4 py-3 text-sm"
            >
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="font-medium" lang={language.code}>
                    {language.nativeName}
                    {language.isDefault ? <span className="text-fg-muted"> · {t('is-default')}</span> : null}
                  </p>
                  <p className="text-xs text-fg-muted">
                    {direction(language.direction)} · {translated(language)}
                  </p>
                </div>
                {status(language)}
              </div>
              {actions(language)}
            </li>
          ))}
        </ul>
        <p className="text-xs text-fg-muted">{t('footnote')}</p>
      </Panel>

      <Sheet
        open={sheet !== null}
        onClose={close}
        title={sheet?.kind === 'add' ? t('add') : sheet?.kind === 'edit' ? t('edit-title') : t('rtl-preview')}
        subtitle={sheet?.kind === 'preview' ? t('rtl-preview-subtitle') : undefined}
        closeLabel={tCommon('close')}
        onSubmit={(event) => void submit(event)}
        footer={
          sheet?.kind === 'preview' ? (
            <div className="flex justify-end">
              <Button type="submit">{tCommon('close')}</Button>
            </div>
          ) : (
            <SheetFooter onClose={close} busy={busy} label={sheet?.kind === 'add' ? t('add-button') : tCommon('save')} />
          )
        }
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        {sheet?.kind === 'add' ? (
          <Field label={`${t('code')} *`} htmlFor="language-code" error={errors.fields.code} hint={t('code-hint')}>
            <Input
              id="language-code"
              value={form.code}
              autoComplete="off"
              maxLength={6}
              onChange={(e) => typeCode(e.target.value.trim())}
            />
          </Field>
        ) : null}
        {sheet?.kind === 'add' || sheet?.kind === 'edit' ? (
          <>
            <Field label={`${t('name')} *`} htmlFor="language-name" error={errors.fields.name}>
              <Input id="language-name" value={form.name} maxLength={60} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </Field>
            <Field label={`${t('native-name')} *`} htmlFor="language-native" error={errors.fields.nativeName}>
              <Input
                id="language-native"
                value={form.nativeName}
                maxLength={60}
                onChange={(e) => setForm({ ...form, nativeName: e.target.value })}
              />
            </Field>
            <Choices legend={`${t('direction')} *`}>
              {(['LTR', 'RTL'] as const).map((value) => (
                <label key={value} className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="language-direction"
                    className="size-4 accent-[var(--color-primary)]"
                    checked={form.direction === value}
                    onChange={() => setForm({ ...form, direction: value })}
                  />
                  {direction(value)}
                </label>
              ))}
            </Choices>
            <p className="text-xs text-fg-muted">{sheet.kind === 'add' ? t('add-note') : t('edit-note')}</p>
          </>
        ) : null}
        {sheet?.kind === 'preview' ? (
          <>
            {/* The same parts of the portal, mirrored: what a language written from the right changes. */}
            <div dir="rtl" className="flex flex-col gap-3 rounded-md border border-border bg-surface p-4" data-testid="rtl-preview">
              <nav aria-label={t('rtl-preview')} className="flex flex-col gap-1">
                {[tNav('home'), tNav('tasks'), tNav('approvals')].map((label, index) => (
                  <span
                    key={label}
                    className={
                      index === 0
                        ? 'rounded-sm border-s-2 border-secondary bg-muted px-3 py-2 text-sm font-medium'
                        : 'px-3 py-2 text-sm text-fg-muted'
                    }
                  >
                    {label}
                  </span>
                ))}
              </nav>
              <div className="flex items-center gap-3 rounded-md border border-border px-3 py-2 text-sm">
                <span className="size-8 shrink-0 rounded-full bg-primary-subtle" aria-hidden />
                <span className="flex-1">{tShell('notifications')}</span>
                <span dir="ltr" className="text-fg-muted">
                  12.03.2026 09:40
                </span>
                <span aria-hidden>‹</span>
              </div>
              <div className="h-2 rounded-full bg-muted" aria-hidden>
                <div className="h-2 w-2/3 rounded-full bg-primary" />
              </div>
              <div className="flex gap-2">
                <span className="rounded-sm bg-primary px-3 py-2 text-sm text-fg-on-brand">{tCommon('save')}</span>
                <span className="rounded-sm border border-border-control px-3 py-2 text-sm">{tCommon('cancel')}</span>
              </div>
            </div>
            <p className="text-xs text-fg-muted">{t('rtl-preview-note')}</p>
          </>
        ) : null}
      </Sheet>
    </div>
  );
}
