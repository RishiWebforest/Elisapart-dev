'use client';
// ADM-02 Roster editor and ADM-03 shift drawer (build step 5, part 1; R-2 to R-7, TIME-01, TIME-08, TIME-17).
// The week runs Monday to Sunday; each person of the hotel has a row under their department, each day a
// cell with the person's draft shifts. A day the person does not work in this hotel cannot take a shift
// (R-3). Several shifts a day and overlaps are allowed (TIME-08). A past week is read only (R-6).
// Part 2: "Publish" (ADM-04); a published shift is drawn solid, a new or changed one dashed, one the draft deleted
// struck through, and an open confirmation with a warning sign. The tools (copy, apply a model, undo) come with part 3.
import type {
  DraftComment,
  HolidayInCalendar,
  PublishedWeek,
  RosterPerson,
  RosterShift,
  RosterWeekView,
  ShiftModelOption,
} from '@elisapart/core';
import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Copy,
  CopyX,
  GitCompare,
  House,
  MapPin,
  MessageSquare,
  Plus,
  Printer,
  Send,
  Trash2,
  Undo2,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge } from '@/components/admin/badge';
import { checkClass, noErrors, selectClass, textareaClass } from '@/components/admin/form';
import { ListEmpty } from '@/components/admin/list-empty';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { Sheet } from '@/components/admin/sheet';
import { ComparisonDialog } from '@/components/roster/comparison-dialog';
import { CopyDialog } from '@/components/roster/copy-dialog';
import { HOLIDAY_TINT, HolidayNote, HolidayTag, holidaysByDay, isStatutoryDay } from '@/components/roster/holidays';
import { PublishDialog } from '@/components/roster/publish-dialog';
import { RosterTabs } from '@/components/roster/roster-tabs';
import { SHIFT_COLOUR_HEX } from '@/components/roster/shift-colour';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { TimeField } from '@/components/ui/date-field';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import type { FormErrors, Say } from '@/lib/admin-errors';
import { api, ApiError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { hrErrors } from '@/lib/hr-errors';
import { newId } from '@/lib/ids';

const OTHER = 'other';

interface Form {
  modelId: string;
  startTime: string;
  endTime: string;
  endsNextDay: boolean;
  unitDepartmentId: string;
  /** An area's id, '' for none, or OTHER for a place typed in. */
  location: string;
  locationText: string;
  isHomeOffice: boolean;
  internalNote: string;
}

type Drawer = { person: RosterPerson; day: string; shift: RosterShift | null };

const DAY_MS = 86_400_000;
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

export function RosterPage({
  hotel,
  thisWeek,
  today,
  departmentId,
  view,
  holidays = [],
}: {
  hotel: { id: string; shortName: string } | null;
  thisWeek: string;
  today: string;
  departmentId: string | null;
  view: RosterWeekView | null;
  /** The hotel's holidays of the week (slice 4c-3, T-45). */
  holidays?: HolidayInCalendar[];
}) {
  const t = useTranslations('roster');
  const holidayDays = holidaysByDay(holidays);
  const tModels = useTranslations('shiftmodels');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const tUsers = useTranslations('users');
  const tEmployees = useTranslations('employees');
  const locale = useLocale();
  const router = useRouter();
  const say: Say = (key, values) => tEmployees(key as never, values as never);
  const shared: Say = (key, values) => tUsers(key as never, values as never);
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [busy, setBusy] = useState(false);
  const [requestId, setRequestId] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishedNow, setPublishedNow] = useState<PublishedWeek[] | null>(null);
  const [copying, setCopying] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pick, setPick] = useState({ employeeId: '', day: 0 });
  const [phoneDay, setPhoneDay] = useState(() => Math.max(0, view?.days.indexOf(today) ?? 0));
  const [comments, setComments] = useState<DraftComment[] | null>(null);
  const [toolProblem, setToolProblem] = useState<string | null>(null);
  const [undone, setUndone] = useState(false);

  async function undo() {
    if (!view?.undo) return;
    setBusy(true);
    setToolProblem(null);
    try {
      await api(`/admin/roster/mass-updates/${view.undo.id}/undo`, { body: {} });
      setUndone(true);
      router.refresh();
    } catch (error) {
      setToolProblem(error instanceof ApiError && error.code === 'UNDO_NOT_AVAILABLE' ? t('undo-no-longer-available') : tUsers('error'));
    } finally {
      setBusy(false);
    }
  }

  async function toggleComments() {
    if (comments) return setComments(null);
    if (!view) return;
    try {
      setComments(await api<DraftComment[]>(`/roster/comments?unitId=${view.unitId}&weekStart=${view.weekStart}`));
    } catch {
      setToolProblem(tUsers('error'));
    }
  }

  const dayHead = new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  const dayLong = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const short = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
  const asDate = (day: string) => new Date(`${day}T00:00:00Z`);
  const modelName = (model: ShiftModelOption) => (locale === 'en' && model.labelEn) || model.label;

  const href = (week: string, department: string | null = departmentId) => {
    const params = new URLSearchParams();
    if (week !== thisWeek) params.set('week', week);
    if (department) params.set('department', department);
    const query = params.toString();
    return `/admin/roster${query ? `?${query}` : ''}`;
  };

  const editable = Boolean(view?.may.edit);

  function open(person: RosterPerson, day: string, shift: RosterShift | null) {
    setErrors(noErrors);
    setBusy(false);
    setRequestId(newId());
    setForm(
      shift
        ? {
            modelId: shift.shiftModelValueId ?? '',
            startTime: shift.startTime,
            endTime: shift.endTime,
            endsNextDay: shift.endsNextDay,
            unitDepartmentId: shift.unitDepartmentId,
            location: shift.locationId ?? (shift.locationText ? OTHER : ''),
            locationText: shift.locationText ?? '',
            isHomeOffice: shift.isHomeOffice,
            internalNote: shift.internalNote ?? '',
          }
        : {
            modelId: '',
            startTime: '',
            endTime: '',
            endsNextDay: false,
            unitDepartmentId: person.unitDepartmentId,
            location: '',
            locationText: '',
            isHomeOffice: false,
            internalNote: '',
          },
    );
    setConfirmDelete(false);
    setDrawer({ person, day, shift });
  }

  function chooseModel(id: string) {
    if (!form) return;
    const model = view?.models.find((row) => row.id === id);
    if (!model) return setForm({ ...form, modelId: '' });
    setForm({
      ...form,
      modelId: id,
      startTime: model.startTime,
      endTime: model.endTime,
      endsNextDay: model.endsNextDay,
      unitDepartmentId: model.defaultUnitDepartmentId ?? form.unitDepartmentId,
    });
  }

  const explain = (error: unknown): FormErrors => {
    if (error instanceof ApiError && error.code === 'VALIDATION_ERROR') {
      const fields: Record<string, string> = {};
      let form: string | undefined;
      for (const detail of error.details) {
        const field = (detail.field ?? '').replace(/^body\./, '').split('.')[0] ?? '';
        if (field === 'employeeId' && detail.code === 'not_in_hotel') form = t('error-not-in-hotel');
        else if (field === 'isHomeOffice' && detail.code === 'not_authorised') fields.isHomeOffice = t('error-home-office');
        else if (field === 'shiftModelValueId' && detail.code === 'no_values') fields.modelId = t('error-no-times');
        else if (field === 'endTime' && detail.code === 'before_start') fields.endTime = t('end-must-be-after-start');
        else if (field === 'endTime' && detail.code === 'too_long') fields.endTime = t('error-too-long');
        // Review 08, F-14: a time the clocks jump over on that day.
        else if (detail.code === 'not_on_day' && (field === 'startTime' || field === 'endTime')) fields[field] = t('error-not-on-day');
      }
      if (form || Object.keys(fields).length > 0) return { form, fields };
    }
    // Review 09, F-02: the screens always make a new id, so this reads only for a request from elsewhere.
    if (error instanceof ApiError && error.code === 'INVALID_STATE' && error.details.some((d) => d.code === 'removed'))
      return { form: t('error-removed'), fields: {} };
    if (error instanceof ApiError && error.code === 'INVALID_STATE') return { form: t('past-week-read-only'), fields: {} };
    return hrErrors(error, say, shared);
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!view || !drawer || !form) return;
    const fields: Record<string, string> = {};
    if (!form.startTime) fields.startTime = tUsers('required');
    if (!form.endTime) fields.endTime = tUsers('required');
    if (form.startTime && form.endTime && !form.endsNextDay && form.endTime <= form.startTime) {
      fields.endTime = t('end-must-be-after-start');
    }
    if (form.location === OTHER && !form.locationText.trim()) fields.locationText = tUsers('required');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    setBusy(true);
    setErrors(noErrors);
    try {
      const id = drawer.shift?.id ?? requestId;
      await api(`/admin/roster/shifts/${id}`, {
        method: 'PUT',
        body: {
          unitId: view.unitId,
          employeeId: drawer.person.employeeId,
          shiftDate: drawer.day,
          startTime: form.startTime,
          endTime: form.endTime,
          endsNextDay: form.endsNextDay,
          shiftModelValueId: form.modelId || null,
          unitDepartmentId: form.unitDepartmentId || null,
          locationId: form.location && form.location !== OTHER ? form.location : null,
          locationText: form.location === OTHER ? form.locationText.trim() : null,
          isHomeOffice: form.isHomeOffice,
          internalNote: form.internalNote.trim() || null,
          ...(drawer.shift ? { version: drawer.shift.version } : {}),
        },
      });
      setDrawer(null);
      router.refresh();
    } catch (error) {
      setErrors(explain(error));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!drawer?.shift) return;
    // A published shift: the first press asks, the second deletes (ADM-03 "delete published").
    if (drawer.shift.state !== 'NEW' && view?.published && !confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    setErrors(noErrors);
    try {
      await api(`/admin/roster/shifts/${drawer.shift.id}/remove`, { body: { version: drawer.shift.version } });
      setDrawer(null);
      router.refresh();
    } catch (error) {
      setErrors(explain(error));
    } finally {
      setBusy(false);
    }
  }

  const header = (
    <PageHeader
      title={tNav('roster-admin')}
      subtitle={view && hotel ? t('subtitle', { week: view.isoWeek, year: view.isoYear, hotel: hotel.shortName }) : t('choose-hotel')}
      actions={
        view && !view.past && (view.may.publish || view.may.edit) ? (
          <div className="flex flex-wrap gap-2">
            {view.may.edit ? (
              <Button variant="outline" onClick={() => setPicking(true)} data-pick-shift>
                <Plus aria-hidden />
                {t('add-shift')}
              </Button>
            ) : null}
            {view.may.publish ? (
              <Button onClick={() => setPublishing(true)} data-open-publish>
                <Send aria-hidden />
                {view.published ? t('publish-changes') : t('publish')}
              </Button>
            ) : null}
          </div>
        ) : null
      }
    />
  );
  if (!hotel || !view) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <RosterTabs current="/admin/roster" />
        <Alert tone="info" title={t('choose-hotel')} />
      </div>
    );
  }

  const byPerson = new Map<string, RosterShift[]>();
  for (const shift of view.shifts) byPerson.set(shift.employeeId, [...(byPerson.get(shift.employeeId) ?? []), shift]);
  const groups = view.departments
    .map((department) => ({ department, people: view.people.filter((person) => person.unitDepartmentId === department.id) }))
    .filter((group) => group.people.length > 0);
  const from = short.format(asDate(view.days[0] ?? view.weekStart));
  const to = short.format(asDate(view.days[6] ?? view.weekStart));
  const drawerTitle = drawer?.shift ? t('change-shift') : t('add-shift');

  return (
    <div className="flex flex-col gap-6">
      {header}
      <RosterTabs current="/admin/roster" />
      <div className="flex flex-wrap items-center gap-3">
        <nav aria-label={t('week-navigation')} className="flex items-center gap-1">
          <Link
            href={href(addDays(view.weekStart, -7))}
            aria-label={t('previous-week')}
            className="inline-flex size-11 items-center justify-center rounded-sm border border-border hover:bg-muted md:size-9"
          >
            <ChevronLeft className="size-5" aria-hidden />
          </Link>
          <Link
            href={href(thisWeek)}
            aria-current={view.weekStart === thisWeek ? 'date' : undefined}
            className="inline-flex h-11 items-center gap-2 rounded-sm border border-border px-3 text-sm hover:bg-muted md:h-9"
          >
            <CalendarDays className="size-4" aria-hidden />
            {t('this-week')}
          </Link>
          <Link
            href={href(addDays(view.weekStart, 7))}
            aria-label={t('next-week')}
            className="inline-flex size-11 items-center justify-center rounded-sm border border-border hover:bg-muted md:size-9"
          >
            <ChevronRight className="size-5" aria-hidden />
          </Link>
        </nav>
        <p className="text-sm font-medium" data-roster-week={view.weekStart}>
          {t('week-label', { week: view.isoWeek, from, to })}
        </p>
        {view.past ? (
          <Badge tone="neutral">{t('past-week-read-only')}</Badge>
        ) : view.shifts.length === 0 && !view.published ? (
          <Badge tone="neutral">{t('no-shifts-yet')}</Badge>
        ) : !view.published ? (
          <Badge tone="warning">{t('draft')}</Badge>
        ) : view.week?.hasUnpublishedChanges ? (
          <Badge tone="warning">{t('published-changes-open', { version: view.published.versionNo })}</Badge>
        ) : (
          <Badge tone="success">{t('published-version', { version: view.published.versionNo })}</Badge>
        )}
        {view.openConfirmations > 0 ? (
          <Link href={`/admin/roster/acknowledgments?week=${view.weekStart}`} className="text-sm text-fg-brand underline">
            {t('open-confirmations', { count: view.openConfirmations })}
          </Link>
        ) : null}
        <div className="ms-auto w-full sm:w-56">
          <label htmlFor="roster-department" className="sr-only">
            {t('department')}
          </label>
          <select
            id="roster-department"
            className={selectClass}
            value={departmentId ?? ''}
            onChange={(e) => router.push(href(view.weekStart, e.target.value || null))}
          >
            <option value="">{t('all-departments')}</option>
            {view.departments.map((department) => (
              <option key={department.id} value={department.id}>
                {department.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {/* Part 3: the tools (copy, draft against published, undo, print) and the department heads' comments. */}
      <div className="flex flex-wrap items-center gap-2" data-roster-tools>
        {editable ? (
          <Button size="small" variant="outline" onClick={() => setCopying(true)} data-open-copy>
            <Copy aria-hidden />
            {t('copy')}
          </Button>
        ) : null}
        {view.published ? (
          <Button size="small" variant="outline" onClick={() => setComparing(true)} data-open-compare>
            <GitCompare aria-hidden />
            {t('draft-vs-published')}
          </Button>
        ) : null}
        {view.undo && editable ? (
          view.undo.available ? (
            <Button size="small" variant="outline" disabled={busy} onClick={() => void undo()} data-undo>
              <Undo2 aria-hidden />
              {t('undo-last-mass-change')}
            </Button>
          ) : (
            <span className="text-xs text-fg-muted" title={t('a-shift-was-edited-after')}>
              {t('undo-no-longer-available')}
            </span>
          )
        ) : null}
        {view.published && view.may.print ? (
          <Link
            href={`/admin/roster/print?week=${view.weekStart}${departmentId ? `&department=${departmentId}` : ''}`}
            target="_blank"
            className="inline-flex h-9 items-center gap-2 rounded-sm border border-border-control px-3 text-sm hover:bg-muted"
          >
            <Printer className="size-4" aria-hidden />
            {t('print')}
          </Link>
        ) : null}
        {view.comments > 0 ? (
          <Button size="small" variant="ghost" onClick={() => void toggleComments()} data-open-comments>
            <MessageSquare aria-hidden />
            {t('comments', { count: view.comments })}
          </Button>
        ) : null}
      </div>
      {toolProblem ? <Alert tone="danger" title={toolProblem} /> : null}
      {undone ? <Alert tone="success" title={t('undone')} /> : null}
      {comments ? (
        <ul className="flex flex-col gap-2" data-admin-comments>
          {comments.map((comment) => (
            <li key={comment.id} className="rounded-lg border border-border bg-surface px-4 py-3">
              <p className="text-xs text-fg-muted">
                {comment.authorName} · {comment.departmentName} · {formatDateTime(new Date(comment.createdAt))}
                {comment.overtaken ? ` · ${t('comment-before-version', { version: comment.draftForVersionNo })}` : ''}
              </p>
              <p className="whitespace-pre-line text-sm">{comment.body}</p>
            </li>
          ))}
        </ul>
      ) : null}
      {publishedNow ? (
        <Alert
          tone="success"
          title={t('published-now', { count: publishedNow.length, versions: publishedNow.map((w) => w.versionNo).join(', ') })}
        />
      ) : null}
      {view.models.length === 0 && editable ? (
        <Alert tone="info" title={t('no-models')}>
          <Link href="/admin/roster/shift-models" className="text-fg-brand underline">
            {tModels('shift-models')}
          </Link>
        </Alert>
      ) : null}

      <Panel>
        {groups.length === 0 ? (
          <ListEmpty icon={Users} title={t('no-people')} />
        ) : (
          <>
            {/* Part 3: on a phone, one day at a time; from tablet width, the week. */}
            <div className="flex flex-col gap-3 md:hidden" data-roster-phone>
              <div className="-mx-4 flex gap-1 overflow-x-auto px-4" role="tablist" aria-label={t('days')}>
                {view.days.map((day, index) => (
                  <button
                    key={day}
                    type="button"
                    role="tab"
                    aria-selected={phoneDay === index}
                    onClick={() => setPhoneDay(index)}
                    className={`shrink-0 rounded-sm border px-3 py-2 text-sm ${phoneDay === index ? 'border-secondary bg-muted font-medium' : 'border-border'}`}
                  >
                    {dayHead.format(asDate(day))}
                    <HolidayTag days={holidayDays} day={day} />
                  </button>
                ))}
              </div>
              <ul className="flex flex-col gap-2">
                {view.people.map((person) => {
                  const day = view.days[phoneDay] ?? view.weekStart;
                  const shifts = (byPerson.get(person.employeeId) ?? []).filter((shift) => shift.shiftDate === day);
                  const here = person.inHotel[phoneDay] ?? false;
                  return (
                    <li key={person.employeeId} className="flex items-start gap-3 border-t border-border pt-2">
                      <div className="w-32 shrink-0">
                        <p className="text-sm font-medium">{person.name}</p>
                        <p className="text-xs text-fg-muted">{person.departmentName}</p>
                      </div>
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        {shifts.map((shift) => (
                          <button
                            key={shift.id}
                            type="button"
                            onClick={() => open(person, day, shift)}
                            className={`rounded-sm border px-2 py-1 text-start text-sm ${shift.state === 'PUBLISHED' ? 'border-border' : 'border-dashed border-border-control bg-muted'}`}
                            style={{ borderInlineStart: `4px solid ${SHIFT_COLOUR_HEX[shift.colour]}` }}
                          >
                            <span className="tabular-nums">
                              {shift.startTime}–{shift.endTime}
                            </span>
                            {shift.shiftModelName ? <span className="text-fg-muted"> · {shift.shiftModelName}</span> : null}
                          </button>
                        ))}
                        {editable && here ? (
                          <button
                            type="button"
                            onClick={() => open(person, day, null)}
                            className="flex h-9 items-center justify-center rounded-sm text-fg-subtle hover:bg-muted"
                            aria-label={t('add-shift-for', { name: person.name, day: dayLong.format(asDate(day)) })}
                          >
                            <Plus className="size-4" aria-hidden />
                          </button>
                        ) : null}
                        {!here ? <span className="text-xs text-fg-muted">{t('not-in-hotel')}</span> : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
            <div className="-mx-4 hidden overflow-x-auto px-4 sm:mx-0 sm:px-0 md:block">
              <table className="w-full min-w-[56rem] border-collapse text-sm" data-roster-grid>
                {/* U-3 exception: the week scrolls sideways on narrow screens, so its day headings cannot stick to the page. */}
                <caption className="sr-only">{t('week-label', { week: view.isoWeek, from, to })}</caption>
                <thead>
                  <tr>
                    <th scope="col" className="sticky start-0 z-10 w-48 bg-surface p-2 text-start font-medium">
                      {t('person')}
                    </th>
                    {view.days.map((day) => (
                      <th
                        key={day}
                        scope="col"
                        className={`p-2 text-start font-medium ${isStatutoryDay(holidayDays, day) ? HOLIDAY_TINT : ''}`}
                      >
                        {dayHead.format(asDate(day))}
                        <HolidayTag days={holidayDays} day={day} />
                      </th>
                    ))}
                  </tr>
                </thead>
                {groups.map((group) => (
                  <tbody key={group.department.id}>
                    <tr>
                      <th
                        colSpan={8}
                        scope="colgroup"
                        className="bg-muted px-2 py-1.5 text-start text-xs font-semibold uppercase tracking-wide"
                      >
                        {group.department.name}
                      </th>
                    </tr>
                    {group.people.map((person) => (
                      <tr key={person.employeeId} className="border-t border-border align-top" data-roster-person={person.name}>
                        <th scope="row" className="sticky start-0 z-10 bg-surface p-2 text-start font-normal">
                          <span className="block font-medium">{person.name}</span>
                          {person.functionTitle ? <span className="block text-xs text-fg-muted">{person.functionTitle}</span> : null}
                        </th>
                        {view.days.map((day, index) => {
                          const shifts = (byPerson.get(person.employeeId) ?? []).filter((shift) => shift.shiftDate === day);
                          const gone = view.removed.filter((shift) => shift.employeeId === person.employeeId && shift.shiftDate === day);
                          const here = person.inHotel[index] ?? false;
                          return (
                            <td
                              key={day}
                              className={`min-w-28 p-1 ${here ? (isStatutoryDay(holidayDays, day) ? HOLIDAY_TINT : '') : 'bg-[repeating-linear-gradient(135deg,var(--bg-muted)_0_6px,transparent_6px_12px)]'}`}
                              data-roster-day={day}
                              title={here ? undefined : t('not-in-hotel')}
                            >
                              <div className="flex flex-col gap-1">
                                {shifts.map((shift) => (
                                  <button
                                    key={shift.id}
                                    type="button"
                                    onClick={() => open(person, day, shift)}
                                    className={`flex w-full flex-col rounded-sm border px-2 py-1 text-start hover:bg-surface focus-visible:outline-2 focus-visible:outline-secondary ${shift.state === 'PUBLISHED' ? 'border-border bg-surface' : 'border-dashed border-border-control bg-muted'}`}
                                    style={{ borderInlineStart: `4px solid ${SHIFT_COLOUR_HEX[shift.colour]}` }}
                                    data-shift={`${shift.startTime}-${shift.endTime}`}
                                    data-state={shift.state}
                                    aria-label={t('shift-label', {
                                      name: person.name,
                                      day: dayLong.format(asDate(day)),
                                      from: shift.startTime,
                                      to: shift.endTime,
                                    })}
                                  >
                                    <span className="flex items-center justify-between gap-1 font-medium tabular-nums">
                                      <span>
                                        {shift.startTime}–{shift.endTime}
                                        {shift.endsNextDay ? <sup className="ms-0.5">+1</sup> : null}
                                      </span>
                                      {shift.copyConflict ? (
                                        <CopyX className="size-3.5 shrink-0 text-status-warning-fg" aria-label={t('copy-conflict')} />
                                      ) : null}
                                      {shift.openConfirmation ? (
                                        <AlertTriangle
                                          className="size-3.5 shrink-0 text-status-warning-fg"
                                          aria-label={t('confirmation-open')}
                                        />
                                      ) : null}
                                    </span>
                                    {shift.shiftModelName ? (
                                      <span className="truncate text-xs text-fg-muted">{shift.shiftModelName}</span>
                                    ) : null}
                                    {shift.isHomeOffice || shift.locationName || shift.locationText ? (
                                      <span className="flex items-center gap-1 truncate text-xs text-fg-muted">
                                        {shift.isHomeOffice ? <House className="size-3.5 shrink-0" aria-label={t('home-office')} /> : null}
                                        {shift.locationName || shift.locationText ? (
                                          <MapPin className="size-3.5 shrink-0" aria-hidden />
                                        ) : null}
                                        <span className="truncate">{shift.locationName ?? shift.locationText}</span>
                                      </span>
                                    ) : null}
                                  </button>
                                ))}
                                {gone.map((shift) => (
                                  <span
                                    key={shift.key}
                                    className="flex flex-col rounded-sm border border-dashed border-border px-2 py-1 text-xs text-fg-muted"
                                    data-removed-shift={`${shift.startTime}-${shift.endTime}`}
                                  >
                                    <span className="tabular-nums line-through">
                                      {shift.startTime}–{shift.endTime}
                                    </span>
                                    <span>{t('removed-until-published')}</span>
                                  </span>
                                ))}
                                {editable && here ? (
                                  <button
                                    type="button"
                                    onClick={() => open(person, day, null)}
                                    className="flex h-9 w-full items-center justify-center rounded-sm text-fg-subtle hover:bg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-secondary"
                                    aria-label={t('add-shift-for', { name: person.name, day: dayLong.format(asDate(day)) })}
                                    data-add-shift
                                  >
                                    <Plus className="size-4" aria-hidden />
                                  </button>
                                ) : null}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                ))}
              </table>
            </div>
          </>
        )}
      </Panel>
      <p className="text-xs text-fg-muted">{t('draft-legend')}</p>
      <HolidayNote list={holidays} />
      {copying ? (
        <CopyDialog
          view={view}
          onClose={() => setCopying(false)}
          onDone={() => {
            setCopying(false);
            router.refresh();
          }}
        />
      ) : null}
      {comparing ? <ComparisonDialog unitId={view.unitId} weekStart={view.weekStart} onClose={() => setComparing(false)} /> : null}
      {picking ? (
        <Dialog
          open
          onClose={() => setPicking(false)}
          title={t('add-shift')}
          closeLabel={tUsers('close')}
          footer={
            <>
              <Button variant="outline" onClick={() => setPicking(false)}>
                {tCommon('cancel')}
              </Button>
              <Button
                disabled={!pick.employeeId}
                onClick={() => {
                  const person = view.people.find((row) => row.employeeId === pick.employeeId);
                  if (!person) return;
                  setPicking(false);
                  open(person, view.days[pick.day] ?? view.weekStart, null);
                }}
                data-pick-next
              >
                {t('next')}
              </Button>
            </>
          }
        >
          <Field label={t('person')} htmlFor="pick-person">
            <select
              id="pick-person"
              className={selectClass}
              value={pick.employeeId}
              onChange={(e) => setPick({ ...pick, employeeId: e.target.value })}
            >
              <option value="">{t('choose-person')}</option>
              {view.people
                .filter((person) => person.inHotel[pick.day])
                .map((person) => (
                  <option key={person.employeeId} value={person.employeeId}>
                    {person.name} · {person.departmentName}
                  </option>
                ))}
            </select>
          </Field>
          <Field label={t('day')} htmlFor="pick-day">
            <select
              id="pick-day"
              className={selectClass}
              value={pick.day}
              onChange={(e) => setPick({ employeeId: '', day: Number(e.target.value) })}
            >
              {view.days.map((day, index) => (
                <option key={day} value={index}>
                  {dayLong.format(asDate(day))}
                </option>
              ))}
            </select>
          </Field>
          <p className="text-xs text-fg-muted">{t('only-employees-assigned-to-this')}</p>
        </Dialog>
      ) : null}
      {publishing ? (
        <PublishDialog
          unitId={view.unitId}
          weekStart={view.weekStart}
          onClose={() => setPublishing(false)}
          onDone={(result) => {
            setPublishing(false);
            setPublishedNow(result);
            router.refresh();
          }}
        />
      ) : null}

      {drawer && form ? (
        <Sheet
          open
          onClose={() => setDrawer(null)}
          title={editable ? drawerTitle : t('shift')}
          subtitle={`${drawer.person.name} · ${dayLong.format(asDate(drawer.day))}`}
          closeLabel={tUsers('close')}
          onSubmit={submit}
          footer={
            editable ? (
              <>
                {drawer.shift ? (
                  <Button variant="ghost" className="sm:me-auto" disabled={busy} onClick={() => void remove()} data-delete-shift>
                    <Trash2 aria-hidden />
                    {confirmDelete ? t('delete-now') : t('delete-shift')}
                  </Button>
                ) : null}
                <Button variant="outline" onClick={() => setDrawer(null)}>
                  {tCommon('cancel')}
                </Button>
                <Button type="submit" disabled={busy}>
                  {tCommon('save')}
                </Button>
              </>
            ) : null
          }
        >
          {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
          {confirmDelete ? (
            <Alert tone="warning" title={t('delete-published-shift')}>
              {t('the-deletion-takes-effect-with')}
            </Alert>
          ) : drawer.shift && drawer.shift.state !== 'NEW' && view.published ? (
            <Alert tone="info" title={t('published-shift')}>
              {t('published-shift-hint')}
            </Alert>
          ) : null}
          <fieldset disabled={!editable} className="flex flex-col gap-4">
            <Field label={tModels('model')} htmlFor="shift-model" error={errors.fields.modelId}>
              <select
                id="shift-model"
                className={selectClass}
                value={form.modelId}
                onChange={(e) => chooseModel(e.target.value)}
                aria-invalid={Boolean(errors.fields.modelId) || undefined}
              >
                <option value="">{t('no-model')}</option>
                {view.models.map((model) => (
                  <option key={model.id} value={model.id}>
                    {modelName(model)} ({model.startTime}–{model.endTime})
                  </option>
                ))}
                {form.modelId && !view.models.some((model) => model.id === form.modelId) && drawer.shift?.shiftModelName ? (
                  <option value={form.modelId}>{drawer.shift.shiftModelName}</option>
                ) : null}
              </select>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={`${t('start')} *`} htmlFor="shift-start" error={errors.fields.startTime}>
                <TimeField
                  id="shift-start"
                  value={form.startTime}
                  disabled={!editable}
                  invalid={Boolean(errors.fields.startTime)}
                  onChange={(value) => setForm({ ...form, startTime: value })}
                />
              </Field>
              <Field label={`${t('end')} *`} htmlFor="shift-end" error={errors.fields.endTime}>
                <TimeField
                  id="shift-end"
                  value={form.endTime}
                  disabled={!editable}
                  invalid={Boolean(errors.fields.endTime)}
                  onChange={(value) => setForm({ ...form, endTime: value })}
                />
              </Field>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className={checkClass}
                checked={form.endsNextDay}
                onChange={(e) => setForm({ ...form, endsNextDay: e.target.checked })}
              />
              {tModels('ends-next-day')}
            </label>
            <Field label={t('department')} htmlFor="shift-department" error={errors.fields.unitDepartmentId}>
              <select
                id="shift-department"
                className={selectClass}
                value={form.unitDepartmentId}
                onChange={(e) => setForm({ ...form, unitDepartmentId: e.target.value })}
              >
                {view.departments.map((department) => (
                  <option key={department.id} value={department.id}>
                    {department.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('location')} htmlFor="shift-location" error={errors.fields.locationId}>
              <select
                id="shift-location"
                className={selectClass}
                value={form.location}
                onChange={(e) => setForm({ ...form, location: e.target.value })}
              >
                <option value="">{t('no-location')}</option>
                {view.locations.map((location) => (
                  <option key={location.id} value={location.id}>
                    {location.name}
                  </option>
                ))}
                <option value={OTHER}>{t('other-location')}</option>
              </select>
            </Field>
            {form.location === OTHER ? (
              <Field label={`${t('location-text')} *`} htmlFor="shift-location-text" error={errors.fields.locationText}>
                <Input
                  id="shift-location-text"
                  value={form.locationText}
                  maxLength={80}
                  invalid={Boolean(errors.fields.locationText)}
                  onChange={(e) => setForm({ ...form, locationText: e.target.value })}
                />
              </Field>
            ) : null}
            <div className="flex flex-col gap-1">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className={checkClass}
                  checked={form.isHomeOffice}
                  onChange={(e) => setForm({ ...form, isHomeOffice: e.target.checked })}
                />
                {t('home-office')}
              </label>
              {errors.fields.isHomeOffice ? <p className="text-sm text-status-danger-fg">{errors.fields.isHomeOffice}</p> : null}
            </div>
            <Field label={t('internal-note')} htmlFor="shift-note" hint={t('internal-note-hint')} error={errors.fields.internalNote}>
              <textarea
                id="shift-note"
                className={textareaClass}
                rows={3}
                maxLength={500}
                value={form.internalNote}
                onChange={(e) => setForm({ ...form, internalNote: e.target.value })}
              />
            </Field>
          </fieldset>
        </Sheet>
      ) : null}
    </div>
  );
}
