'use client';
// COM-15 Comments panel (frames 109:14870 desktop, 109:15451 phone, edit window expired 109:15740,
// withdrawn 109:16038, mention suggestions 109:16603). A drawer on desktop, full screen on the phone,
// opened by "Comments (n)" in a record's header. The internal layer only (decision D-2: the external tab
// comes with the records an office can see). Newest first; the composer is pinned at the bottom: text
// with @ mentions, a category, up to five attachments. Own comments are edited for the window of the
// setting, then corrected by a new one; the author, or who manages the record with a reason, withdraws.
import type { CommentCategory, CommentsPage, CommentView, Mentionable, RecordFiles } from '@elisapart/core';
import { MessageSquare, Paperclip, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { selectClass, textareaClass } from '@/components/admin/form';
import { More, useMore } from '@/components/admin/more';
import { Sheet } from '@/components/admin/sheet';
import { FilesBlock } from '@/components/files/files-block';
import { initials } from '@/components/history/entry-text';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/label';
import { api, apiPage, ApiError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { newId } from '@/lib/ids';
import { announce, sendContent, sha256Hex } from '@/lib/upload';

const CATEGORIES: CommentCategory[] = ['QUESTION', 'NOTE', 'DECISION'];
const MAX_FILES = 5;

type Loaded = Omit<CommentsPage, 'nextCursor'> & { nextCursor: string | null; tick: number };

export function CommentsButton({
  type,
  id,
  record,
  count,
  startOpen = false,
}: {
  type: string;
  id: string;
  /** The record's name, for the subtitle. */
  record: string;
  count: number;
  startOpen?: boolean;
}) {
  const t = useTranslations('comments');
  const [open, setOpen] = useState(startOpen);
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <MessageSquare aria-hidden />
        {t('open-button', { count })}
      </Button>
      {open ? createPortal(<CommentsPanel type={type} id={id} record={record} onClose={() => setOpen(false)} />, document.body) : null}
    </>
  );
}

export function CommentsPanel({ type, id, record, onClose }: { type: string; id: string; record: string; onClose: () => void }) {
  const t = useTranslations('comments');
  const tCommon = useTranslations('common');
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [withdrawing, setWithdrawing] = useState<CommentView | null>(null);
  const [correcting, setCorrecting] = useState<CommentView | null>(null);
  const composer = useComposer(type, id, loaded?.limits.maxLength ?? 2000);

  useEffect(() => {
    let alive = true;
    apiPage<CommentsPage>(`/records/${type}/${id}/comments`).then(
      (page) => {
        if (alive) setLoaded({ ...page.data, nextCursor: page.meta.nextCursor ?? null, tick });
      },
      () => {
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [type, id, tick]);

  const { rows, more } = useMore(loaded?.comments ?? [], loaded?.nextCursor ?? null, async (cursor) => {
    const page = await apiPage<CommentsPage>(`/records/${type}/${id}/comments?cursor=${encodeURIComponent(cursor)}`);
    return { data: page.data.comments, meta: page.meta };
  });
  const reload = () => setTick((value) => value + 1);

  async function send() {
    setProblem(null);
    const sent = await composer.send(correcting?.id ?? null);
    if (sent.ok) {
      setCorrecting(null);
      reload();
    }
    if (sent.problem) setProblem(sent.problem);
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={t('title')}
      subtitle={loaded ? t('subtitle', { record, count: loaded.total }) : record}
      closeLabel={tCommon('close')}
      onSubmit={() => void send()}
      footer={
        loaded?.may.write ? (
          <div className="flex w-full flex-col gap-2" data-comment-composer>
            {correcting ? (
              <div className="flex items-center justify-between gap-2 rounded-sm bg-status-info-bg px-3 py-2 text-sm text-status-info-fg">
                <span>{t('correcting', { date: formatDateTime(new Date(correcting.at)) })}</span>
                <button type="button" aria-label={t('cancel')} onClick={() => setCorrecting(null)}>
                  <X aria-hidden className="size-4" />
                </button>
              </div>
            ) : null}
            {problem ? <Alert tone="danger" title={problem} /> : null}
            {composer.editor()}
          </div>
        ) : (
          <Button variant="outline" onClick={onClose}>
            {tCommon('close')}
          </Button>
        )
      }
    >
      {failed ? <Alert tone="danger" title={t('load-failed')} /> : null}
      {!loaded && !failed ? <p className="text-sm text-fg-muted">{tCommon('please-wait')}</p> : null}
      {loaded && rows.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-md border border-border p-6 text-center">
          <MessageSquare aria-hidden className="size-6 text-fg-muted" />
          <p className="font-medium">{t('empty')}</p>
          <p className="text-sm text-fg-muted">{t('empty-text')}</p>
        </div>
      ) : null}
      <ol className="flex flex-col gap-3" aria-label={t('title')}>
        {rows.map((comment) => (
          <CommentCard
            key={`${comment.id}:${comment.version}`}
            comment={comment}
            windowMinutes={loaded?.limits.editWindowMinutes ?? 15}
            maxLength={loaded?.limits.maxLength ?? 2000}
            onChanged={reload}
            onWithdraw={() => setWithdrawing(comment)}
            onCorrect={() => setCorrecting(comment)}
          />
        ))}
      </ol>
      <More more={more} />
      {withdrawing ? <WithdrawDialog comment={withdrawing} onClose={() => setWithdrawing(null)} onDone={reload} /> : null}
    </Sheet>
  );
}

function useRoleName() {
  const t = useTranslations('comments');
  return (role: string) => {
    const key = `role-${role.toLowerCase().replace(/_/g, '-')}`;
    return t.has(key as never) ? t(key as never) : role;
  };
}

function CommentCard({
  comment,
  windowMinutes,
  maxLength,
  onChanged,
  onWithdraw,
  onCorrect,
}: {
  comment: CommentView;
  windowMinutes: number;
  maxLength: number;
  onChanged: () => void;
  onWithdraw: () => void;
  onCorrect: () => void;
}) {
  const t = useTranslations('comments');
  const roleName = useRoleName();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(comment.body ?? '');
  const [category, setCategory] = useState<CommentCategory | ''>(comment.category ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [files, setFiles] = useState<RecordFiles | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!comment.editableUntil) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [comment.editableUntil]);
  const minutesLeft = comment.editableUntil ? Math.ceil((Date.parse(comment.editableUntil) - now) / 60_000) : 0;
  const mayEdit = comment.may.edit && minutesLeft > 0;

  async function save() {
    setBusy(true);
    setProblem(null);
    try {
      await api(`/comments/${comment.id}`, {
        method: 'PATCH',
        body: { version: comment.version, body: text, category: category || null, mentions: comment.mentions.map((m) => m.userId) },
      });
      setEditing(false);
      onChanged();
    } catch (error) {
      setProblem(
        error instanceof ApiError && error.code === 'INVALID_STATE' ? t('window-passed', { minutes: windowMinutes }) : t('failed'),
      );
    } finally {
      setBusy(false);
    }
  }

  async function showFiles() {
    setFiles(await api<RecordFiles>(`/records/Comment/${comment.id}/files`));
  }

  return (
    <li className="flex gap-3 rounded-md bg-muted/50 p-3" data-comment={comment.withdrawn ? 'withdrawn' : 'shown'}>
      <span
        aria-hidden
        className="grid size-8 shrink-0 place-items-center rounded-full bg-primary-subtle text-xs font-semibold text-fg-brand"
      >
        {initials(comment.author.name)}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-xs text-fg-muted">
          {comment.author.name} · {roleName(comment.role)} · {formatDateTime(new Date(comment.at))}
          {comment.edited ? ` · ${t('edited')}` : ''}
        </p>
        {comment.category && !comment.withdrawn ? (
          <span className="w-fit rounded-full bg-status-info-bg px-2 py-0.5 text-xs font-medium text-status-info-fg">
            {t(`category-${comment.category.toLowerCase()}` as never)}
          </span>
        ) : null}
        {comment.corrects ? (
          <p className="text-xs text-fg-muted">
            {t('correction-of', { name: comment.corrects.author, date: formatDateTime(new Date(comment.corrects.at)) })}
          </p>
        ) : null}
        {comment.withdrawn ? (
          <p className="text-sm text-fg-muted italic">
            {t('withdrawn-by', { date: formatDateTime(new Date(comment.withdrawn.at)), name: comment.withdrawn.by })}
            {comment.withdrawn.reason ? ` ${t('withdrawn-reason', { reason: comment.withdrawn.reason })}` : ''}
          </p>
        ) : editing ? (
          <div className="flex flex-col gap-2">
            <label htmlFor={`edit-${comment.id}`} className="sr-only">
              {t('write-label')}
            </label>
            <textarea
              id={`edit-${comment.id}`}
              className={textareaClass}
              rows={3}
              maxLength={maxLength}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
            <select
              aria-label={t('category')}
              className={selectClass}
              value={category}
              onChange={(event) => setCategory(event.target.value as CommentCategory | '')}
            >
              <option value="">{t('category-none')}</option>
              {CATEGORIES.map((key) => (
                <option key={key} value={key}>
                  {t(`category-${key.toLowerCase()}` as never)}
                </option>
              ))}
            </select>
            {problem ? <Alert tone="danger" title={problem} /> : null}
            <div className="flex gap-2">
              <Button size="small" disabled={busy || !text.trim()} onClick={() => void save()}>
                {t('save')}
              </Button>
              <Button size="small" variant="ghost" onClick={() => setEditing(false)}>
                {t('cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-sm break-words whitespace-pre-wrap">{comment.body}</p>
        )}
        {comment.attachments > 0 && !comment.withdrawn ? (
          files ? (
            <FilesBlock target={{ recordType: 'Comment', recordId: comment.id }} subtitle={t('title')} initial={files} />
          ) : (
            <button
              type="button"
              className="flex w-fit items-center gap-1 text-sm text-fg-brand hover:underline"
              onClick={() => void showFiles()}
            >
              <Paperclip aria-hidden className="size-4" />
              {t('attached', { count: comment.attachments })}
            </button>
          )
        ) : null}
        {!editing && !comment.withdrawn ? (
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
            {mayEdit ? (
              <button type="button" className="text-fg-brand hover:underline" onClick={() => setEditing(true)}>
                {t('edit-left', { minutes: minutesLeft })}
              </button>
            ) : null}
            {comment.may.correct || (comment.may.edit && minutesLeft <= 0) ? (
              <button type="button" className="text-fg-brand hover:underline" onClick={onCorrect}>
                {t('correct')}
              </button>
            ) : null}
            {comment.may.withdraw ? (
              <button type="button" className="text-fg-muted hover:underline" onClick={onWithdraw}>
                {t('withdraw')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  );
}

function WithdrawDialog({ comment, onClose, onDone }: { comment: CommentView; onClose: () => void; onDone: () => void }) {
  const t = useTranslations('comments');
  const tCommon = useTranslations('common');
  const own = comment.may.edit || comment.may.correct || comment.editableUntil !== null;
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function confirm() {
    setBusy(true);
    setProblem(null);
    try {
      await api(`/comments/${comment.id}/withdraw`, { method: 'POST', body: { reason: reason.trim() || null } });
      onDone();
      onClose();
    } catch (error) {
      setProblem(error instanceof ApiError && error.code === 'REASON_REQUIRED' ? t('reason-required') : t('failed'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('withdraw-title')}
      closeLabel={tCommon('close')}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => void confirm()}>
            {t('withdraw')}
          </Button>
        </>
      }
    >
      <p className="text-sm">{own ? t('withdraw-own') : t('withdraw-other', { name: comment.author.name })}</p>
      <Field label={own ? t('reason-optional') : t('reason')} htmlFor="withdraw-reason">
        <textarea
          id="withdraw-reason"
          className={textareaClass}
          rows={2}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      {problem ? <Alert tone="danger" title={problem} /> : null}
    </Dialog>
  );
}

// ── The composer: text with @ mentions, a category, attachments ────────────────

function useComposer(type: string, recordId: string, maxLength: number) {
  const [text, setText] = useState('');
  const [category, setCategory] = useState<CommentCategory | ''>('');
  const [chosen, setChosen] = useState<Mentionable[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<Mentionable[]>([]);
  const area = useRef<HTMLTextAreaElement>(null);
  const t = useTranslations('comments');
  const tCommon = useTranslations('common');

  useEffect(() => {
    if (query === null) return;
    let alive = true;
    const timer = setTimeout(() => {
      api<Mentionable[]>(`/records/${type}/${recordId}/mentionable?q=${encodeURIComponent(query)}`).then(
        (list) => {
          if (alive) setSuggestions(list);
        },
        () => undefined,
      );
    }, 150);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, type, recordId]);

  function onText(value: string) {
    setText(value);
    const caret = area.current?.selectionStart ?? value.length;
    const match = /(?:^|\s)@([\p{L}\p{M}'-]{0,30})$/u.exec(value.slice(0, caret));
    setQuery(match ? (match[1] ?? '') : null);
    if (!match) setSuggestions([]);
  }

  function pick(person: Mentionable) {
    const caret = area.current?.selectionStart ?? text.length;
    const before = text.slice(0, caret).replace(/@([\p{L}\p{M}'-]{0,30})$/u, `@${person.name} `);
    setText(before + text.slice(caret));
    setChosen((list) => (list.some((p) => p.userId === person.userId) ? list : [...list, person]));
    setQuery(null);
    setSuggestions([]);
    area.current?.focus();
  }

  async function send(correctsId: string | null): Promise<{ ok: boolean; problem?: string }> {
    const body = text.trim();
    if (!body || busy) return { ok: false };
    if (body.length > maxLength) return { ok: false, problem: t('too-long', { max: maxLength }) };
    setBusy(true);
    const id = newId();
    try {
      const mentions = chosen.filter((person) => body.includes(`@${person.name}`)).map((person) => person.userId);
      await api(`/comments/${id}`, {
        method: 'PUT',
        body: { record: { type, id: recordId }, body, category: category || null, mentions, correctsId },
      });
      const failed: string[] = [];
      for (const file of files) {
        try {
          const upload = newId();
          await announce(upload, {
            fileName: file.name,
            sizeBytes: file.size,
            sha256: await sha256Hex(file),
            target: { recordType: 'Comment', recordId: id, purpose: 'attachment' },
            onDuplicate: 'new',
          });
          await sendContent(upload, file, () => undefined);
        } catch {
          failed.push(file.name);
        }
      }
      setText('');
      setCategory('');
      setChosen([]);
      setFiles([]);
      return failed.length > 0 ? { ok: true, problem: t('attach-failed', { name: failed.join(', ') }) } : { ok: true };
    } catch (error) {
      if (error instanceof ApiError && error.code === 'MENTION_NOT_ALLOWED') {
        // Review 06, F-23: the answer names the people by the ids the panel sent; the panel shows their names.
        const refused = (error.details[0]?.message ?? '').split(',').filter(Boolean);
        const names = refused
          .map((id) => chosen.find((person) => person.userId === id)?.name)
          .filter((name): name is string => Boolean(name));
        return { ok: false, problem: t('mention-refused', { names: names.join(', ') }) };
      }
      if (error instanceof ApiError && error.code === 'NETWORK') return { ok: false, problem: t('no-connection') };
      return { ok: false, problem: t('failed') };
    } finally {
      setBusy(false);
    }
  }

  function editor() {
    const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === 'Escape' && query !== null) {
        event.stopPropagation();
        setQuery(null);
        setSuggestions([]);
      }
    };
    return (
      <>
        <div className="relative">
          <label htmlFor="comment-text" className="sr-only">
            {t('write-label')}
          </label>
          <textarea
            id="comment-text"
            ref={area}
            className={textareaClass}
            rows={3}
            placeholder={t('write-placeholder')}
            value={text}
            onChange={(event) => onText(event.target.value)}
            onKeyDown={onKey}
          />
          {query !== null ? (
            <ul
              aria-label={t('mention-list')}
              className="absolute bottom-full z-10 mb-1 flex w-full flex-col rounded-md border border-border bg-raised p-1 shadow-md"
            >
              {suggestions.length === 0 ? <li className="px-3 py-2 text-sm text-fg-muted">{t('mention-none')}</li> : null}
              {suggestions.map((person) => (
                <li key={person.userId}>
                  <button
                    type="button"
                    className="flex w-full flex-col rounded-sm px-3 py-2 text-start hover:bg-muted"
                    onClick={() => pick(person)}
                  >
                    <span className="text-sm font-medium">{person.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        {files.length > 0 ? (
          <ul className="flex flex-wrap gap-2">
            {files.map((file, index) => (
              <li key={`${file.name}:${index}`} className="flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs">
                {file.name}
                <button
                  type="button"
                  aria-label={t('remove-attachment', { name: file.name })}
                  onClick={() => setFiles(files.filter((_, i) => i !== index))}
                >
                  <X aria-hidden className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={t('category')}
            className={`${selectClass} w-auto`}
            value={category}
            onChange={(event) => setCategory(event.target.value as CommentCategory | '')}
          >
            <option value="">{t('category-none')}</option>
            {CATEGORIES.map((key) => (
              <option key={key} value={key}>
                {t(`category-${key.toLowerCase()}` as never)}
              </option>
            ))}
          </select>
          <label className="inline-flex h-11 cursor-pointer items-center gap-1 rounded-sm border border-border px-3 text-sm md:h-[var(--control-height)]">
            <Paperclip aria-hidden className="size-4" />
            {t('attach')}
            <input
              type="file"
              multiple
              className="sr-only"
              data-comment-files
              onChange={(event) => {
                const chosenFiles = [...(event.target.files ?? [])];
                setFiles((list) => [...list, ...chosenFiles].slice(0, MAX_FILES));
                event.target.value = '';
              }}
            />
          </label>
          <span className="ms-auto text-xs text-fg-muted">{t('counter', { count: text.length, max: maxLength })}</span>
          <Button type="submit" disabled={busy || !text.trim()}>
            {busy ? tCommon('please-wait') : t('send')}
          </Button>
        </div>
        <p className="text-xs text-fg-muted">{t('mentions-colleagues-and-notifies-them')}</p>
      </>
    );
  }

  return { send, editor };
}
