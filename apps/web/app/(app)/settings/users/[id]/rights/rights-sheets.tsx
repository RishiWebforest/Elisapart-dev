'use client';
// The sheets of SA-05: add right, change profile, edit field right, assign hotels, and the
// confirmation for "restore default profile". Each one saves through /api/v1 and tells the editor
// when it is done; a sensitive grant first asks for the identity check.
import type { CataloguePermission, UserRightsView } from '@elisapart/core';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useFieldName, usePermissionName, useRoleName, useRowName, useScopeLabel } from '@/components/admin/access';
import { Sheet } from '@/components/admin/sheet';
import { useStepUp } from '@/components/admin/step-up';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { userErrors, type FormErrors, type Say } from '@/lib/admin-errors';
import { api } from '@/lib/api';
import { todayInBerlin } from '@/lib/format';

const selectClass = 'h-11 w-full rounded-sm border border-border-control bg-surface px-3 text-sm md:h-[var(--control-height)]';
const checkClass = 'size-4 accent-[var(--color-primary)]';
const noErrors: FormErrors = { fields: {} };

interface SheetProps {
  view: UserRightsView;
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}

/** Form state shared by every sheet: errors, busy, and saving with the identity check. */
function useSave(onDone: () => void) {
  const t = useTranslations('users');
  const say: Say = (key, values) => t(key as never, values as never);
  const { guarded, dialog } = useStepUp();
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  const save = (action: () => Promise<void>) => {
    setBusy(true);
    setErrors(noErrors);
    return guarded(
      async () => {
        await action();
        setBusy(false);
        onDone();
      },
      (error) => {
        setErrors(userErrors(error, say));
        setBusy(false);
      },
    );
  };
  return { errors, setErrors, busy, save, stepUpDialog: dialog };
}

function Footer({ onClose, busy, label }: { onClose: () => void; busy: boolean; label: string }) {
  const tCommon = useTranslations('common');
  return (
    <>
      <Button variant="outline" onClick={onClose}>
        {tCommon('cancel')}
      </Button>
      <Button type="submit" disabled={busy}>
        {label}
      </Button>
    </>
  );
}

function Choices({ legend, children, error }: { legend: string; children: ReactNode; error?: string }) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      {children}
      {error ? <p className="text-sm text-status-danger-fg">{error}</p> : null}
    </fieldset>
  );
}

// ── Add right ──────────────────────────────────────────────────────────────

