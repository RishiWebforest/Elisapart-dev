'use client';
// "Read and understood" in the file viewer (COM-17; slice 2d, D-8, AK-1, AK-7): who may change the file
// asks people who may open it, with an optional deadline and note, and sees per person "open",
// "confirmed on …" or "after the deadline", and takes a request back. The person asked sees their own
// request with "Confirm" (the dialog COM-31).
import type { FileAcknowledgments } from '@elisapart/core';
import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { textareaClass } from '@/components/admin/form';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DateField, TimeField } from '@/components/ui/date-field';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/label';
import { PickerField, type PickItem } from '@/components/ui/picker';
import { api, ApiError } from '@/lib/api';
import { clockTimeExists, formatDateTime, fromFieldValue } from '@/lib/format';
import { ConfirmDialog } from './confirm-dialog';

export function FileAcknowledgmentsSection({ fileId, title, version }: { fileId: string; title: string; version: number }) {
  const t = useTranslations('acknowledge');
  const [data, setData] = useState<FileAcknowledgments | null>(null);
  const [tick, setTick] = useState(0);
  const [asking, setAsking] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api<FileAcknowledgments>(`/files/${fileId}/acknowledgments`).then(
      (answer) => {
        if (alive) setData(answer);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [fileId, tick]);
  const reload = () => setTick((value) => value + 1);
  if (!data || (!data.may.ask && data.asked.length === 0 && !data.mine)) return null;

  async function takeBack(id: string) {
    await api(`/acknowledgments/${id}/cancel`, { method: 'POST', body: {} }).catch(() => undefined);
    reload();
  }

  const stateText = (row: FileAcknowledgments['asked'][number]) =>
    row.state === 'ACKNOWLEDGED'
      ? t(row.late ? 'state-late' : 'state-confirmed', { date: formatDateTime(new Date(row.acknowledgedAt as string)) })
      : row.overdue
        ? t('state-overdue')
        : t('state-open');

  return (
    <section className="flex flex-col gap-2 rounded-md border border-border p-3" data-file-acknowledgments>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{t('section-title')}</h3>
        {data.summary.asked > 0 ? <span className="text-xs text-fg-muted">{t('summary', data.summary)}</span> : null}
      </div>
      {data.mine ? (
        <Alert tone="warning" title={t('mine-title')}>
          <p>{t('mine-text', { name: data.mine.askedBy })}</p>
          <Button size="small" className="mt-2" onClick={() => setConfirming(data.mine?.id ?? null)}>
            {t('confirm')}
          </Button>
        </Alert>
      ) : null}
      {data.may.ask ? (
        <ul className="flex flex-col gap-1 text-sm empty:hidden">
          {data.asked
            .filter((row) => row.version === version)
            .map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2" data-asked={row.state}>
                <span>
                  {row.person.name} · <span className="text-fg-muted">{stateText(row)}</span>
                </span>
                {row.state === 'PENDING' ? (
                  <button type="button" className="text-xs text-fg-muted hover:underline" onClick={() => void takeBack(row.id)}>
                    {t('take-back')}
                  </button>
                ) : null}
              </li>
            ))}
        </ul>
      ) : null}
      {data.may.ask ? (
        <Button size="small" variant="outline" className="w-fit" onClick={() => setAsking(true)}>
          {t('ask')}
        </Button>
      ) : null}
      {asking
        ? createPortal(
            <AskDialog
              fileId={fileId}
              title={title}
              version={version}
              onClose={() => setAsking(false)}
              onDone={() => {
                setAsking(false);
                reload();
              }}
            />,
            document.body,
          )
        : null}
      {confirming
        ? createPortal(<ConfirmDialog id={confirming} onClose={() => setConfirming(null)} onDone={reload} />, document.body)
        : null}
    </section>
  );
}

function AskDialog({
  fileId,
  title,
  version,
  onClose,
  onDone,
}: {
  fileId: string;
  title: string;
  version: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('acknowledge');
  const tCommon = useTranslations('common');
  const [people, setPeople] = useState<PickItem[]>([]);
  const [day, setDay] = useState('');
  const [time, setTime] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = async (q: string) => {
    const list = await api<Array<{ userId: string; name: string }>>(`/files/${fileId}/askable?q=${encodeURIComponent(q)}`);
    return {
      items: list.filter((p) => !people.some((c) => c.id === p.userId)).map((p) => ({ id: p.userId, label: p.name })),
      nextCursor: null,
    };
  };

  async function send() {
    if (people.length === 0) return setProblem(t('need-people'));
    if (day && !clockTimeExists(`${day}T${time || '23:59'}`)) return setProblem(tCommon('no-such-time'));
    setBusy(true);
    setProblem(null);
    try {
      const dueAt = day ? fromFieldValue(`${day}T${time || '23:59'}`).toISOString() : null;
      await api(`/files/${fileId}/acknowledgments`, {
        method: 'POST',
        body: { userIds: people.map((p) => p.id), dueAt, note: note.trim() || null },
      });
      onDone();
    } catch (error) {
      if (error instanceof ApiError && error.details[0]?.code === 'cannot_open')
        setProblem(
          t('cannot-open', {
            // F-38: the server hands back the ids; the names are the ones chosen here.
            names: (error.details[0]?.message ?? '')
              .split(',')
              .map((id) => people.find((p) => p.id === id)?.label)
              .filter(Boolean)
              .join(', '),
          }),
        );
      else if (error instanceof ApiError && error.details[0]?.code === 'past') setProblem(t('past'));
      else setProblem(t('failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('ask-title')}
      closeLabel={tCommon('close')}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {tCommon('cancel')}
          </Button>
          <Button disabled={busy} onClick={() => void send()}>
            {t('send')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-ask-dialog>
        <p className="text-sm text-fg-muted">{t('ask-subtitle', { title, version })}</p>
        <Field label={t('people')} htmlFor="ask-person">
          <PickerField
            id="ask-person"
            value={null}
            title={t('choose-person')}
            placeholder={t('add-person')}
            load={load}
            onChange={(item) => {
              if (item && !people.some((p) => p.id === item.id)) setPeople([...people, item]);
            }}
          />
        </Field>
        {people.length > 0 ? (
          <ul className="flex flex-wrap gap-2">
            {people.map((person) => (
              <li key={person.id} className="flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs">
                {person.label}
                <button
                  type="button"
                  aria-label={t('remove-person', { name: person.label })}
                  onClick={() => setPeople(people.filter((p) => p.id !== person.id))}
                >
                  <X aria-hidden className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('due-day')} htmlFor="ask-day">
            <DateField id="ask-day" value={day} onChange={setDay} />
          </Field>
          <Field label={t('due-time')} htmlFor="ask-time">
            <TimeField id="ask-time" value={time} onChange={setTime} disabled={!day} />
          </Field>
        </div>
        <p className="text-xs text-fg-muted">{t('due-hint')}</p>
        <Field label={t('note')} htmlFor="ask-note">
          <textarea
            id="ask-note"
            className={textareaClass}
            rows={2}
            maxLength={500}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </Field>
        {problem ? <Alert tone="danger" title={problem} /> : null}
      </div>
    </Dialog>
  );
}
