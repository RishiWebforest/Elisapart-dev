'use client';
// SA-22 Group structure. States: base, all-future-hotels right (edit hotel set), owner extended
// rights (additional right), add group manager, edit hotel director. The screen is a view of role
// assignments; every dialog saves through the granting rules, so a missing right or a missing
// identity check is refused the same way as in the rights editor.
import type { CataloguePermission, GroupMember, GroupStructure, OwnerMember } from '@elisapart/core';
import { Building2, LockKeyhole, User, Users } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent, type ReactNode } from 'react';
import { usePermissionName, useRowName } from '@/components/admin/access';
import { checkClass, Choices, selectClass, SheetFooter, textareaClass, useSave } from '@/components/admin/form';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { UsersTabs } from '@/components/admin/users-tabs';
import { DateField } from '@/components/ui/date-field';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/label';
import { listLoader, PickerField } from '@/components/ui/picker';
import { api, ApiError } from '@/lib/api';
import { formatDate, todayInBerlin } from '@/lib/format';
import { newId } from '@/lib/ids';

type Hotel = GroupStructure['hotels'][number];
type Open =
  null | { kind: 'manager'; member: GroupMember | null } | { kind: 'owner'; owner: OwnerMember } | { kind: 'director'; hotel: Hotel };

function Row({ icon, title, text, action }: { icon: ReactNode; title: ReactNode; text: ReactNode; action?: ReactNode }) {
  return (
    <li className="flex items-center gap-3 rounded-md border border-border px-4 py-3">
      <span aria-hidden className="text-fg-muted [&_svg]:size-5">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        <p className="text-xs text-fg-muted">{text}</p>
      </div>
      {action}
    </li>
  );
}

export function GroupStructureView({
  view,
  catalogue,
  supportTab,
}: {
  view: GroupStructure;
  catalogue: CataloguePermission[];
  supportTab: boolean;
}) {
  const t = useTranslations('users');
  const tSystem = useTranslations('system');
  const tNav = useTranslations('nav');
  const router = useRouter();
  const [open, setOpen] = useState<Open>(null);

  const reachOf = (member: GroupMember) =>
    [
      ...(member.groupWide ? [t('scope-group')] : member.allHotels ? [tSystem('all-current-and-future-hotels')] : []),
      ...(member.groupWide ? [] : member.units.map((unit) => unit.shortName)),
    ].join(member.allHotels || member.groupWide ? ' · ' : ', ') || '—';
  const person = (id: string, name: string) =>
    view.may.manage ? (
      <Link href={`/settings/users/${id}/rights`} className="hover:underline">
        {name}
      </Link>
    ) : (
      name
    );
  const directorText = (hotel: Hotel) =>
    hotel.directors.length === 0
      ? t('group-no-director')
      : hotel.directors
          .map((d) => {
            const name = d.acting ? t('group-acting', { name: d.user.displayName }) : d.user.displayName;
            if (d.state === 'FUTURE') return t('group-from-date', { name, date: formatDate(new Date(d.validFrom)) });
            return d.endsAt ? t('group-until-date', { name, date: formatDate(new Date(new Date(d.endsAt).getTime() - 1)) }) : name;
          })
          .join(' · ');
  const edit = (onClick: () => void) =>
    view.may.manage ? (
      <Button variant="ghost" size="small" onClick={onClick}>
        {t('edit')}
      </Button>
    ) : undefined;
  const done = () => {
    setOpen(null);
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={tNav('group-structure')} subtitle={t('group-subtitle')} />
      <UsersTabs current="/settings/group" support={supportTab} />

      {view.may.manage ? (
        <div>
          <Button variant="outline" onClick={() => setOpen({ kind: 'manager', member: null })}>
            {tSystem('add-group-manager')}
          </Button>
        </div>
      ) : null}
      <p className="text-xs text-fg-muted">{tSystem('a-group-role-sees-only')}</p>

      <Panel title={tNav('owner')}>
        {view.owners.length === 0 ? <p className="text-sm text-fg-muted">{t('group-no-owner')}</p> : null}
        <ul className="flex flex-col gap-2">
          {view.owners.map((owner) => (
            <Row
              key={owner.user.id}
              icon={<User />}
              title={person(owner.user.id, owner.user.displayName)}
              text={[
                t('group-owner-reach', { reach: reachOf(owner) }),
                ...(owner.groupWide ? [] : [t('group-views')]),
                ...(owner.additionalRights > 0 ? [t('group-additional', { count: owner.additionalRights })] : []),
              ].join(' · ')}
              action={edit(() => setOpen({ kind: 'owner', owner }))}
            />
          ))}
        </ul>
      </Panel>

      <Panel title={tSystem('group-management')}>
        {view.groupManagers.length === 0 ? <p className="text-sm text-fg-muted">{t('group-no-manager')}</p> : null}
        <ul className="flex flex-col gap-2">
          {view.groupManagers.map((member) => (
            <Row
              key={member.user.id}
              icon={<Users />}
              title={person(member.user.id, member.user.displayName)}
              text={reachOf(member)}
              action={edit(() => setOpen({ kind: 'manager', member }))}
            />
          ))}
        </ul>
      </Panel>

      <Panel title={tSystem('hotel-directors')}>
        {view.hotels.length === 0 ? <p className="text-sm text-fg-muted">{t('group-no-hotels')}</p> : null}
        <ul className="flex flex-col gap-2">
          {view.hotels.map((hotel) => (
            <Row
              key={hotel.unit.id}
              icon={<Building2 />}
              title={hotel.unit.name}
              text={directorText(hotel)}
              action={edit(() => setOpen({ kind: 'director', hotel }))}
            />
          ))}
        </ul>
      </Panel>

      <Panel title={tSystem('central-areas')}>
        <ul className="flex flex-col gap-2">
          <Row
            icon={<LockKeyhole />}
            title={t('group-central-list')}
            text={view.central.map((p) => p.displayName).join(', ') || t('group-central-none')}
            action={
              <span className="flex items-center gap-1 text-xs text-fg-muted">
                <LockKeyhole aria-hidden className="size-4" />
                {t('group-central-badge')}
              </span>
            }
          />
        </ul>
      </Panel>

      {open?.kind === 'manager' ? <ManagerSheet view={view} member={open.member} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === 'owner' ? (
        <OwnerRightSheet view={view} owner={open.owner} catalogue={catalogue} onClose={() => setOpen(null)} onDone={done} />
      ) : null}
      {open?.kind === 'director' ? <DirectorSheet view={view} hotel={open.hotel} onClose={() => setOpen(null)} onDone={done} /> : null}
    </div>
  );
}

