'use client';
// SA-09 Templates: the drawers (a template, create) and the content editor.
// SA-09 Templates (frames 313:19618 desktop, 313:20150 phone, locked 313:20651, hotel-specific 313:21383,
// edited 313:22047, create 339:41257; slice 2e part 1, TP-1 to TP-6). Central templates on "Master data"
// for the system administration, a hotel's own on "Hotel settings" for its director. Task and checklist
// templates (D-2). Who a template belongs to and its lock are two marks (D-3; the audit found them mixed
// in one column). The content editor has no frame: it is built from the shared parts (D-4).
import type { ChecklistItemDef, ItemKind, TemplateContent, TemplateDetail, TemplateKind, TemplateRow } from '@elisapart/core';
import { ArrowDown, ArrowUp, Copy, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/admin/badge';
import { checkClass, selectClass, textareaClass } from '@/components/admin/form';
import { Sheet } from '@/components/admin/sheet';
import { HistoryButton } from '@/components/history/history-panel';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDateTime } from '@/lib/format';
import { newId } from '@/lib/ids';

type Mode = 'central' | 'local';
type Hotel = { id: string; shortName: string };

const ITEM_KINDS: ItemKind[] = ['CHECK', 'PASS_FAIL', 'NUMBER', 'TEXT'];
const itemKey = (kind: ItemKind) => `item-${kind.toLowerCase().replace('_', '-')}`;
const blankContent = (kind: TemplateKind): TemplateContent => ({
  title: '',
  description: null,
  reviewRequired: false,
  proofRequired: false,
  compliance: false,
  ...(kind === 'CHECKLIST' ? { items: [{ label: '', kind: 'CHECK', photoRequired: false, target: null }] } : {}),
});

export function OwnerMarks({ row }: { row: { unit: unknown | null } }) {
  const t = useTranslations('templates');
  return <Badge tone={row.unit ? 'neutral' : 'info'}>{t(row.unit ? 'owner-hotel' : 'owner-central')}</Badge>;
}

export function UseBadge({ use }: { use: TemplateRow['use'] }) {
  const t = useTranslations('templates');
  return (
    <Badge tone={use === 'LOCKED' ? 'warning' : use === 'ADJUSTABLE' ? 'success' : 'neutral'}>
      {t(`use-${use.toLowerCase()}` as 'use-locked')}
    </Badge>
  );
}

function problemOf(error: unknown, t: ReturnType<typeof useTranslations<'templates'>>): string {
  if (error instanceof ApiError && error.code === 'DUPLICATE') return t('duplicate');
  if (error instanceof ApiError && error.code === 'VERSION_CONFLICT') return t('conflict');
  if (error instanceof ApiError && error.code === 'VALIDATION_ERROR') {
    const field = error.details[0]?.field ?? '';
    if (field.startsWith('content.items') || field === 'body.content') return t('needs-items');
    return t('required');
  }
  return t('failed');
}

