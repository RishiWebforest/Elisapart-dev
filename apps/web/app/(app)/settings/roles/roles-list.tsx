'use client';
// SA-06 Roles & profiles. States: base, profile rights (read-only), custom role (create and edit),
// in use. Standard profiles are fixed; a custom role holds ordinary rights only (G-19) and is
// deactivated, never deleted (G-20).
import type { CataloguePermission, LevelCell, RoleDetail, RoleList, RoleSummary } from '@elisapart/core';
import { ChevronRight, Lock, Plus, Users } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { lastDay, useFieldName, usePermissionName, useRoleName, useRowName } from '@/components/admin/access';
import { Badge } from '@/components/admin/badge';
import { PageHeader } from '@/components/admin/page-header';
import { FieldRow, Panel } from '@/components/admin/panel';
import { UsersTabs } from '@/components/admin/users-tabs';
import { Sheet } from '@/components/admin/sheet';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { userErrors, type FormErrors, type Say } from '@/lib/admin-errors';
import { api } from '@/lib/api';
import { newId } from '@/lib/ids';

const selectClass = 'h-11 w-full rounded-sm border border-border-control bg-surface px-3 text-sm md:h-[var(--control-height)]';
const checkClass = 'size-4 accent-[var(--color-primary)]';
const noErrors: FormErrors = { fields: {} };

interface Editing {
  /** Set when an existing custom role is changed. */
  role: RoleDetail | null;
  name: string;
  basedOnRoleId: string;
  keys: string[];
}

