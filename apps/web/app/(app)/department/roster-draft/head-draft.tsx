'use client';
// DH-02 (build step 5, part 3; R-17, TIME-04): the draft of a week for the departments the person heads, read only,
// and their comments for the roster admins. After the next publication a comment is no longer shown here (the
// admins keep it). A week without a draft says so.
import type { DraftComment, HolidayInCalendar, RosterWeekView } from '@elisapart/core';
import { CalendarDays, ChevronLeft, ChevronRight, MessageSquare } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent, type ReactNode } from 'react';
import { selectClass, textareaClass } from '@/components/admin/form';
import { ListEmpty } from '@/components/admin/list-empty';
import { PageHeader } from '@/components/admin/page-header';
import { Panel } from '@/components/admin/panel';
import { HOLIDAY_TINT, HolidayNote, HolidayTag, holidaysByDay, isStatutoryDay } from '@/components/roster/holidays';
import { SHIFT_COLOUR_HEX } from '@/components/roster/shift-colour';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { newId } from '@/lib/ids';

const DAY_MS = 86_400_000;
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

export function HeadDraft({
  view,
  comments,
  thisWeek,
  tabs,
  holidays = [],
}: {
  view: RosterWeekView | null;
  comments: DraftComment[];
  thisWeek: string;
  tabs: ReactNode;
  /** The hotel's holidays of the week (slice 4c-3, T-45). */
  holidays?: HolidayInCalendar[];
}) {
  const t = useTranslations('departmenthead');
  const holidayDays = holidaysByDay(holidays);
  const tNav = useTranslations('nav');
  const locale = useLocale();
  const router = useRouter();
  const [department, setDepartment] = useState(view?.departments[0]?.id ?? '');
  const [body, setBody] = useState('');
  const [requestId, setRequestId] = useState(() => newId());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const dayHead = new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  const asDate = (day: string) => new Date(`${day}T00:00:00Z`);
  if (!view)
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title={tNav('department')} />
        <Alert tone="info" title={t('no-department')} />
      </div>
    );

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!view || !body.trim() || !department) return;
    setBusy(true);
    setProblem(null);
    try {
      await api(`/department/roster-draft/comments/${requestId}`, {
        method: 'PUT',
        body: { unitId: view.unitId, weekStart: view.weekStart, unitDepartmentId: department, body: body.trim() },
      });
      setBody('');
      setRequestId(newId());
      router.refresh();
    } catch {
      setProblem(t('comment-failed'));
    } finally {
      setBusy(false);
    }
  }

  const href = (week: string) => `/department/roster-draft${week === addDays(thisWeek, 7) ? '' : `?week=${week}`}`;
  const hasDraft = view.shifts.length > 0;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={tNav('department')} subtitle={t('draft-subtitle', { week: view.isoWeek })} />
      {tabs}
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
      {!hasDraft ? <Alert tone="info" title={t('no-draft')} /> : null}
      {hasDraft ? (
        <Panel>
          <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
            <table className="w-full min-w-[48rem] border-collapse text-sm" data-head-draft>
              {/* U-3 exception: the week scrolls sideways on narrow screens, so its day headings cannot stick to the page. */}
              <thead>
                <tr>
                  <th scope="col" className="w-44 p-2 text-start font-medium">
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
              <tbody>
                {view.people.map((person) => (
                  <tr key={person.employeeId} className="border-t border-border align-top" data-head-person={person.name}>
                    <th scope="row" className="p-2 text-start font-normal">
                      <span className="block font-medium">{person.name}</span>
                      <span className="block text-xs text-fg-muted">{person.departmentName}</span>
                    </th>
                    {view.days.map((day) => (
                      <td key={day} className={`p-1 ${isStatutoryDay(holidayDays, day) ? HOLIDAY_TINT : ''}`}>
                        {view.shifts
                          .filter((shift) => shift.employeeId === person.employeeId && shift.shiftDate === day)
                          .map((shift) => (
                            <span
                              key={shift.id}
                              className="mb-1 flex flex-col rounded-sm border border-dashed border-border-control bg-muted px-2 py-1 text-xs"
                              style={{ borderInlineStart: `4px solid ${SHIFT_COLOUR_HEX[shift.colour]}` }}
                            >
                              <span className="font-medium tabular-nums">
                                {shift.startTime}–{shift.endTime}
                              </span>
                              {shift.shiftModelName ? <span className="text-fg-muted">{shift.shiftModelName}</span> : null}
                            </span>
                          ))}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : null}
      {hasDraft ? <HolidayNote list={holidays} /> : null}
      <section className="flex flex-col gap-3" aria-labelledby="draft-comments">
        <h2 id="draft-comments" className="text-base font-semibold">
          {t('comments')}
        </h2>
        {comments.length === 0 ? <ListEmpty icon={MessageSquare} title={t('no-comments')} /> : null}
        <ul className="flex flex-col gap-2" data-draft-comments>
          {comments.map((comment) => (
            <li key={comment.id} className="rounded-lg border border-border bg-surface px-4 py-3">
              <p className="text-xs text-fg-muted">
                {comment.authorName} · {comment.departmentName} · {formatDateTime(new Date(comment.createdAt))}
              </p>
              <p className="whitespace-pre-line text-sm">{comment.body}</p>
            </li>
          ))}
        </ul>
        {hasDraft && !view.past ? (
          <form onSubmit={submit} className="flex flex-col gap-2">
            {problem ? <Alert tone="danger" title={problem} /> : null}
            {view.departments.length > 1 ? (
              <select
                aria-label={t('department')}
                className={selectClass}
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
              >
                {view.departments.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            ) : null}
            <label htmlFor="draft-comment" className="text-sm font-medium">
              {t('your-comment')}
            </label>
            <textarea
              id="draft-comment"
              className={textareaClass}
              rows={3}
              maxLength={2000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
            <p className="text-xs text-fg-muted">{t('comment-hint')}</p>
            <div>
              <Button type="submit" disabled={busy || !body.trim()}>
                {t('send-comment')}
              </Button>
            </div>
          </form>
        ) : null}
      </section>
    </div>
  );
}