export function CreateSheet({
  mode,
  hotel,
  onClose,
  onCreated,
}: {
  mode: Mode;
  hotel: Hotel | null;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const t = useTranslations('templates');
  const tCommon = useTranslations('common');
  const [kind, setKind] = useState<TemplateKind>('CHECKLIST');
  const [name, setName] = useState('');
  const [use, setUse] = useState<'LOCKED' | 'ADJUSTABLE'>('LOCKED');
  const [content, setContent] = useState<TemplateContent>(blankContent('CHECKLIST'));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [id] = useState(newId);

  async function submit() {
    setBusy(true);
    setProblem(null);
    try {
      const made = await api<TemplateDetail>(`/templates/${id}`, {
        method: 'PUT',
        body: {
          kind,
          name,
          use: mode === 'central' ? use : 'LOCAL',
          unitId: mode === 'local' ? hotel?.id : null,
          content: { ...content, title: content.title || name },
        },
      });
      onCreated(made.id);
    } catch (error) {
      setProblem(problemOf(error, t));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={t('sheet-create')}
      subtitle={mode === 'central' ? t('owner-central') : hotel ? t('applies-one', { hotel: hotel.shortName }) : undefined}
      closeLabel={tCommon('close')}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button type="submit" disabled={busy || !name.trim()}>
            {t('create-action')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4" data-template-create>
        {problem ? <Alert tone="danger" title={problem} /> : null}
        <Field label={`${t('kind')} *`} htmlFor="template-kind">
          <select
            id="template-kind"
            className={selectClass}
            value={kind}
            onChange={(event) => {
              const next = event.target.value as TemplateKind;
              setKind(next);
              setContent({ ...blankContent(next), title: content.title, description: content.description });
            }}
          >
            <option value="CHECKLIST">{t('kind-checklist')}</option>
            <option value="TASK">{t('kind-task')}</option>
          </select>
        </Field>
        <Field label={`${t('name')} *`} htmlFor="template-name">
          <Input id="template-name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
        </Field>
        {mode === 'central' ? <UseChoice value={use} onChange={setUse} /> : null}
        <ContentEditor kind={kind} value={content} onChange={setContent} />
        <p className="text-xs text-fg-muted">{t('not-retroactive')}</p>
      </div>
    </Sheet>
  );
}

function UseChoice({ value, onChange }: { value: 'LOCKED' | 'ADJUSTABLE'; onChange: (value: 'LOCKED' | 'ADJUSTABLE') => void }) {
  const t = useTranslations('templates');
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">{t('applies')}</legend>
      {(['LOCKED', 'ADJUSTABLE'] as const).map((use) => (
        <label key={use} className="flex items-start gap-2 text-sm">
          <input type="radio" name="template-use" className="mt-1" checked={value === use} onChange={() => onChange(use)} />
          <span>
            <span className="font-medium">{t(use === 'LOCKED' ? 'applies-locked' : 'applies-adjustable')}</span>
            <span className="block text-fg-muted">{t(use === 'LOCKED' ? 'use-locked-text' : 'use-adjustable-text')}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** The content of a template (D-4): the task's fields; for a checklist its items in order. */
function ContentEditor({
  kind,
  value,
  onChange,
}: {
  kind: TemplateKind;
  value: TemplateContent;
  onChange: (value: TemplateContent) => void;
}) {
  const t = useTranslations('templates');
  const items = value.items ?? [];
  const setItems = (next: ChecklistItemDef[]) => onChange({ ...value, items: next });
  const setItem = (index: number, change: Partial<ChecklistItemDef>) =>
    setItems(items.map((item, i) => (i === index ? { ...item, ...change } : item)));
  const move = (index: number, by: number) => {
    const next = [...items];
    const [item] = next.splice(index, 1);
    if (item) next.splice(index + by, 0, item);
    setItems(next);
  };
  return (
    <div className="flex flex-col gap-3" data-content-editor>
      <Field label={`${t('content-title')} *`} htmlFor="content-title">
        <Input
          id="content-title"
          value={value.title}
          maxLength={200}
          onChange={(event) => onChange({ ...value, title: event.target.value })}
        />
      </Field>
      <Field label={t('content-description')} htmlFor="content-description">
        <textarea
          id="content-description"
          className={textareaClass}
          rows={3}
          maxLength={4000}
          value={value.description ?? ''}
          onChange={(event) => onChange({ ...value, description: event.target.value })}
        />
      </Field>
      {(['reviewRequired', 'proofRequired', 'compliance'] as const).map((key) => (
        <label key={key} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className={checkClass}
            checked={Boolean(value[key])}
            onChange={(event) => onChange({ ...value, [key]: event.target.checked })}
          />
          {t(key === 'reviewRequired' ? 'review-required' : key === 'proofRequired' ? 'proof-required' : 'compliance')}
        </label>
      ))}
      {kind === 'CHECKLIST' ? (
        <fieldset className="flex flex-col gap-2" data-items>
          <legend className="mb-1 text-sm font-medium">{t('items')}</legend>
          <ol className="flex flex-col gap-2">
            {items.map((item, index) => (
              <li key={index} className="flex flex-col gap-2 rounded-md border border-border p-3" data-item={index + 1}>
                <div className="flex items-center gap-2">
                  <label htmlFor={`item-${index}`} className="w-16 shrink-0 text-xs text-fg-muted">
                    {t('item-label', { n: index + 1 })}
                  </label>
                  <Input
                    id={`item-${index}`}
                    value={item.label}
                    maxLength={200}
                    onChange={(event) => setItem(index, { label: event.target.value })}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label={t('item-kind')}
                    className={`${selectClass} w-auto`}
                    value={item.kind}
                    onChange={(event) => setItem(index, { kind: event.target.value as ItemKind })}
                  >
                    {ITEM_KINDS.map((kindValue) => (
                      <option key={kindValue} value={kindValue}>
                        {t(itemKey(kindValue) as 'item-check')}
                      </option>
                    ))}
                  </select>
                  {item.kind === 'NUMBER' ? (
                    <Input
                      aria-label={t('item-target')}
                      placeholder={t('item-target')}
                      inputMode="decimal"
                      className="w-28"
                      value={item.target ?? ''}
                      onChange={(event) => {
                        const text = event.target.value.replace(',', '.');
                        setItem(index, { target: text === '' || Number.isNaN(Number(text)) ? null : Number(text) });
                      }}
                    />
                  ) : null}
                  <label className="flex items-center gap-1 text-sm">
                    <input
                      type="checkbox"
                      className={checkClass}
                      checked={item.photoRequired}
                      onChange={(event) => setItem(index, { photoRequired: event.target.checked })}
                    />
                    {t('item-photo')}
                  </label>
                  <span className="ms-auto flex gap-1">
                    <Button size="small" variant="ghost" aria-label={t('move-up')} disabled={index === 0} onClick={() => move(index, -1)}>
                      <ArrowUp aria-hidden />
                    </Button>
                    <Button
                      size="small"
                      variant="ghost"
                      aria-label={t('move-down')}
                      disabled={index === items.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown aria-hidden />
                    </Button>
                    <Button
                      size="small"
                      variant="ghost"
                      aria-label={t('remove-item')}
                      disabled={items.length === 1}
                      onClick={() => setItems(items.filter((_, i) => i !== index))}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </span>
                </div>
              </li>
            ))}
          </ol>
          <Button
            size="small"
            variant="outline"
            className="w-fit"
            onClick={() => setItems([...items, { label: '', kind: 'CHECK', photoRequired: false, target: null }])}
          >
            <Plus aria-hidden />
            {t('add-item')}
          </Button>
        </fieldset>
      ) : null}
    </div>
  );
}

/** What a template says, read-only (the current or an older version). */
function ContentView({ kind, content }: { kind: TemplateKind; content: TemplateContent }) {
  const t = useTranslations('templates');
  const yes = (value: boolean) => t(value ? 'yes' : 'no');
  return (
    <div className="flex flex-col gap-2 text-sm" data-content-view>
      <p className="font-medium">{content.title}</p>
      {content.description ? <p className="whitespace-pre-wrap text-fg-muted">{content.description}</p> : null}
      <p className="text-fg-muted">
        {t('review')}: {yes(content.reviewRequired)} · {t('proof')}: {yes(content.proofRequired)} · {t('compliance')}:{' '}
        {yes(content.compliance)}
      </p>
      {kind === 'CHECKLIST' ? (
        <ol className="flex list-decimal flex-col gap-1 ps-5">
          {(content.items ?? []).map((item, index) => (
            <li key={index}>
              {item.label}
              <span className="text-fg-muted">
                {' '}
                · {t(itemKey(item.kind) as 'item-check')}
                {item.kind === 'NUMBER' && item.target !== null && item.target !== undefined ? ` · ${t('item-target')} ${item.target}` : ''}
                {item.photoRequired ? ` · ${t('item-photo')}` : ''}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

export function TemplateSheet({
  id,
  mode,
  hotel,
  onClose,
  onChanged,
  onOpen,
}: {
  id: string;
  mode: Mode;
  hotel: Hotel | null;
  onClose: () => void;
  onChanged: () => void;
  onOpen: (id: string) => void;
}) {
  const t = useTranslations('templates');
  const tCommon = useTranslations('common');
  const [detail, setDetail] = useState<TemplateDetail | null>(null);
  const [versionNo, setVersionNo] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [use, setUse] = useState<'LOCKED' | 'ADJUSTABLE'>('LOCKED');
  const [content, setContent] = useState<TemplateContent | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    api<TemplateDetail>(`/templates/${id}${versionNo ? `?version=${versionNo}` : ''}`).then(
      (answer) => {
        if (alive) setDetail(answer);
      },
      () => {
        if (alive) setProblem(t('failed'));
      },
    );
    return () => {
      alive = false;
    };
  }, [id, versionNo, tick, t]);

  function startEdit(current: TemplateDetail) {
    setName(current.name);
    setUse(current.use === 'ADJUSTABLE' ? 'ADJUSTABLE' : 'LOCKED');
    setContent(current.content);
    setNote('');
    setProblem(null);
    setEditing(true);
  }

  async function act(run: () => Promise<TemplateDetail>) {
    setBusy(true);
    setProblem(null);
    try {
      const next = await run();
      setDetail(next);
      setVersionNo(null);
      setEditing(false);
      onChanged();
      return next;
    } catch (error) {
      setProblem(problemOf(error, t));
      if (error instanceof ApiError && error.code === 'VERSION_CONFLICT') {
        setEditing(false);
        setTick((value) => value + 1);
      }
      return null;
    } finally {
      setBusy(false);
    }
  }

  const older = detail && detail.shownVersion !== detail.currentVersion;
  const save = () =>
    detail &&
    void act(() =>
      api<TemplateDetail>(`/templates/${id}`, {
        method: 'PATCH',
        body: { version: detail.version, name, ...(detail.unit ? {} : { use }), content, note: note.trim() || null },
      }),
    );

  return (
    <Sheet
      open
      onClose={onClose}
      title={editing ? t('sheet-edit') : (detail?.name ?? t('title'))}
      subtitle={
        detail
          ? [
              t(detail.kind === 'TASK' ? 'kind-task' : 'kind-checklist'),
              detail.unit ? detail.unit.shortName : t('owner-central'),
              detail.items !== null ? t('items-count', { count: detail.items }) : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : undefined
      }
      closeLabel={tCommon('close')}
      onSubmit={() => (editing ? save() : onClose())}
      footer={
        editing ? (
          <>
            <Button variant="outline" onClick={() => setEditing(false)}>
              {t('cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {t('save')}
            </Button>
          </>
        ) : (
          <Button variant="outline" onClick={onClose}>
            {tCommon('close')}
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-4" data-template-sheet>
        {problem ? <Alert tone="danger" title={problem} /> : null}
        {detail && !editing ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <OwnerMarks row={detail} />
              <UseBadge use={detail.use} />
              {!detail.active ? <Badge tone="neutral">{t('inactive')}</Badge> : null}
            </div>
            {!detail.active ? <Alert tone="neutral" title={t('deactivated-note')} /> : null}
            {detail.use === 'LOCKED' || detail.use === 'ADJUSTABLE' ? (
              <p className="text-sm text-fg-muted">{t(detail.use === 'LOCKED' ? 'use-locked-text' : 'use-adjustable-text')}</p>
            ) : null}
            {detail.source ? (
              <p className="text-sm">
                {t('source')}: {detail.source.name}
              </p>
            ) : null}
            {older ? (
              <Alert tone="info" title={t('older-version', { version: detail.shownVersion, current: detail.currentVersion })}>
                <button type="button" className="font-medium underline" onClick={() => setVersionNo(null)}>
                  {t('to-current')}
                </button>
              </Alert>
            ) : null}
            <ContentView kind={detail.kind} content={detail.content} />
            <div className="flex flex-wrap gap-2">
              {detail.may.edit && detail.active && !older ? (
                <Button variant="outline" size="small" onClick={() => startEdit(detail)}>
                  {t('edit')}
                </Button>
              ) : null}
              {mode === 'local' && detail.may.copy && hotel && detail.may.copyTo.includes(hotel.id) ? (
                <Button
                  variant="outline"
                  size="small"
                  disabled={busy}
                  onClick={() =>
                    void act(() =>
                      api<TemplateDetail>(`/templates/${id}/copy`, { method: 'POST', body: { newId: newId(), unitId: hotel.id } }),
                    ).then((copy) => {
                      if (copy) onOpen(copy.id);
                    })
                  }
                >
                  <Copy aria-hidden />
                  {t('copy')}
                </Button>
              ) : null}
              {detail.may.edit ? (
                <Button
                  variant="ghost"
                  size="small"
                  disabled={busy}
                  onClick={() =>
                    void act(() =>
                      api<TemplateDetail>(`/templates/${id}/${detail.active ? 'deactivate' : 'reactivate'}`, {
                        method: 'POST',
                        body: { version: detail.version },
                      }),
                    )
                  }
                >
                  {t(detail.active ? 'deactivate' : 'reactivate')}
                </Button>
              ) : null}
              <HistoryButton type="Template" id={id} variant="ghost" />
            </div>
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium">{t('versions')}</p>
              <ul className="flex flex-col gap-1 text-sm">
                {detail.versions.map((version) => (
                  <li key={version.versionNo}>
                    <button
                      type="button"
                      className={cn('text-start hover:underline', version.versionNo === detail.shownVersion && 'font-medium')}
                      onClick={() => setVersionNo(version.versionNo === detail.currentVersion ? null : version.versionNo)}
                    >
                      {t('version-of', {
                        version: version.versionNo,
                        date: formatDateTime(new Date(version.publishedAt)),
                        name: version.publishedBy,
                      })}
                      {version.versionNo === detail.currentVersion ? ` · ${t('current')}` : ''}
                    </button>
                    {version.note ? <span className="block text-xs text-fg-muted">{version.note}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
            <p className="text-xs text-fg-muted">{t('not-retroactive')}</p>
          </>
        ) : null}
        {detail && editing && content ? (
          <>
            <Field label={`${t('name')} *`} htmlFor="edit-name">
              <Input id="edit-name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
            </Field>
            {detail.unit ? null : <UseChoice value={use} onChange={setUse} />}
            <ContentEditor kind={detail.kind} value={content} onChange={setContent} />
            <Field label={t('note')} htmlFor="edit-note">
              <Input id="edit-note" value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
            </Field>
            <p className="text-xs text-fg-muted">{t('not-retroactive')}</p>
          </>
        ) : null}
      </div>
    </Sheet>
  );
}
