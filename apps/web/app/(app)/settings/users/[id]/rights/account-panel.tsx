'use client';
// The account of the person on SA-05: status, sign-in, and what an administrator may do with the
// account itself (correct it, deactivate or reactivate it, send the invitation or a reset link).
// The frames have no place for these actions; they sit here, next to the person's rights.
import type { AccountRow } from '@elisapart/core';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { useRecent } from '@/components/admin/access';
import { Badge, type BadgeTone } from '@/components/admin/badge';
import { FieldRow, Panel } from '@/components/admin/panel';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/label';
import { userErrors, type FormErrors, type Say } from '@/lib/admin-errors';
import { api, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';

const BADGE: Record<AccountRow['badge'], BadgeTone> = {
  ACTIVE: 'success',
  INVITED: 'warning',
  DEACTIVATED: 'neutral',
  TIME_LIMITED: 'info',
  NO_ACCESS: 'neutral',
};
const noErrors: FormErrors = { fields: {} };

export function AccountPanel({ account, mayManage }: { account: AccountRow; mayManage: boolean }) {
  const t = useTranslations('users');
  const tSystem = useTranslations('system');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const recent = useRecent();
  const say: Say = (key, values) => t(key as never, values as never);
  const [dialog, setDialog] = useState<null | 'edit' | 'deactivate' | 'reactivate'>(null);
  // The account as last read after a conflict; newer than the page's copy until the page has reloaded.
  const [latest, setLatest] = useState<AccountRow | null>(null);
  const current = latest && latest.version > account.version ? latest : account;
  const [form, setForm] = useState({ firstName: account.firstName, lastName: account.lastName, email: account.email });
  // The version the values in the form were read from. A save always sends this one, never a newer
  // one the page has learned of since: old values with a new version would overwrite someone else's
  // change (review 03, F-16: the case where the reload after a conflict fails).
  const [formVersion, setFormVersion] = useState(account.version);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FormErrors>(noErrors);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function close() {
    setDialog(null);
    setErrors(noErrors);
    setReason('');
    setBusy(false);
  }

  async function run(action: () => Promise<unknown>, done?: string) {
    setBusy(true);
    setNotice(null);
    try {
      await action();
      close();
      if (done) setNotice(done);
      router.refresh();
    } catch (error) {
      setBusy(false);
      if (!(error instanceof ApiError && error.code === 'VERSION_CONFLICT')) return setErrors(userErrors(error, say));
      // Someone else changed the account. The open form is filled again with what is there now, so
      // the next save starts from it: with its old values and the new version, a second press on
      // Save would overwrite the other person's change (review 01, F-16; review 02, F-03).
      const now = await api<AccountRow>(`/admin/users/${account.id}`).catch(() => null);
      if (now) {
        setLatest(now);
        setForm({ firstName: now.firstName, lastName: now.lastName, email: now.email });
        setFormVersion(now.version);
      }
      setErrors({ form: t(now ? 'conflict-form' : 'conflict'), fields: {} });
      router.refresh();
    }
  }

  function saveEdit(event: FormEvent) {
    event.preventDefault();
    const fields: Record<string, string> = {};
    if (!form.firstName.trim()) fields.firstName = t('required');
    if (!form.lastName.trim()) fields.lastName = t('required');
    if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) fields.email = t('email-invalid');
    if (Object.keys(fields).length > 0) return setErrors({ fields });
    void run(() => api(`/admin/users/${account.id}`, { method: 'PATCH', body: { version: formVersion, ...form } }));
  }

  function saveStatus(event: FormEvent) {
    event.preventDefault();
    if (!reason.trim()) return setErrors({ fields: { reason: t('required') } });
    void run(() =>
      api(`/admin/users/${account.id}/${dialog === 'deactivate' ? 'deactivate' : 'reactivate'}`, { body: { reason: reason.trim() } }),
    );
  }

  const signIn = account.signIn === 'NONE' ? '—' : t(`signin-${account.signIn.toLowerCase().replace('_', '-')}` as 'signin-passkey');
  const kind = t(`kind-${account.kind.toLowerCase().replace('_', '-')}` as 'kind-internal');

  return (
    <Panel
      title={t('account')}
      actions={
        mayManage ? (
          <div className="flex flex-wrap gap-2">
            {account.status === 'INVITED' ? (
              <Button
                variant="outline"
                size="small"
                disabled={busy}
                onClick={() => void run(() => api(`/admin/users/${account.id}/invitation`, { body: {} }), t('invitation-sent'))}
              >
                {t('resend-invitation')}
              </Button>
            ) : null}
            {account.status === 'ACTIVE' ? (
              <Button
                variant="outline"
                size="small"
                disabled={busy}
                onClick={() => void run(() => api(`/admin/users/${account.id}/password-reset`, { body: {} }), t('reset-sent'))}
              >
                {t('send-reset-link')}
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="small"
              onClick={() => {
                setForm({ firstName: current.firstName, lastName: current.lastName, email: current.email });
                setFormVersion(current.version);
                setDialog('edit');
              }}
            >
              {t('edit-account')}
            </Button>
            {account.status === 'DEACTIVATED' ? (
              <Button variant="outline" size="small" onClick={() => setDialog('reactivate')}>
                {t('reactivate')}
              </Button>
            ) : (
              <Button variant="outline" size="small" onClick={() => setDialog('deactivate')}>
                {t('deactivate')}
              </Button>
            )}
          </div>
        ) : null
      }
    >
      {notice ? <Alert tone="success" title={notice} /> : null}
      {dialog === null && errors.form ? <Alert tone="danger" title={errors.form} /> : null}
      <dl>
        <FieldRow label={tCommon('status')}>
          <Badge tone={BADGE[account.badge]}>{t(`badge-${account.badge.toLowerCase().replace('_', '-')}` as 'badge-active')}</Badge>
          {account.deactivatedAt ? (
            <span className="ms-2 text-fg-muted">{t('since-date', { date: formatDate(new Date(account.deactivatedAt)) })}</span>
          ) : null}
        </FieldRow>
        <FieldRow label={t('field-kind')}>{account.organisationName ? `${kind} · ${account.organisationName}` : kind}</FieldRow>
        <FieldRow label={t('field-email')}>{account.email}</FieldRow>
        <FieldRow label={tSystem('signin')}>
          {account.passkeyRequired && account.signIn !== 'PASSKEY' ? `${signIn} · ${t('passkey-required')}` : signIn}
        </FieldRow>
        <FieldRow label={tSystem('last-signin')}>{recent(account.lastLoginAt)}</FieldRow>
      </dl>

      <Dialog
        open={dialog === 'edit'}
        onClose={close}
        title={t('edit-account')}
        closeLabel={t('close')}
        footer={
          <>
            <Button variant="outline" onClick={close}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" form="account-edit" disabled={busy}>
              {tCommon('save')}
            </Button>
          </>
        }
      >
        <form id="account-edit" onSubmit={saveEdit} className="flex flex-col gap-4" noValidate>
          {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
          <Field label={`${t('field-first-name')} *`} htmlFor="account-first" error={errors.fields.firstName}>
            <Input id="account-first" value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} />
          </Field>
          <Field label={`${t('field-last-name')} *`} htmlFor="account-last" error={errors.fields.lastName}>
            <Input id="account-last" value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} />
          </Field>
          <Field label={`${t('field-email')} *`} htmlFor="account-email" error={errors.fields.email}>
            <Input id="account-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </Field>
        </form>
      </Dialog>

      <Dialog
        open={dialog === 'deactivate' || dialog === 'reactivate'}
        onClose={close}
        title={dialog === 'reactivate' ? t('reactivate-title') : t('deactivate-title')}
        closeLabel={t('close')}
        footer={
          <>
            <Button variant="outline" onClick={close}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" form="account-status" variant={dialog === 'reactivate' ? 'primary' : 'destructive'} disabled={busy}>
              {dialog === 'reactivate' ? t('reactivate') : t('deactivate')}
            </Button>
          </>
        }
      >
        <form id="account-status" onSubmit={saveStatus} className="flex flex-col gap-4" noValidate>
          <p className="text-sm text-fg-muted">
            {dialog === 'reactivate'
              ? t('reactivate-text', { name: account.displayName })
              : t('deactivate-text', { name: account.displayName })}
          </p>
          {errors.form ? <Alert tone="danger" title={errors.form} /> : null}
          <Field label={`${t('field-reason')} *`} htmlFor="account-reason" error={errors.fields.reason}>
            <Input id="account-reason" value={reason} invalid={Boolean(errors.fields.reason)} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </form>
      </Dialog>
    </Panel>
  );
}
