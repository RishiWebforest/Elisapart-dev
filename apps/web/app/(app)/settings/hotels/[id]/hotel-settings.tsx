'use client';
// SA-03 Hotel settings. States: base, module disabled (history readable), pilot, go-live recorded,
// parallel run with existing system, edit settings, confirm module off, confirm end of parallel run.
// Module switches act at once; switching off asks for a reason (foundation-1b.md row 4, D-3).
import type { ModuleRowView, UnitDetail, RecordFiles } from '@elisapart/core';
import { Blocks } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations, type Messages } from 'next-intl';
import { useState } from 'react';
import { ApproveGoLiveDialog } from '@/components/admin/approve-go-live';
import { PageHeader } from '@/components/admin/page-header';
import { HistoryButton } from '@/components/history/history-panel';
import { FieldRow, Panel } from '@/components/admin/panel';
import { LogoRow } from '@/components/files/logo-row';
import { Sheet } from '@/components/admin/sheet';
import { useModuleNames, useStageText } from '@/components/admin/stages';
import { Switch } from '@/components/admin/switch';
import { DateField } from '@/components/ui/date-field';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { adminErrors, type FormErrors, type Say } from '@/lib/admin-errors';
import { api, ApiError } from '@/lib/api';
import { formatDate, formatDay, todayInBerlin } from '@/lib/format';

type ModuleKey = keyof Messages['modules'];
type Colours = { primary: string; accent: string } | null;

