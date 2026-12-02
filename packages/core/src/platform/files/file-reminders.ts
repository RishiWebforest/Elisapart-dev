// Validity reminders of a file (slice 2c, rules VD-1, VD-2; decision D-10): the standard template of SA-11
// (`reminder.standard.offsetsDays`, 7, 1 and 0 days before) at `reminder.standard.at` on those days, and
// one the day after the date ("expired"), to the person who uploaded the current version. Planned again
// when the date or the version changes; cancelled when the file is on no record any more.
import type { Tx } from '../../db/scope';
import { SYSTEM_USER_ID } from '../actor';
import { berlinDayStart, berlinDayTime, nextDay } from '../dates';
import { cancelReminders, scheduleReminders, type ReminderSource } from '../notifications/reminders.service';
import { NOTIFICATION_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';

const minusDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
const dayOf = (value: Date) => value.toISOString().slice(0, 10);

/** Where a record type's page is, for the message's link (the message names the file's first record). */
function hrefOf(entityType: string, entityId: string): string | null {
  if (entityType === 'Task') return `/tasks/${entityId}`;
  if (entityType === 'Unit') return `/settings/hotels/${entityId}`;
  return null;
}

/**
 * Review 05, F-18 and F-20 (PF-6): a file of a personnel document is reminded to the person while the
 * document is marked for them, and to who manages the file in its hotel (`check` adds them). Without the
 * person the series is kept under the system account, so nobody but the managers is told.
 */
async function personnelOf(tx: Tx, fileId: string) {
  const document = await tx.personnelDocument.findFirst({
    where: { fileId, removedAt: null },
    select: { id: true, unitId: true, employeeId: true, visibility: true },
  });
  if (!document) return null;
  const person = await tx.user.findFirst({ where: { employeeId: document.employeeId, status: 'ACTIVE' }, select: { id: true } });
  return { ...document, personUserId: document.visibility === 'EMPLOYEE_VISIBLE' ? (person?.id ?? null) : null };
}

export async function planFileReminders(tx: Tx, fileId: string, now: Date): Promise<number> {
  const file = await tx.file.findUnique({
    where: { id: fileId },
    select: { unitId: true, validUntil: true, currentVersion: { select: { uploadedById: true } } },
  });
  const personnel = file ? await personnelOf(tx, fileId) : null;
  const recipient = personnel ? (personnel.personUserId ?? SYSTEM_USER_ID) : file?.currentVersion?.uploadedById;
  if (!file || !file.validUntil || !recipient) {
    await cancelReminders(tx, 'File', fileId, 'no validity date');
    return 0;
  }
  const day = dayOf(file.validUntil);
  const offsets = await getSetting(tx, NOTIFICATION_SETTINGS.standardOffsetsDays, { at: now });
  const at = await getSetting(tx, NOTIFICATION_SETTINGS.standardAt, { at: now });
  const steps = [...new Set(offsets)]
    .sort((a, b) => b - a)
    .map((days, index) => ({ purpose: 'expiring', position: index + 1, fireAt: berlinDayTime(minusDays(day, days), at) }));
  steps.push({ purpose: 'expired', position: steps.length + 1, fireAt: berlinDayTime(nextDay(day), at) });
  return scheduleReminders(
    tx,
    {
      unitId: file.unitId,
      entityType: 'File',
      entityId: fileId,
      template: 'standard',
      anchorAt: berlinDayStart(day),
      recipientUserId: recipient,
      steps,
    },
    now,
  );
}

export const endFileReminders = (tx: Tx, fileId: string, reason: string) => cancelReminders(tx, 'File', fileId, reason);

/** RM-1 for files: still on a record, still that date, still that person's version. */
export const FILE_REMINDERS: ReminderSource = {
  async check(tx, reminder) {
    const file = await tx.file.findUnique({
      where: { id: reminder.entityId },
      select: {
        title: true,
        validUntil: true,
        currentVersion: { select: { uploadedById: true } },
        links: { where: { unlinkedAt: null }, select: { entityType: true, entityId: true }, orderBy: { linkedAt: 'asc' }, take: 1 },
      },
    });
    if (!file) return { skip: 'file not found' };
    const link = file.links[0];
    if (!link) return { skip: 'file on no record' };
    if (!file.validUntil || berlinDayStart(dayOf(file.validUntil)).getTime() !== reminder.anchorAt.getTime())
      return { skip: 'validity date changed' };
    const day = dayOf(file.validUntil);
    const days = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${dayOf(new Date())}T00:00:00Z`)) / 86_400_000);
    const personnel = await personnelOf(tx, reminder.entityId);
    if (personnel) {
      // F-18: the person only while the document is marked for them; F-20: who manages the file always.
      const values = { title: file.title, date: day.split('-').reverse().join('.'), days: Math.max(days, 0) };
      const managers = { holders: { right: 'hr.personnel_file_manage', unitId: personnel.unitId } };
      const forManagers = { ...values, href: `/admin/employees/${personnel.employeeId}?tab=file` };
      const event = reminder.purpose === 'expired' ? 'files.validity.expired' : 'files.validity.expiring';
      // Review 06, F-08: a series planned for the person who no longer gets it (their account was deactivated,
      // or the document is no longer marked for them) still reaches who manages the file.
      if (personnel.personUserId !== reminder.recipientUserId) return { event, params: forManagers, recipients: managers };
      return { event, params: { ...values, href: '/documents' }, also: managers, alsoParams: forManagers };
    }
    if (file.currentVersion?.uploadedById !== reminder.recipientUserId) return { skip: 'a newer version by someone else' };
    return {
      event: reminder.purpose === 'expired' ? 'files.validity.expired' : 'files.validity.expiring',
      params: {
        title: file.title,
        date: day.split('-').reverse().join('.'),
        days: Math.max(days, 0),
        href: hrefOf(link.entityType, link.entityId),
      },
    };
  },
};