interface SheetProps {
  view: GroupStructure;
  onClose: () => void;
  onDone: () => void;
}

/** "Add group manager" (no member) and "Edit hotel set" (a member). */
function ManagerSheet({ view, member, onClose, onDone }: SheetProps & { member: GroupMember | null }) {
  const t = useTranslations('users');
  const tSystem = useTranslations('system');
  const tCommon = useTranslations('common');
  const tPick = useTranslations('pickers');
  const { errors, setErrors, busy, save, stepUpDialog } = useSave(onDone);
  const [userId, setUserId] = useState(member?.user.id ?? '');
  const [allHotels, setAllHotels] = useState(member?.allHotels ?? false);
  const [unitIds, setUnitIds] = useState<string[]>(member?.units.map((unit) => unit.id) ?? []);
  const [reason, setReason] = useState('');
  const candidates = view.people.filter((p) => !view.groupManagers.some((m) => m.user.id === p.id));
  // With "all current and future hotels" only Central is left to choose.
  const choosable = view.units.filter((unit) => !allHotels || unit.type === 'CENTRAL');
  const needsReason = allHotels && !member?.allHotels;

  function submit(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    if (!userId) fields.userId = t('required');
    const chosen = unitIds.filter((id) => choosable.some((unit) => unit.id === id));
    if (!allHotels && chosen.length === 0) fields.unitIds = t('group-choose-hotel');
    if (needsReason && !reason.trim()) fields.reason = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    void save(() =>
      api(`/admin/group-structure/group-managers/${userId}`, {
        method: 'PUT',
        body: { allHotels, unitIds: chosen, reason: reason.trim() || undefined },
      }),
    );
  }

  return (
    <>
      <Sheet
        open
        onClose={onClose}
        title={member ? tSystem('edit-hotel-set') : tSystem('add-group-manager')}
        subtitle={member ? t('group-hotel-set-subtitle', { name: member.user.displayName }) : t('group-manager-subtitle')}
        closeLabel={t('close')}
        onSubmit={submit}
        footer={<SheetFooter onClose={onClose} busy={busy} label={member ? tCommon('save') : t('add')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        {member ? null : (
          <Field label={`${t('field-person')} *`} htmlFor="manager-person" error={errors.fields.userId}>
            <PickerField
              id="manager-person"
              value={personOf(view, userId)}
              invalid={Boolean(errors.fields.userId)}
              title={tPick('choose-person')}
              searchLabel={tPick('search-name')}
              placeholder={t('choose-person')}
              load={listLoader(candidates.map((p) => ({ id: p.id, label: p.displayName })))}
              onChange={(item) => setUserId(item?.id ?? '')}
            />
          </Field>
        )}
        <Choices legend={`${member ? tSystem('access-to') : t('field-hotels')} *`} error={errors.fields.unitIds}>
          {view.may.crossProperty ? (
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="manager-reach" className={checkClass} checked={allHotels} onChange={() => setAllHotels(true)} />
              {tSystem('all-current-and-future-hotels')}
            </label>
          ) : null}
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name="manager-reach" className={checkClass} checked={!allHotels} onChange={() => setAllHotels(false)} />
            {tSystem('selected-hotels')}
          </label>
          {choosable.map((unit) => (
            <label key={unit.id} className="flex items-center gap-2 ps-6 text-sm">
              <input
                type="checkbox"
                className={checkClass}
                checked={unitIds.includes(unit.id)}
                onChange={() => setUnitIds(unitIds.includes(unit.id) ? unitIds.filter((id) => id !== unit.id) : [...unitIds, unit.id])}
              />
              {unit.name}
            </label>
          ))}
        </Choices>
        {needsReason ? (
          <Field label={`${t('field-reason')} *`} htmlFor="manager-reason" error={errors.fields.reason} hint={t('group-reason-hint')}>
            <textarea id="manager-reason" rows={3} className={textareaClass} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        ) : null}
        <p className="text-xs text-fg-muted">
          {allHotels ? tSystem('new-hotels-are-assigned-to') : tSystem('with-selected-hotels-new-hotels')}
        </p>
      </Sheet>
      {stepUpDialog}
    </>
  );
}

/** "Additional right" for an owner: one right, in the ticked hotels, until a date, with a reason. */
function OwnerRightSheet({
  view,
  owner,
  catalogue,
  onClose,
  onDone,
}: SheetProps & { owner: OwnerMember; catalogue: CataloguePermission[] }) {
  const t = useTranslations('users');
  const tSystem = useTranslations('system');
  const rowName = useRowName();
  const permissionName = usePermissionName();
  const { errors, setErrors, busy, save, stepUpDialog } = useSave(onDone);
  const [key, setKey] = useState('');
  const [unitIds, setUnitIds] = useState<string[]>([]);
  const [validTo, setValidTo] = useState('');
  const [reason, setReason] = useState('');
  // Rights that count in one hotel; central rights only for those who may give them.
  const offered = catalogue.filter((p) => !p.groupOnly && (!p.centralOnly || view.may.crossProperty));
  const rows = [...new Set(offered.map((p) => p.rowKey))];
  const permission = offered.find((p) => p.key === key);
  const hotels = owner.units.length > 0 && !owner.allHotels && !owner.groupWide ? owner.units : view.units;

  function submit(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    if (!permission) fields.permissionKey = t('required');
    if (unitIds.length === 0) fields.unitIds = t('group-choose-hotel');
    if (permission?.sensitive && !validTo) fields.validTo = t('end-date-required');
    if (!reason.trim()) fields.reason = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    // One grant per hotel, each with its own id so that a repeat after the identity check adds nothing twice.
    const grants = unitIds.map((unitId) => ({ unitId, id: newId() }));
    let granted = 0;
    void save(
      async () => {
        for (const grant of grants.slice(granted)) {
          await api(`/admin/users/${owner.user.id}/overrides/${grant.id}`, {
            method: 'PUT',
            body: {
              permissionKey: key,
              effect: 'GRANT',
              scopeType: 'UNIT',
              scopeUnitId: grant.unitId,
              validTo: validTo || null,
              reason: reason.trim(),
            },
          });
          granted += 1;
        }
      },
      // A refusal after the first hotel: say that some hotels have the right and some do not.
      () => (granted > 0 ? { form: t('group-partly-granted'), fields: {} } : undefined),
    );
  }

  return (
    <>
      <Sheet
        open
        onClose={onClose}
        title={t('additional-right')}
        subtitle={t('group-owner-subtitle', { name: owner.user.displayName })}
        closeLabel={t('close')}
        onSubmit={submit}
        footer={<SheetFooter onClose={onClose} busy={busy} label={t('grant-right')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        <Field label={`${t('field-right')} *`} htmlFor="owner-right" error={errors.fields.permissionKey}>
          <select id="owner-right" className={selectClass} value={key} onChange={(e) => setKey(e.target.value)}>
            <option value="">{t('choose')}</option>
            {rows.map((rowKey) => (
              <optgroup key={rowKey} label={rowName(rowKey)}>
                {offered
                  .filter((p) => p.rowKey === rowKey)
                  .map((p) => (
                    <option key={p.key} value={p.key}>
                      {permissionName(p.key)}
                      {p.sensitive ? ` · ${t('sensitive')}` : ''}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </Field>
        <Choices legend={`${t('field-hotels')} *`} error={errors.fields.unitIds ?? errors.fields.scopeUnitId}>
          {hotels.map((unit) => (
            <label key={unit.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className={checkClass}
                checked={unitIds.includes(unit.id)}
                onChange={() => setUnitIds(unitIds.includes(unit.id) ? unitIds.filter((id) => id !== unit.id) : [...unitIds, unit.id])}
              />
              {unit.name}
            </label>
          ))}
        </Choices>
        <Field
          label={permission?.sensitive ? `${t('field-valid-to')} *` : t('field-valid-to')}
          htmlFor="owner-until"
          error={errors.fields.validTo}
        >
          <DateField
            id="owner-until"
            min={todayInBerlin()}
            value={validTo}
            invalid={Boolean(errors.fields.validTo)}
            onChange={(value) => setValidTo(value)}
          />
        </Field>
        <Field label={`${t('field-reason')} *`} htmlFor="owner-reason" error={errors.fields.reason}>
          <textarea id="owner-reason" rows={3} className={textareaClass} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <p className="text-xs text-fg-muted">{tSystem('rights-beyond-reading-are-granted')}</p>
      </Sheet>
      {stepUpDialog}
    </>
  );
}

/** "Change hotel director": a person, acting or not, from a day. */
function DirectorSheet({ view, hotel, onClose, onDone }: SheetProps & { hotel: Hotel }) {
  const t = useTranslations('users');
  const tSystem = useTranslations('system');
  const tCommon = useTranslations('common');
  const tPick = useTranslations('pickers');
  const { errors, setErrors, busy, save, stepUpDialog } = useSave(onDone);
  const current = hotel.directors.find((d) => d.state === 'ACTIVE');
  const [userId, setUserId] = useState(current?.user.id ?? '');
  const [acting, setActing] = useState(current?.acting ?? false);
  const [effectiveFrom, setEffectiveFrom] = useState(todayInBerlin());

  function submit(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    if (!userId) fields.userId = t('required');
    if (!effectiveFrom) fields.effectiveFrom = t('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    void save(
      () => api(`/admin/group-structure/hotel-directors/${hotel.unit.id}`, { method: 'PUT', body: { userId, acting, effectiveFrom } }),
      (error) =>
        error instanceof ApiError && error.code === 'INVALID_STATE' ? { fields: { userId: t('group-already-director') } } : undefined,
    );
  }

  return (
    <>
      <Sheet
        open
        onClose={onClose}
        title={tSystem('change-hotel-director')}
        subtitle={hotel.unit.name}
        closeLabel={t('close')}
        onSubmit={submit}
        footer={<SheetFooter onClose={onClose} busy={busy} label={tCommon('save')} />}
      >
        {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
        <Field label={`${t('group-director-field')} *`} htmlFor="director-person" error={errors.fields.userId}>
          <PickerField
            id="director-person"
            value={personOf(view, userId)}
            invalid={Boolean(errors.fields.userId)}
            title={tPick('choose-person')}
            searchLabel={tPick('search-name')}
            placeholder={t('choose-person')}
            load={listLoader(view.people.map((p) => ({ id: p.id, label: p.displayName })))}
            onChange={(item) => setUserId(item?.id ?? '')}
          />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className={checkClass} checked={acting} onChange={(e) => setActing(e.target.checked)} />
          {tSystem('acting')}
        </label>
        <Field label={`${t('field-effective-from')} *`} htmlFor="director-from" error={errors.fields.effectiveFrom}>
          <DateField
            id="director-from"
            min={todayInBerlin()}
            value={effectiveFrom}
            invalid={Boolean(errors.fields.effectiveFrom)}
            onChange={(value) => setEffectiveFrom(value)}
          />
        </Field>
        <p className="text-xs text-fg-muted">{tSystem('the-hotel-director-gets-the')}</p>
      </Sheet>
      {stepUpDialog}
    </>
  );
}

/** The chosen person as the picker shows it: the id and the name from the page's list. */
function personOf(view: GroupStructure, userId: string): { id: string; label: string } | null {
  const person = view.people.find((p) => p.id === userId);
  return person ? { id: person.id, label: person.displayName } : null;
}