export function HotelSettings({ initial, logos }: { initial: UnitDetail; logos: { light: RecordFiles; dark: RecordFiles } | null }) {
  const tFiles = useTranslations('files');
  const t = useTranslations('units');
  const tSystem = useTranslations('system');
  const tNav = useTranslations('nav');
  const tModules = useTranslations('modules');
  const tCommon = useTranslations('common');
  const say: Say = (key, values) => t(key as never, values as never);
  const stageText = useStageText();
  const names = useModuleNames();
  const router = useRouter();
  const [unit, setUnit] = useState(initial);
  const [notice, setNotice] = useState<string | null>(null);
  const [absenceProblem, setAbsenceProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Dialogs
  const [editing, setEditing] = useState(false);
  const [edit, setEdit] = useState({
    name: unit.name,
    shortName: unit.shortName,
    code: unit.code,
    colours: unit.branding.colours as Colours,
  });
  const [editErrors, setEditErrors] = useState<FormErrors>({ fields: {} });
  const [switchingOff, setSwitchingOff] = useState<ModuleRowView | null>(null);
  const [offReason, setOffReason] = useState('');
  const [offError, setOffError] = useState<string | undefined>();
  const [ending, setEnding] = useState<ModuleRowView[] | null>(null);
  const [endReason, setEndReason] = useState('');
  const [endedOn, setEndedOn] = useState(todayInBerlin());
  const [endErrors, setEndErrors] = useState<FormErrors>({ fields: {} });
  const [approving, setApproving] = useState(false);

  const moduleName = (row: { key: string }) => tModules(row.key as ModuleKey);

  async function run(action: () => Promise<UnitDetail>, onError?: (error: unknown) => boolean): Promise<boolean> {
    setBusy(true);
    setNotice(null);
    try {
      setUnit(await action());
      return true;
    } catch (error) {
      if (onError?.(error)) return false;
      if (error instanceof ApiError && error.code === 'VERSION_CONFLICT') {
        // The message says "the page now shows the latest state": load it, so the next save starts
        // from the current version (review 01, F-16).
        // The open form is filled again with what is there now (review 02, F-03): with its old values
        // and the new version, a second press on Save would overwrite the other person's change.
        const latest = await api<UnitDetail>(`/admin/units/${unit.id}`).catch(() => null);
        if (latest) {
          setUnit(latest);
          setEdit({ name: latest.name, shortName: latest.shortName, code: latest.code, colours: latest.branding.colours });
          setEditErrors({ fields: {} });
        }
        // Said only once the latest state is loaded: before, a quick "Cancel" and "Edit" opened the old values.
        setNotice(t('conflict'));
        router.refresh();
      } else setNotice(adminErrors(error, say).form ?? t('error'));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const changeStage = (row: ModuleRowView, to: 'OFF' | 'TEST' | 'PILOT', reason?: string, onError?: (error: unknown) => boolean) =>
    run(
      () =>
        api<UnitDetail>(`/admin/units/${unit.id}/modules/${row.key}`, {
          method: 'PATCH',
          body: { from: row.stage, to, ...(reason ? { reason } : {}) },
        }),
      onError,
    );

  async function saveEdit() {
    const fields: Record<string, string> = {};
    if (!edit.name.trim()) fields.name = t('required');
    if (!edit.shortName.trim()) fields.shortName = t('required');
    if (!unit.codeFixed && !/^[A-Z]{3}$/.test(edit.code)) fields.code = t('code-format', { example: unit.code });
    if (edit.colours && !/^#[0-9A-Fa-f]{6}$/.test(edit.colours.primary)) fields.primary = t('required');
    if (edit.colours && !/^#[0-9A-Fa-f]{6}$/.test(edit.colours.accent)) fields.accent = t('required');
    if (Object.keys(fields).length > 0) return setEditErrors({ fields });
    const ok = await run(
      () =>
        api<UnitDetail>(`/admin/units/${unit.id}`, {
          method: 'PATCH',
          body: {
            version: unit.version,
            name: edit.name.trim(),
            shortName: edit.shortName.trim(),
            ...(unit.codeFixed ? {} : { code: edit.code }),
            colours: edit.colours,
          },
        }),
      (error) => {
        const mapped = adminErrors(error, say, unit.code);
        if (Object.keys(mapped.fields).length === 0) return false;
        setEditErrors(mapped);
        return true;
      },
    );
    if (ok) setEditing(false);
  }

  async function confirmOff() {
    if (!switchingOff) return;
    if (!offReason.trim()) return setOffError(t('required'));
    setOffError(undefined);
    // A refusal about the reason belongs under the field, inside the dialog (review 01, F-25).
    const ok = await changeStage(switchingOff, 'OFF', offReason.trim(), (error) => {
      const reasonError = adminErrors(error, say).fields.reason;
      if (!reasonError) return false;
      setOffError(reasonError);
      return true;
    });
    if (ok) setSwitchingOff(null);
  }

  async function confirmEnd() {
    if (!ending) return;
    if (!endReason.trim()) return setEndErrors({ fields: { reason: t('required') } });
    const runIds = ending.flatMap((r) => r.parallelRun?.runIds ?? []);
    const ok = await run(
      () => api<UnitDetail>(`/admin/units/${unit.id}/parallel-runs/end`, { body: { runIds, endedOn, reason: endReason.trim() } }),
      (error) => {
        const mapped = adminErrors(error, say);
        if (Object.keys(mapped.fields).length === 0) return false;
        setEndErrors(mapped);
        return true;
      },
    );
    if (ok) setEnding(null);
  }

  // Review 05 fixes, part 5 (the open point of 25 Nov): a refusal shows next to the choice, not at the top.
  async function setAbsenceDisplay(value: 'SICK' | 'ABSENT') {
    setBusy(true);
    setAbsenceProblem(null);
    try {
      await api(`/admin/settings/absence.colleagueDisplay`, { method: 'PUT', body: { unitId: unit.id, value } });
      setUnit({ ...unit, settings: { ...unit.settings, absenceColleagueDisplay: value } });
    } catch (error) {
      setAbsenceProblem(adminErrors(error, say).form ?? t('error'));
    } finally {
      setBusy(false);
    }
  }

  // Banners
  const today = todayInBerlin();
  const pilotRows = unit.rows.filter((r) => r.stage === 'PILOT');
  const pilotSince = pilotRows
    .map((r) => r.since)
    .filter((s): s is string => Boolean(s))
    .sort()[0];
  const recentGoLive = unit.goLiveLog.find((e) => e.kind === 'GO_LIVE' && e.effectiveDate >= today);
  const parallelGroups = new Map<string, ModuleRowView[]>();
  for (const row of unit.rows) {
    if (!row.parallelRun) continue;
    const key = `${row.parallelRun.legacySystem}|${row.parallelRun.plannedEndOn}`;
    parallelGroups.set(key, [...(parallelGroups.get(key) ?? []), row]);
  }
  const colours = unit.branding.colours;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        crumbsLabel={t('breadcrumb')}
        crumbs={[{ label: tNav('hotels-central'), href: '/settings/hotels' }, { label: unit.name }, { label: tSystem('hotel-settings') }]}
        title={tSystem('hotel-settings')}
        subtitle={t('settings-subtitle', { name: unit.name, code: unit.code })}
        actions={
          <>
            {unit.may.edit ? (
              <Button
                variant="outline"
                onClick={() => {
                  setEdit({ name: unit.name, shortName: unit.shortName, code: unit.code, colours: unit.branding.colours });
                  setEditErrors({ fields: {} });
                  setEditing(true);
                }}
              >
                {tSystem('edit-settings')}
              </Button>
            ) : null}
            <HistoryButton type="Unit" id={unit.id} />
          </>
        }
      />
      {notice ? <Alert tone="danger" title={notice} /> : null}

      {pilotRows.length > 0 ? (
        <Alert tone="info" title={tSystem('pilot-real-data-not-yet')}>
          <p>{t('pilot-banner-text', { modules: names(pilotRows), date: pilotSince ? formatDate(new Date(pilotSince)) : '' })}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {unit.may.approveGoLive ? (
              <Button size="small" onClick={() => setApproving(true)}>
                {tSystem('approve-for-production')}
              </Button>
            ) : null}
            <Link
              href="/settings/rollout"
              className="inline-flex h-9 items-center rounded-sm border border-border-control bg-surface px-3 text-sm text-fg hover:bg-muted"
            >
              {tNav('rollout-golive')}
            </Link>
          </div>
        </Alert>
      ) : null}
      {recentGoLive ? (
        <Alert tone="success" title={tSystem('golive-recorded')}>
          {t('golive-text', {
            modules: names(recentGoLive.rows.map((key) => ({ key }))),
            date: formatDay(recentGoLive.effectiveDate),
            by: recentGoLive.by,
            at: formatDate(new Date(recentGoLive.at)),
            version: recentGoLive.releaseVersion ?? '',
          })}
        </Alert>
      ) : null}
      {[...parallelGroups.values()].map((rows) => {
        const runInfo = rows[0]?.parallelRun;
        if (!runInfo) return null;
        return (
          <Alert key={runInfo.runIds.join()} tone="warning" title={t('parallel-title', { system: runInfo.legacySystem })}>
            <p>{t('parallel-text', { modules: names(rows), system: runInfo.legacySystem, date: formatDay(runInfo.plannedEndOn) })}</p>
            {unit.may.manageModules ? (
              <Button
                size="small"
                variant="outline"
                className="mt-3"
                onClick={() => {
                  setEndReason('');
                  setEndedOn(today);
                  setEndErrors({ fields: {} });
                  setEnding(rows);
                }}
              >
                {tSystem('end-parallel-run')}
              </Button>
            ) : null}
          </Alert>
        );
      })}

      <Panel title={tSystem('master-data-branding')}>
        <dl>
          <FieldRow label={t('field-name')}>{unit.name}</FieldRow>
          <FieldRow label={t('field-code')}>{t(unit.codeFixed ? 'code-fixed' : 'code-open', { code: unit.code })}</FieldRow>
          <FieldRow label={tFiles('logo-light')}>
            {logos ? <LogoRow unitId={unit.id} variant="light" initial={logos.light} /> : t('logo-standard')}
          </FieldRow>
          <FieldRow label={tFiles('logo-dark')}>
            {logos ? <LogoRow unitId={unit.id} variant="dark" initial={logos.dark} /> : t('logo-standard')}
          </FieldRow>
          <FieldRow label={tSystem('colours')}>
            {colours ? (
              <span className="inline-flex items-center gap-2">
                <span aria-hidden className="size-4 rounded-sm border border-border" style={{ background: colours.primary }} />
                <span aria-hidden className="size-4 rounded-sm border border-border" style={{ background: colours.accent }} />
                {t('colours-own')} ({colours.primary}, {colours.accent})
              </span>
            ) : (
              t('colours-group')
            )}
          </FieldRow>
          <FieldRow label={tSystem('labels')}>{t('labels-standard')}</FieldRow>
        </dl>
      </Panel>

      <Panel title={t('modules-title')}>
        <ul className="flex flex-col gap-2">
          {unit.rows.map((row) => (
            <li key={row.key} className="flex flex-wrap items-center gap-3 rounded-md border border-border px-4 py-3">
              <Blocks aria-hidden className="size-5 text-fg-muted" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{moduleName(row)}</p>
                <p className="text-xs text-fg-muted">{stageText(row)}</p>
              </div>
              {unit.may.manageModules && row.stage === 'TEST' ? (
                <Button size="small" variant="ghost" disabled={busy} onClick={() => void changeStage(row, 'PILOT')}>
                  {t('start-pilot')}
                </Button>
              ) : null}
              {unit.may.manageModules && row.stage === 'PILOT' ? (
                <Button size="small" variant="ghost" disabled={busy} onClick={() => void changeStage(row, 'TEST')}>
                  {t('back-to-test')}
                </Button>
              ) : null}
              {unit.may.manageModules && row.stage === 'PRODUCTION' && !row.neverOff ? (
                <Button size="small" variant="ghost" disabled={busy} onClick={() => void changeStage(row, 'PILOT')}>
                  {t('withdraw-production')}
                </Button>
              ) : null}
              {row.neverOff ? (
                <span className="text-xs text-fg-muted">{t('always-on')}</span>
              ) : (
                <Switch
                  checked={row.stage !== 'OFF'}
                  label={t('switch-label', { module: moduleName(row) })}
                  disabled={!unit.may.manageModules || busy}
                  onChange={(on) => {
                    if (on) void changeStage(row, 'TEST');
                    else {
                      setOffReason('');
                      setOffError(undefined);
                      setSwitchingOff(row);
                    }
                  }}
                />
              )}
            </li>
          ))}
        </ul>
        <p className="text-xs text-fg-muted">{tSystem('turning-a-module-off-hides')}</p>
      </Panel>

      <Panel title={tSystem('display-of-absences')}>
        <fieldset className="flex flex-col gap-2" disabled={!unit.may.setUnitSettings || busy}>
          <legend className="mb-1 text-sm">{tSystem('what-do-colleagues-without-a')}</legend>
          {(['SICK', 'ABSENT'] as const).map((value) => (
            <label key={value} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="absence-display"
                className="size-4 accent-[var(--color-primary)]"
                checked={unit.settings.absenceColleagueDisplay === value}
                onChange={() => void setAbsenceDisplay(value)}
              />
              {t(value === 'SICK' ? 'absence-sick' : 'absence-absent')}
            </label>
          ))}
        </fieldset>
        {absenceProblem ? <Alert tone="danger" title={absenceProblem} /> : null}
        <p className="text-xs text-fg-muted">{tSystem('vacation-bars-always-show-the')}</p>
      </Panel>

      <Sheet
        open={editing}
        onClose={() => setEditing(false)}
        title={tSystem('edit-hotel-settings')}
        subtitle={t('settings-subtitle', { name: unit.name, code: unit.code })}
        closeLabel={t('close')}
        onSubmit={() => void saveEdit()}
        footer={
          <>
            <Button variant="outline" onClick={() => setEditing(false)}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {tCommon('save')}
            </Button>
          </>
        }
      >
        <Field label={`${t('field-name')} *`} htmlFor="edit-name" error={editErrors.fields.name}>
          <Input
            id="edit-name"
            value={edit.name}
            invalid={Boolean(editErrors.fields.name)}
            onChange={(e) => setEdit({ ...edit, name: e.target.value })}
          />
        </Field>
        <Field label={`${t('field-short-name')} *`} htmlFor="edit-short" error={editErrors.fields.shortName} hint={t('short-name-hint')}>
          <Input
            id="edit-short"
            value={edit.shortName}
            invalid={Boolean(editErrors.fields.shortName)}
            onChange={(e) => setEdit({ ...edit, shortName: e.target.value })}
          />
        </Field>
        <Field
          label={t('field-code')}
          htmlFor="edit-code"
          error={editErrors.fields.code}
          hint={unit.codeFixed ? t('code-fixed', { code: unit.code }) : t('code-hint', { example: unit.code })}
        >
          <Input
            id="edit-code"
            value={edit.code}
            maxLength={3}
            disabled={unit.codeFixed}
            invalid={Boolean(editErrors.fields.code)}
            onChange={(e) => setEdit({ ...edit, code: e.target.value.toUpperCase() })}
          />
        </Field>
        <Field label={tSystem('colours')} htmlFor="edit-colours">
          <select
            id="edit-colours"
            value={edit.colours ? 'own' : 'group'}
            onChange={(e) =>
              setEdit({
                ...edit,
                colours: e.target.value === 'own' ? (unit.branding.colours ?? { primary: '#8CBB1F', accent: '#A3619D' }) : null,
              })
            }
            className="h-11 rounded-sm border border-border-control bg-surface px-3 text-sm"
          >
            <option value="group">{t('colours-group')}</option>
            <option value="own">{t('colours-own')}</option>
          </select>
        </Field>
        {edit.colours ? (
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('colour-primary')} htmlFor="edit-primary" error={editErrors.fields.primary}>
              <Input
                id="edit-primary"
                type="color"
                value={edit.colours.primary}
                onChange={(e) => edit.colours && setEdit({ ...edit, colours: { ...edit.colours, primary: e.target.value } })}
              />
            </Field>
            <Field label={t('colour-accent')} htmlFor="edit-accent" error={editErrors.fields.accent}>
              <Input
                id="edit-accent"
                type="color"
                value={edit.colours.accent}
                onChange={(e) => edit.colours && setEdit({ ...edit, colours: { ...edit.colours, accent: e.target.value } })}
              />
            </Field>
          </div>
        ) : null}
        <Field label={tSystem('labels')} htmlFor="edit-labels">
          <p id="edit-labels" className="rounded-sm border border-border px-3 py-2 text-sm text-fg-muted">
            {t('labels-standard')}
          </p>
        </Field>
        <p className="text-xs text-fg-muted">{t('edit-note')}</p>
      </Sheet>

      <Dialog
        open={switchingOff !== null}
        onClose={() => setSwitchingOff(null)}
        title={switchingOff ? t('off-title', { module: moduleName(switchingOff) }) : ''}
        closeLabel={t('close')}
        footer={
          <>
            <Button variant="outline" onClick={() => setSwitchingOff(null)}>
              {tCommon('cancel')}
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => void confirmOff()}>
              {tSystem('switch-off')}
            </Button>
          </>
        }
      >
        {switchingOff ? <p className="text-sm">{t('off-text', { module: moduleName(switchingOff), hotel: unit.name })}</p> : null}
        <Field label={`${t('reason')} *`} htmlFor="off-reason" error={offError} hint={tSystem('switching-off-is-logged')}>
          <Input id="off-reason" value={offReason} invalid={Boolean(offError)} onChange={(e) => setOffReason(e.target.value)} />
        </Field>
      </Dialog>

      <Dialog
        open={ending !== null}
        onClose={() => setEnding(null)}
        title={tSystem('end-parallel-run-2')}
        closeLabel={t('close')}
        footer={
          <>
            <Button variant="outline" onClick={() => setEnding(null)}>
              {tCommon('cancel')}
            </Button>
            <Button disabled={busy} onClick={() => void confirmEnd()}>
              {tSystem('end-parallel-run')}
            </Button>
          </>
        }
      >
        {ending?.[0]?.parallelRun ? (
          <>
            <p className="text-sm">{t('end-parallel-text', { system: ending[0].parallelRun.legacySystem })}</p>
            <p className="text-sm">
              <span className="text-fg-muted">{tSystem('planned-until')}: </span>
              {formatDay(ending[0].parallelRun.plannedEndOn)}
            </p>
          </>
        ) : null}
        <Field label={t('ended-on')} htmlFor="end-date" error={endErrors.fields.endedOn}>
          <DateField id="end-date" value={endedOn} onChange={(value) => setEndedOn(value)} />
        </Field>
        <Field
          label={`${t('reason')} *`}
          htmlFor="end-reason"
          error={endErrors.fields.reason}
          hint={tSystem('ending-is-stored-with-person')}
        >
          <Input
            id="end-reason"
            value={endReason}
            invalid={Boolean(endErrors.fields.reason)}
            onChange={(e) => setEndReason(e.target.value)}
          />
        </Field>
      </Dialog>

      {approving ? (
        <ApproveGoLiveDialog
          open
          onClose={() => setApproving(false)}
          units={[{ id: unit.id, name: unit.name, rows: unit.rows }]}
          initialUnitId={unit.id}
          releaseVersion={unit.releaseVersion}
          onApproved={(updated) => {
            setUnit(updated);
            setApproving(false);
          }}
        />
      ) : null}
    </div>
  );
}