export function RolesList({ list, catalogue, supportTab }: { list: RoleList; catalogue: CataloguePermission[]; supportTab: boolean }) {
  const t = useTranslations('users');
  const tSystem = useTranslations('system');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const roleName = useRoleName();
  const rowName = useRowName();
  const permissionName = usePermissionName();
  const fieldName = useFieldName();
  const say: Say = (key, values) => t(key as never, values as never);
  const [shown, setShown] = useState<RoleDetail | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  /** The groups of rights touched in the open form (they stay open). */
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [inUse, setInUse] = useState<RoleDetail | null>(null);
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const ordinary = catalogue.filter((p) => !p.sensitive);
  const rows = [...new Set(ordinary.map((p) => p.rowKey))];
  const sensitiveKeys = new Set(catalogue.filter((p) => p.sensitive).map((p) => p.key));

  const levels = (row: { read: LevelCell; edit: LevelCell; approve: LevelCell }) => {
    const parts = (
      [
        ['read', 'level-read'],
        ['edit', 'level-edit'],
        ['approve', 'level-approve'],
      ] as const
    )
      .filter(([cell]) => row[cell] !== 'NONE')
      .map(([cell, key]) => {
        const value = row[cell];
        const word = t(key).toLowerCase();
        return value === 'ALL' ? word : `${word} (${t(`cell-${value.toLowerCase()}` as 'cell-partial')})`;
      });
    return parts.join(', ') || t('no-access');
  };
  const holders = (role: RoleSummary) =>
    role.holders.deactivated > 0
      ? t('holders-mixed', { active: role.holders.active, deactivated: role.holders.deactivated })
      : t('holders', { count: role.holders.active });
  const describe = (role: RoleSummary) => {
    const key = `profile-${role.key.toLowerCase()}`;
    const text = role.kind === 'STANDARD' && t.has(key as never) ? t(key as never) : (role.description ?? '');
    return [text, holders(role)].filter(Boolean).join(' · ');
  };

  async function open(role: RoleSummary) {
    setProblem(null);
    try {
      setShown(await api<RoleDetail>(`/admin/roles/${role.id}`));
    } catch (error) {
      setProblem(userErrors(error, say).form ?? t('error'));
    }
  }

  async function chooseBase(basedOnRoleId: string, current: Editing) {
    setEditing((now) => (now ? { ...now, basedOnRoleId } : now));
    if (!basedOnRoleId || current.role) return;
    // A new role starts with the ordinary rights of its base; untick what it should not have. Review 11 F-40: the base's
    // rights join the ticks made while they loaded (the form as it is then, not as it was when the base was chosen).
    try {
      const base = await api<RoleDetail>(`/admin/roles/${basedOnRoleId}`);
      const keys = base.permissions.map((p) => p.key).filter((key) => !sensitiveKeys.has(key));
      setEditing((now) =>
        now && !now.role && now.basedOnRoleId === basedOnRoleId ? { ...now, keys: [...new Set([...now.keys, ...keys])] } : now,
      );
    } catch {
      // The base stays chosen; its rights are ticked by hand.
    }
  }

  function closeEditing() {
    setEditing(null);
    setTouched(new Set());
    setErrors(noErrors);
    setBusy(false);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const fields: Record<string, string> = {};
    if (!editing.role && !editing.name.trim()) fields.name = t('required');
    if (!editing.role && !editing.basedOnRoleId) fields.basedOnRoleId = t('required');
    if (editing.keys.length === 0) fields.permissions = t('choose-right');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    setBusy(true);
    try {
      if (editing.role) {
        await api(`/admin/roles/${editing.role.id}/permissions`, {
          method: 'PUT',
          body: { version: editing.role.version, permissionKeys: editing.keys },
        });
      } else {
        await api(`/admin/roles/${newId()}`, {
          method: 'PUT',
          body: { name: editing.name.trim(), basedOnRoleId: editing.basedOnRoleId, permissionKeys: editing.keys },
        });
      }
      closeEditing();
      setShown(null);
      router.refresh();
    } catch (error) {
      setErrors(userErrors(error, say));
      setBusy(false);
    }
  }

  async function setActive(role: RoleDetail, active: boolean) {
    setBusy(true);
    setProblem(null);
    try {
      await api(`/admin/roles/${role.id}/${active ? 'reactivate' : 'deactivate'}`, { body: {} });
      setInUse(null);
      setShown(null);
      router.refresh();
    } catch (error) {
      setInUse(null);
      setProblem(userErrors(error, say).form ?? t('error'));
    } finally {
      setBusy(false);
    }
  }

  function deactivate(role: RoleDetail) {
    if (role.holderList.length > 0) setInUse(role);
    else void setActive(role, false);
  }

  const rowOfKey = (key: string) => ordinary.find((p) => p.key === key)?.rowKey ?? '';
  const toggle = (current: Editing, key: string) => {
    setTouched((rows) => new Set(rows).add(rowOfKey(key)));
    setEditing((now) => {
      const keys = (now ?? current).keys;
      return { ...(now ?? current), keys: keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key] };
    });
  };

  const openEnded = inUse?.holderList.filter((h) => h.endsAt === null) ?? [];
  const latestEnd = inUse?.holderList
    .map((h) => h.endsAt)
    .filter((end): end is string => end !== null)
    .sort()
    .at(-1);

  const roleRow = (role: RoleSummary) => (
    <li key={role.id}>
      <button
        type="button"
        onClick={() => void open(role)}
        className="flex w-full items-center gap-3 rounded-md border border-border px-4 py-3 text-start hover:bg-muted"
      >
        <Users aria-hidden className="size-5 shrink-0 text-fg-muted" />
        <div className="min-w-0 flex-1">
          <p className="font-medium">{role.kind === 'STANDARD' ? `${role.key} · ${roleName(role, false)}` : roleName(role)}</p>
          <p className="text-xs text-fg-muted">{describe(role)}</p>
        </div>
        {role.kind === 'STANDARD' ? (
          <span className="flex items-center gap-1 text-xs text-fg-muted">
            <Lock aria-hidden className="size-4" />
            <span className="sr-only sm:not-sr-only">{t('default')}</span>
          </span>
        ) : role.active ? null : (
          <Badge>{tSystem('inactive')}</Badge>
        )}
        <ChevronRight aria-hidden className="size-4 text-fg-muted rtl:rotate-180" />
      </button>
    </li>
  );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={tNav('roles-profiles')}
        subtitle={t('roles-subtitle', { standard: list.standard.length, custom: list.custom.length })}
        actions={
          list.may.manage ? (
            <Button onClick={() => setEditing({ role: null, name: '', basedOnRoleId: '', keys: [] })}>
              <Plus aria-hidden />
              {tSystem('create-custom-role')}
            </Button>
          ) : null
        }
      />
      <UsersTabs current="/settings/roles" support={supportTab} />
      <p className="text-sm text-fg-muted">{tSystem('standard-profiles-set-the-basic')}</p>
      {problem ? <Alert tone="danger" title={problem} /> : null}

      <Panel title={tSystem('standard-profiles')}>
        <ul className="flex flex-col gap-2">{list.standard.map(roleRow)}</ul>
      </Panel>
      <Panel title={tSystem('custom-roles')}>
        {list.custom.length === 0 ? <p className="text-sm text-fg-muted">{t('no-custom-roles')}</p> : null}
        <ul className="flex flex-col gap-2">{list.custom.map(roleRow)}</ul>
      </Panel>

      <Sheet
        open={shown !== null && editing === null}
        onClose={() => setShown(null)}
        title={shown ? roleName(shown) : ''}
        subtitle={
          shown?.kind === 'STANDARD' ? t('standard-fixed') : shown ? t('custom-based-on', { base: shown.basedOnKey ?? '—' }) : undefined
        }
        closeLabel={t('close')}
        onSubmit={() => setShown(null)}
        footer={
          <>
            {shown && shown.kind === 'CUSTOM' && list.may.manage ? (
              <>
                {shown.active ? (
                  <Button variant="outline" disabled={busy} onClick={() => deactivate(shown)}>
                    {t('deactivate')}
                  </Button>
                ) : (
                  <Button variant="outline" disabled={busy} onClick={() => void setActive(shown, true)}>
                    {t('reactivate')}
                  </Button>
                )}
                <Button
                  variant="outline"
                  onClick={() =>
                    setEditing({ role: shown, name: roleName(shown), basedOnRoleId: '', keys: shown.permissions.map((p) => p.key) })
                  }
                >
                  {t('edit-rights')}
                </Button>
              </>
            ) : null}
            <Button type="submit" variant="outline">
              {t('close')}
            </Button>
          </>
        }
      >
        {shown ? (
          <>
            <dl>
              {shown.rows.map((row) => (
                <FieldRow key={row.rowKey} label={rowName(row.rowKey)}>
                  {levels(row)}
                </FieldRow>
              ))}
              {shown.rows.length === 0 ? <p className="text-sm text-fg-muted">{t('profile-empty')}</p> : null}
              {shown.fields.map((field) => (
                <FieldRow key={field.key} label={fieldName(field.key)}>
                  {t(field.visible ? 'field-visible-short' : 'field-hidden')}
                </FieldRow>
              ))}
            </dl>
            {shown.holderList.length > 0 ? (
              <p className="text-sm text-fg-muted">
                {t('held-by', {
                  names: shown.holderList
                    .slice(0, 8)
                    .map((h) => h.displayName)
                    .join(', '),
                  more: Math.max(0, shown.holderList.length - 8),
                })}
              </p>
            ) : null}
            <p className="text-xs text-fg-muted">
              {shown.kind === 'STANDARD' ? tSystem('default-profiles-are-fixed-grant') : tSystem('roles-are-never-deleted-only')}
            </p>
          </>
        ) : null}
      </Sheet>

      <Sheet
        open={editing !== null}
        onClose={closeEditing}
        title={editing?.role ? t('edit-role-title', { name: editing.name }) : tSystem('create-custom-role')}
        subtitle={editing?.role ? undefined : t('custom-subtitle')}
        closeLabel={t('close')}
        onSubmit={(event) => void save(event)}
        footer={
          <>
            <Button variant="outline" onClick={closeEditing}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {editing?.role ? tCommon('save') : tSystem('create-role')}
            </Button>
          </>
        }
      >
        {editing ? (
          <>
            {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
            {editing.role ? null : (
              <>
                <Field label={`${t('col-name')} *`} htmlFor="role-name" error={errors.fields.name}>
                  <Input
                    id="role-name"
                    value={editing.name}
                    invalid={Boolean(errors.fields.name)}
                    onChange={(e) => {
                      const name = e.target.value;
                      setEditing((now) => (now ? { ...now, name } : now));
                    }}
                  />
                </Field>
                <Field label={`${t('field-base')} *`} htmlFor="role-base" error={errors.fields.basedOnRoleId} hint={t('base-hint')}>
                  <select
                    id="role-base"
                    className={selectClass}
                    value={editing.basedOnRoleId}
                    onChange={(e) => void chooseBase(e.target.value, editing)}
                  >
                    <option value="">{t('choose')}</option>
                    {list.standard.map((role) => (
                      <option key={role.id} value={role.id}>
                        {roleName(role)}
                      </option>
                    ))}
                  </select>
                </Field>
              </>
            )}
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium">{tSystem('rights')}</legend>
              {errors.fields.permissions ? <p className="text-sm text-status-danger-fg">{errors.fields.permissions}</p> : null}
              {rows.map((row) => {
                const permissions = ordinary.filter((p) => p.rowKey === row);
                const ticked = permissions.filter((p) => editing.keys.includes(p.key)).length;
                return (
                  // Review 11 F-40: a group stays open while it is touched (unticking its last right does not fold it).
                  <details key={row} className="rounded-md border border-border px-3 py-2" open={ticked > 0 || touched.has(row)}>
                    <summary className="cursor-pointer text-sm font-medium">
                      {rowName(row)}
                      <span className="ms-2 text-xs font-normal text-fg-muted">
                        {t('ticked-of', { ticked, total: permissions.length })}
                      </span>
                    </summary>
                    <div className="mt-2 flex flex-col gap-2">
                      {permissions.map((p) => (
                        <label key={p.key} className="flex items-start gap-2 text-sm">
                          <input
                            type="checkbox"
                            className={`${checkClass} mt-0.5`}
                            checked={editing.keys.includes(p.key)}
                            onChange={() => toggle(editing, p.key)}
                          />
                          <span>
                            {permissionName(p.key)}
                            {p.centralOnly ? <span className="text-fg-muted"> · {t('central-only')}</span> : null}
                          </span>
                        </label>
                      ))}
                    </div>
                  </details>
                );
              })}
              <label className="flex items-center gap-2 text-sm text-fg-muted">
                <input type="checkbox" className={checkClass} disabled checked={false} readOnly />
                {t('hr-payroll-data')}
              </label>
              <p className="text-xs text-fg-muted">{tSystem('hr-and-payroll-data-can')}</p>
            </fieldset>
          </>
        ) : null}
      </Sheet>

      <Dialog
        open={inUse !== null}
        onClose={() => setInUse(null)}
        title={tSystem('role-in-use')}
        closeLabel={t('close')}
        footer={
          <>
            <Button variant="outline" onClick={() => setInUse(null)}>
              {tCommon('cancel')}
            </Button>
            {inUse && openEnded.length === 0 && latestEnd ? (
              <Button disabled={busy} onClick={() => void setActive(inUse, false)}>
                {t('expire-on', { date: lastDay(latestEnd) })}
              </Button>
            ) : null}
          </>
        }
      >
        {inUse ? (
          <>
            <p className="text-sm">
              {openEnded.length > 0
                ? t('in-use-open', {
                    role: roleName(inUse),
                    names: openEnded
                      .slice(0, 5)
                      .map((h) => h.displayName)
                      .join(', '),
                  })
                : t('in-use-limited', {
                    role: roleName(inUse),
                    names: inUse.holderList
                      .slice(0, 5)
                      .map((h) => h.displayName)
                      .join(', '),
                    date: latestEnd ? lastDay(latestEnd) : '',
                  })}
            </p>
            <p className="text-xs text-fg-muted">{tSystem('roles-are-never-deleted-only')}</p>
          </>
        ) : null}
      </Dialog>
    </div>
  );
}