export function AddRightSheet({ view, open, onClose, onDone, catalogue }: SheetProps & { catalogue: CataloguePermission[] }) {
  const t = useTranslations('users');
  const tSystem = useTranslations('system');
  const rowName = useRowName();
  const permissionName = usePermissionName();
  const roleName = useRoleName();
  const { errors, setErrors, busy, save, stepUpDialog } = useSave(onDone);
  const rows = [...new Set(catalogue.map((p) => p.rowKey))];
  const [rowKey, setRowKey] = useState('');
  const [key, setKey] = useState('');
  const [effect, setEffect] = useState<'GRANT' | 'DENY'>('GRANT');
  const [where, setWhere] = useState('');
  const [validFrom, setValidFrom] = useState(todayInBerlin());
  const [validTo, setValidTo] = useState('');
  const [reason, setReason] = useState('');

  const permission = catalogue.find((p) => p.key === key);
  const options = catalogue.filter((p) => p.rowKey === rowKey);
  const firstRole = view.assignments[0]?.role;

  function submit(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    if (!permission) fields.permissionKey = t('required');
    const scope = permission?.groupOnly ? 'GROUP_WIDE' : where;
    if (!scope) fields.scope = t('required');
    if (!validFrom) fields.validFrom = t('required');
    if (effect === 'GRANT' && permission?.sensitive && !validTo) fields.validTo = t('end-date-required');
    if ((effect === 'DENY' || permission?.sensitive) && !reason.trim()) fields.reason = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    const body = {
      permissionKey: key,
      effect,
      ...(scope === 'GROUP_WIDE' || scope === 'ALL_HOTELS' ? { scopeType: scope } : { scopeType: 'UNIT', scopeUnitId: scope }),
      validFrom,
      validTo: validTo || null,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    };
    void save(() => api(`/admin/users/${view.account.id}/overrides/${crypto.randomUUID()}`, { method: 'PUT', body }));
  }

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        title={tSystem('add-right')}
        subtitle={firstRole ? `${view.account.displayName} · ${roleName(firstRole)}` : view.account.displayName}
        closeLabel={t('close')}
        onSubmit={submit}
        footer={<Footer onClose={onClose} busy={busy} label={t('add')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        <Field label={`${tSystem('module')} *`} htmlFor="grant-module">
          <select
            id="grant-module"
            className={selectClass}
            value={rowKey}
            onChange={(e) => {
              setRowKey(e.target.value);
              setKey('');
            }}
          >
            <option value="">{t('choose')}</option>
            {rows.map((row) => (
              <option key={row} value={row}>
                {rowName(row)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={`${t('field-right')} *`} htmlFor="grant-key" error={errors.fields.permissionKey}>
          <select id="grant-key" className={selectClass} value={key} disabled={!rowKey} onChange={(e) => setKey(e.target.value)}>
            <option value="">{t('choose')}</option>
            {options.map((p) => (
              <option key={p.key} value={p.key} disabled={p.centralOnly && !view.may.crossProperty}>
                {permissionName(p.key)}
                {p.sensitive ? ` · ${t('sensitive')}` : ''}
                {p.centralOnly ? ` · ${t('central-only')}` : ''}
              </option>
            ))}
          </select>
        </Field>
        <Choices legend={t('field-effect')}>
          {(['GRANT', 'DENY'] as const).map((value) => (
            <label key={value} className="flex items-center gap-2 text-sm">
              <input type="radio" name="grant-effect" className={checkClass} checked={effect === value} onChange={() => setEffect(value)} />
              {t(value === 'GRANT' ? 'effect-grant' : 'effect-deny')}
            </label>
          ))}
        </Choices>
        {permission?.groupOnly ? (
          <p className="text-sm text-fg-muted">{t('group-only-hint')}</p>
        ) : (
          <Field label={`${t('field-hotel')} *`} htmlFor="grant-where" error={errors.fields.scope ?? errors.fields.scopeUnitId}>
            <select id="grant-where" className={selectClass} value={where} onChange={(e) => setWhere(e.target.value)}>
              <option value="">{t('choose')}</option>
              {view.grantUnits.map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.name}
                </option>
              ))}
              {view.may.crossProperty ? <option value="ALL_HOTELS">{tSystem('all-current-and-future-hotels')}</option> : null}
              {view.may.crossProperty ? <option value="GROUP_WIDE">{t('reach-group')}</option> : null}
            </select>
          </Field>
        )}
        <Field label={`${t('field-valid-from')} *`} htmlFor="grant-from" error={errors.fields.validFrom}>
          <Input id="grant-from" type="date" min={todayInBerlin()} value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
        </Field>
        <Field
          label={permission?.sensitive && effect === 'GRANT' ? `${t('field-valid-to')} *` : t('field-valid-to')}
          htmlFor="grant-to"
          error={errors.fields.validTo}
        >
          <Input
            id="grant-to"
            type="date"
            min={validFrom || todayInBerlin()}
            value={validTo}
            invalid={Boolean(errors.fields.validTo)}
            onChange={(e) => setValidTo(e.target.value)}
          />
        </Field>
        <Field
          label={permission?.sensitive || effect === 'DENY' ? `${t('field-reason')} *` : t('field-reason')}
          htmlFor="grant-reason"
          error={errors.fields.reason}
        >
          <textarea
            id="grant-reason"
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="w-full rounded-sm border border-border-control bg-surface px-3 py-2 text-base md:text-sm"
          />
        </Field>
        <p className="text-xs text-fg-muted">{t('add-right-note')}</p>
      </Sheet>
      {stepUpDialog}
    </>
  );
}

// ── Change profile ─────────────────────────────────────────────────────────

export function ChangeProfileSheet({ view, open, onClose, onDone }: SheetProps) {
  const t = useTranslations('users');
  const tSystem = useTranslations('system');
  const roleName = useRoleName();
  const scopeLabel = useScopeLabel();
  const { errors, setErrors, busy, save, stepUpDialog } = useSave(onDone);
  const current = view.assignments.filter((a) => a.state === 'ACTIVE');
  const [fromId, setFromId] = useState(current[0]?.id ?? '');
  const [roleId, setRoleId] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState(todayInBerlin());
  const from = current.find((a) => a.id === fromId);
  const choices = view.roles.filter((role) => role.id !== from?.role.id && (from?.scopeType === 'UNIT' || role.allowsGroupScopes));

  function submit(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    if (!fromId) fields.fromAssignmentId = t('required');
    if (!roleId) fields.roleId = t('required');
    if (!effectiveFrom) fields.effectiveFrom = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    void save(() => api(`/admin/users/${view.account.id}/change-profile`, { body: { fromAssignmentId: fromId, roleId, effectiveFrom } }));
  }

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        title={tSystem('change-profile')}
        subtitle={t('change-profile-subtitle', { name: view.account.displayName })}
        closeLabel={t('close')}
        onSubmit={submit}
        footer={<Footer onClose={onClose} busy={busy || current.length === 0} label={tSystem('change-profile')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        {current.length === 0 ? <p className="text-sm text-fg-muted">{t('no-profile')}</p> : null}
        {current.length > 1 ? (
          <Field label={`${t('field-current-profile')} *`} htmlFor="profile-from" error={errors.fields.fromAssignmentId}>
            <select
              id="profile-from"
              className={selectClass}
              value={fromId}
              onChange={(e) => {
                setFromId(e.target.value);
                setRoleId('');
              }}
            >
              {current.map((a) => (
                <option key={a.id} value={a.id}>
                  {roleName(a.role)} · {scopeLabel(a)}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        <Choices legend={`${tSystem('profile')} *`} error={errors.fields.roleId}>
          {choices.map((role) => (
            <label key={role.id} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="profile-role"
                className={checkClass}
                checked={roleId === role.id}
                onChange={() => setRoleId(role.id)}
              />
              {roleName(role)}
            </label>
          ))}
        </Choices>
        <Field label={`${t('field-valid-from')} *`} htmlFor="profile-date" error={errors.fields.effectiveFrom}>
          <Input
            id="profile-date"
            type="date"
            min={todayInBerlin()}
            value={effectiveFrom}
            onChange={(e) => setEffectiveFrom(e.target.value)}
          />
        </Field>
        <p className="text-xs text-fg-muted">{tSystem('the-new-profiles-rights-replace')}</p>
      </Sheet>
      {stepUpDialog}
    </>
  );
}

// ── Edit field right ───────────────────────────────────────────────────────

export function FieldRightSheet({ view, open, onClose, onDone }: SheetProps) {
  const t = useTranslations('users');
  const tSystem = useTranslations('system');
  const tCommon = useTranslations('common');
  const fieldName = useFieldName();
  const { errors, setErrors, busy, save, stepUpDialog } = useSave(onDone);
  const [fieldKey, setFieldKey] = useState(view.fields[0]?.key ?? '');
  const field = view.fields.find((f) => f.key === fieldKey);
  const units = view.grantUnits.filter((unit) => field?.units.some((u) => u.unitId === unit.id));
  const [unitId, setUnitId] = useState(units[0]?.id ?? '');
  const state = field?.units.find((u) => u.unitId === unitId);
  const [choice, setChoice] = useState<boolean | null>(null);
  const visible = choice ?? state?.visible ?? false;
  const [validTo, setValidTo] = useState('');
  const [reason, setReason] = useState('');
  const throughProfile = state?.via === 'PROFILE';
  const granting = visible && !state?.visible;

  function submit(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    if (!unitId) fields.unitId = t('required');
    if (granting && field?.sensitive && !validTo) fields.validTo = t('end-date-required');
    if (granting && field?.sensitive && !reason.trim()) fields.reason = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    if (visible === (state?.visible ?? false)) return onClose();
    void save(() =>
      api(`/admin/users/${view.account.id}/field-visibility/${fieldKey}`, {
        method: 'PUT',
        body: { visible, unitId, validTo: validTo || null, ...(reason.trim() ? { reason: reason.trim() } : {}) },
      }),
    );
  }

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        title={tSystem('edit-field-right')}
        subtitle={field ? `${view.account.displayName} · ${fieldName(field.key)}` : view.account.displayName}
        closeLabel={t('close')}
        onSubmit={submit}
        footer={<Footer onClose={onClose} busy={busy || throughProfile || units.length === 0} label={tCommon('save')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        <Field label={`${t('field-field')} *`} htmlFor="field-key">
          <select
            id="field-key"
            className={selectClass}
            value={fieldKey}
            onChange={(e) => {
              setFieldKey(e.target.value);
              setChoice(null);
            }}
          >
            {view.fields.map((f) => (
              <option key={f.key} value={f.key}>
                {fieldName(f.key)}
              </option>
            ))}
          </select>
        </Field>
        {units.length === 0 ? <p className="text-sm text-fg-muted">{t('field-no-hotel')}</p> : null}
        {units.length > 1 ? (
          <Field label={`${t('field-hotel')} *`} htmlFor="field-unit" error={errors.fields.unitId}>
            <select
              id="field-unit"
              className={selectClass}
              value={unitId}
              onChange={(e) => {
                setUnitId(e.target.value);
                setChoice(null);
              }}
            >
              {units.map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.name}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        <Choices legend={`${t('field-display')} *`}>
          {[true, false].map((value) => (
            <label key={String(value)} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="field-display"
                className={checkClass}
                checked={visible === value}
                disabled={throughProfile}
                onChange={() => setChoice(value)}
              />
              {t(value ? 'display-visible' : 'display-hidden')}
            </label>
          ))}
        </Choices>
        {throughProfile ? <p className="text-sm text-fg-muted">{t('field-through-profile')}</p> : null}
        {!visible ? (
          <Field label={t('field-replacement')} htmlFor="field-replacement">
            <Input id="field-replacement" value={field?.replacementText ?? ''} disabled readOnly />
          </Field>
        ) : null}
        {granting && field?.sensitive ? (
          <>
            <Field label={`${t('field-valid-to')} *`} htmlFor="field-to" error={errors.fields.validTo}>
              <Input
                id="field-to"
                type="date"
                min={todayInBerlin()}
                value={validTo}
                invalid={Boolean(errors.fields.validTo)}
                onChange={(e) => setValidTo(e.target.value)}
              />
            </Field>
            <Field label={`${t('field-reason')} *`} htmlFor="field-reason" error={errors.fields.reason}>
              <Input id="field-reason" value={reason} invalid={Boolean(errors.fields.reason)} onChange={(e) => setReason(e.target.value)} />
            </Field>
          </>
        ) : null}
        <p className="text-xs text-fg-muted">{t('field-note', { name: view.account.displayName })}</p>
      </Sheet>
      {stepUpDialog}
    </>
  );
}

// ── Assign hotels ──────────────────────────────────────────────────────────

export function AssignHotelsSheet({ view, open, onClose, onDone }: SheetProps) {
  const t = useTranslations('users');
  const tSystem = useTranslations('system');
  const tCommon = useTranslations('common');
  const roleName = useRoleName();
  const { errors, setErrors, busy, save, stepUpDialog } = useSave(onDone);
  const inUnit = (unitId: string) => view.assignments.filter((a) => a.scopeType === 'UNIT' && a.unit?.id === unitId);
  const everywhere = view.assignments.filter((a) => a.scopeType === 'ALL_HOTELS');
  const [chosen, setChosen] = useState<string[]>(view.grantUnits.filter((u) => inUnit(u.id).length > 0).map((u) => u.id));
  const [allHotels, setAllHotels] = useState(everywhere.length > 0);
  const [roleId, setRoleId] = useState(view.assignments[0]?.role.id ?? '');
  const [validTo, setValidTo] = useState('');
  const [reason, setReason] = useState('');
  const role = view.roles.find((r) => r.id === roleId);
  const added = chosen.filter((unitId) => inUnit(unitId).length === 0);
  const removed = view.grantUnits.filter((u) => inUnit(u.id).length > 0 && !chosen.includes(u.id));
  const addsAll = allHotels && everywhere.length === 0;
  const mayAll = view.may.crossProperty && role?.allowsGroupScopes === true;

  function submit(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    if ((added.length > 0 || addsAll) && !roleId) fields.roleId = t('required');
    if (addsAll && !reason.trim()) fields.reason = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    const base = `/admin/users/${view.account.id}/role-assignments`;
    void save(async () => {
      for (const unitId of added) {
        await api(`${base}/${crypto.randomUUID()}`, {
          method: 'PUT',
          body: { roleId, scopeType: 'UNIT', scopeUnitId: unitId, validTo: validTo || null },
        });
      }
      if (addsAll)
        await api(`${base}/${crypto.randomUUID()}`, { method: 'PUT', body: { roleId, scopeType: 'ALL_HOTELS', reason: reason.trim() } });
      for (const unit of removed) for (const a of inUnit(unit.id)) await api(`${base}/${a.id}/end`, { body: {} });
      if (!allHotels) for (const a of everywhere) await api(`${base}/${a.id}/end`, { body: {} });
    });
  }

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        title={tSystem('assign-hotels')}
        subtitle={
          view.assignments[0] ? `${view.account.displayName} · ${roleName(view.assignments[0].role, false)}` : view.account.displayName
        }
        closeLabel={t('close')}
        onSubmit={submit}
        footer={<Footer onClose={onClose} busy={busy} label={tCommon('save')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        <Choices legend={t('field-hotels')}>
          {view.grantUnits.map((unit) => (
            <label key={unit.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className={checkClass}
                checked={chosen.includes(unit.id)}
                onChange={() => setChosen(chosen.includes(unit.id) ? chosen.filter((id) => id !== unit.id) : [...chosen, unit.id])}
              />
              {unit.name}
            </label>
          ))}
        </Choices>
        {removed.length > 0 ? (
          <Alert tone="warning" title={t('hotels-removed', { hotels: removed.map((u) => u.shortName).join(', ') })} />
        ) : null}
        <Field label={`${t('field-rights-in-new')} *`} htmlFor="hotels-role" error={errors.fields.roleId}>
          <select id="hotels-role" className={selectClass} value={roleId} onChange={(e) => setRoleId(e.target.value)}>
            <option value="">{t('choose')}</option>
            {view.roles.map((r) => (
              <option key={r.id} value={r.id}>
                {roleName(r)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('field-valid-to')} htmlFor="hotels-to" error={errors.fields.validTo}>
          <Input id="hotels-to" type="date" min={todayInBerlin()} value={validTo} onChange={(e) => setValidTo(e.target.value)} />
        </Field>
        <label className={`flex items-center gap-2 text-sm ${mayAll || allHotels ? '' : 'text-fg-muted'}`}>
          <input
            type="checkbox"
            className={checkClass}
            checked={allHotels}
            disabled={!mayAll && !allHotels}
            onChange={(e) => setAllHotels(e.target.checked)}
          />
          {tSystem('all-current-and-future-hotels')}
        </label>
        {addsAll ? (
          <Field label={`${t('field-reason')} *`} htmlFor="hotels-reason" error={errors.fields.reason}>
            <Input id="hotels-reason" value={reason} invalid={Boolean(errors.fields.reason)} onChange={(e) => setReason(e.target.value)} />
          </Field>
        ) : null}
        <p className="text-xs text-fg-muted">{tSystem('only-central-grants-crosshotel-rights')}</p>
      </Sheet>
      {stepUpDialog}
    </>
  );
}

// ── Restore default profile ────────────────────────────────────────────────

export function RestoreDialog({ view, open, onClose, onDone }: SheetProps) {
  const t = useTranslations('users');
  const tSystem = useTranslations('system');
  const tCommon = useTranslations('common');
  const roleName = useRoleName();
  const { errors, setErrors, busy, save, stepUpDialog } = useSave(onDone);
  const [reason, setReason] = useState('');
  const profiles = [...new Set(view.assignments.filter((a) => a.state === 'ACTIVE').map((a) => roleName(a.role)))].join(', ') || '—';

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason.trim()) return setErrors({ fields: { reason: t('required') } });
    void save(() => api(`/admin/users/${view.account.id}/restore-default-profile`, { body: { reason: reason.trim() } }));
  }

  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        title={tSystem('restore-default-profile')}
        closeLabel={t('close')}
        footer={
          <>
            <Button variant="outline" onClick={onClose}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" form="restore-default" disabled={busy}>
              {tSystem('restore')}
            </Button>
          </>
        }
      >
        <form id="restore-default" onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <p className="text-sm">{t('restore-text', { name: view.account.displayName, profile: profiles })}</p>
          {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
          <Field label={`${t('field-reason')} *`} htmlFor="restore-reason" error={errors.fields.reason}>
            <Input id="restore-reason" value={reason} invalid={Boolean(errors.fields.reason)} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <p className="text-xs text-fg-muted">{t('logged-note')}</p>
        </form>
      </Dialog>
      {stepUpDialog}
    </>
  );
}
