// The kinds of message (slice 2b, rule NT-9; PLAT-16, PLAT-19). Code is the source: the rows of
// `notification_event_types` are written from here when migrations run (`seedCatalogue`), and the app
// role only reads them. A module that wants to tell people something adds its event here, with its
// texts in German and English, and calls `notify` (notify.ts) in the transaction of its change.
//
// Texts are rendered in the recipient's language when they are read (Info Board) or sent (push,
// e-mail), from the values stored with the message. A value the recipient may not see is never stored
// (X-12): the module puts in only what the text needs.
import { PERMISSION_NAMES, permissionTextKey } from '../rights/catalogue/permission-names';
import type { RecordType } from '../registry/record-types';
import { languageIn } from '../languages/text';

/** The groups a person switches push on or off for (COM-08). A mandatory group cannot be switched off. */
export const NOTIFICATION_GROUPS = {
  tasks: { mandatory: false },
  account: { mandatory: true },
  security: { mandatory: false },
  masterdata: { mandatory: false },
  employees: { mandatory: false },
  files: { mandatory: false },
  comments: { mandatory: false },
  acknowledgments: { mandatory: true },
  // Build step 5, part 2: the roster's information (publications, adjusted shifts, the admins' alerts).
  roster: { mandatory: false },
  // Build step 6, part 2: the time clock's reminders and the portal's closing of a forgotten session.
  time: { mandatory: false },
  approvals: { mandatory: true },
  system: { mandatory: true },
} as const;
export type NotificationGroup = keyof typeof NOTIFICATION_GROUPS;

type Locale = 'de' | 'en';
type Text = Record<Locale, string>;

export interface EventTypeDef {
  key: string;
  group: NotificationGroup;
  module: 'platform' | 'admin' | 'tasks' | 'hr' | 'roster' | 'time';
  /** Breaks the quiet period (NT-5, decision D-1): emergencies only, none in 2b. Fixed in code. */
  breaksQuietHours: boolean;
  /**
   * What a push may show on a locked phone (NT-7, decision D-3): FULL = the title; GENERIC = only the
   * kind ("Your access has changed").
   */
  pushKind: 'FULL' | 'GENERIC';
  /** Also sent by e-mail to payroll and tax office accounts (NT-4). None in 2b. */
  emailOffices: boolean;
  /** The kind of record the message points at. */
  recordType: RecordType;
  /** The message tells the person about their own action too (the test push). Otherwise never (NT-2). */
  toSelf?: boolean;
  /**
   * Review 10 F-03 (decision 4): a reminder that is only worth something while it applies (the clock reminders). Its
   * push is never bundled (still held by the quiet period), and right before it is sent the reminder's module is asked
   * again whether it still applies; if not, the push is skipped (`reminderStillApplies`).
   */
  askAgainBeforeSending?: boolean;
  title: Text;
  /** The second line on the Info Board. */
  line: Text;
  /** The push text on a locked phone when `pushKind` is GENERIC. */
  generic?: Text;
  /**
   * DX-3: what the values of this message are, where the name of a value does not say it already
   * (`VALUE_KINDS`). A value every text uses must be known one way or the other; a test checks it.
   */
  values?: Readonly<Record<string, ValueKind>>;
}

/**
 * DX-3 (review 04, F-07): what a value in a message is, for a person's data export.
 * - `person`: the name of a person. The export shows other people by role and hotel, never by name.
 * - `text`: something a person wrote (a comment, a reason, a note, a description). Left out of the export.
 * - `record`: the record's own (its title, a date, a number, a hotel). Shown as it is.
 */
export type ValueKind = 'person' | 'text' | 'record';

/**
 * What a value is by its name, in every message. `name` and `summary` are not here on purpose: a name can
 * be a person's or a thing's, and a summary is whatever the module wrote, so each message that uses one
 * says which (`values`).
 */
export const VALUE_KINDS: Readonly<Record<string, ValueKind>> = {
  actor: 'person',
  person: 'person',
  comment: 'text',
  reason: 'text',
  note: 'text',
  description: 'text',
  text: 'text',
  title: 'record',
  record: 'record',
  label: 'record',
  target: 'record',
  outcome: 'record',
  kind: 'record',
  hotel: 'record',
  unit: 'record',
  due: 'record',
  date: 'record',
  days: 'record',
  hours: 'record',
  time: 'record',
  from: 'record',
  until: 'record',
  last: 'record',
  count: 'record',
  again: 'record',
  module: 'record',
  area: 'record',
  page: 'record',
  reference: 'record',
  errorReference: 'record',
  screenshot: 'record',
  nameEn: 'record',
  item: 'record',
  kept: 'record',
  since: 'record',
};

const both = (de: string, en: string): Text => ({ de, en });

export const EVENT_TYPES: readonly EventTypeDef[] = [
  // ── Tasks ─────────────────────────────────────────────────────────────────
  {
    key: 'tasks.task.assigned',
    group: 'tasks',
    module: 'tasks',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'Task',
    title: both('Neue Aufgabe: {title}', 'New task: {title}'),
    line: both('Von {actor}{due, select, none {} other { · fällig {due}}}', 'From {actor}{due, select, none {} other { · due {due}}}'),
  },
  {
    key: 'tasks.task.for-review',
    group: 'tasks',
    module: 'tasks',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'Task',
    title: both('Zur Prüfung: {title}', 'For your review: {title}'),
    line: both('{actor} hat die Aufgabe erledigt und wartet auf deine Prüfung.', '{actor} has done the task and waits for your review.'),
  },
  {
    // Review 04 (RC-8): a recurring task that cannot make its next task; to who manages tasks, once.
    key: 'tasks.series.waiting',
    group: 'tasks',
    module: 'tasks',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'TaskSeries',
    title: both('Wiederkehrende Aufgabe wartet: {title}', 'Recurring task is waiting: {title}'),
    line: both(
      '{reason, select, assignee {Die verantwortliche Person kann im Hotel keine Aufgaben mehr bearbeiten.} reviewer {Die prüfende Person kann im Hotel keine Aufgaben mehr bearbeiten.} other {Die Vorlage der Aufgabe ist deaktiviert.}} Es entstehen keine neuen Aufgaben, bis die Serie geändert wird.',
      '{reason, select, assignee {The responsible person can no longer work tasks in the hotel.} reviewer {The reviewer can no longer work tasks in the hotel.} other {The template of the task is deactivated.}} No new tasks are made until the series is changed.',
    ),
  },
  {
    key: 'tasks.task.returned',
    group: 'tasks',
    module: 'tasks',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'Task',
    title: both('Zurückgegeben: {title}', 'Returned: {title}'),
    line: both('{actor}: {comment}', '{actor}: {comment}'),
  },
  {
    key: 'tasks.task.cancelled',
    group: 'tasks',
    module: 'tasks',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'Task',
    title: both('Abgebrochen: {title}', 'Cancelled: {title}'),
    line: both('Von {actor}. Du musst sie nicht mehr erledigen.', 'By {actor}. You no longer need to do it.'),
  },
  {
    key: 'tasks.task.reopened',
    group: 'tasks',
    module: 'tasks',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'Task',
    title: both('Wieder geöffnet: {title}', 'Reopened: {title}'),
    line: both('Von {actor}: {reason}', 'By {actor}: {reason}'),
  },
  {
    key: 'tasks.task.due',
    group: 'tasks',
    module: 'tasks',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'Task',
    title: both('Fällig: {title}', 'Due: {title}'),
    line: both('Fällig {due}', 'Due {due}'),
  },
  {
    key: 'tasks.task.overdue',
    group: 'tasks',
    module: 'tasks',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'Task',
    title: both('Überfällig: {title}', 'Overdue: {title}'),
    line: both('Fällig war {due}. Das ist die letzte Erinnerung.', 'It was due {due}. This is the last reminder.'),
  },
  {
    // Slice 2e (TK-4): a compliance task, before its due day (the standard template).
    key: 'tasks.task.due-soon',
    group: 'tasks',
    module: 'tasks',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'Task',
    title: both('Bald fällig: {title}', 'Due soon: {title}'),
    line: both('Fällig {due}.', 'Due {due}.'),
  },
  {
    // Slice 2e (CL-5): to who made the task, once per failed item; the item's label, never more.
    key: 'tasks.checklist.failed',
    group: 'tasks',
    module: 'tasks',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'Task',
    title: both('Mangel: {item}', 'Defect: {item}'),
    line: both('In der Checkliste „{title}“, von {actor}.', 'In the checklist "{title}", by {actor}.'),
  },
  // ── Your account & security (mandatory) ───────────────────────────────────
  {
    key: 'account.rights.changed',
    group: 'account',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'User',
    title: both('Deine Zugriffsrechte wurden geändert', 'Your access rights have changed'),
    line: both('Geändert von {actor}.', 'Changed by {actor}.'),
    generic: both('Deine Zugriffsrechte wurden geändert', 'Your access rights have changed'),
  },
  {
    key: 'account.rights.sensitive-granted',
    group: 'account',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'User',
    title: both('Du darfst jetzt vertrauliche Daten sehen', 'You may now see confidential data'),
    line: both(
      'Erteilt von {actor}{until, select, none {} other {, bis {until}}}. Jeder Zugriff wird protokolliert.',
      'Granted by {actor}{until, select, none {} other {, until {until}}}. Every access is logged.',
    ),
    generic: both('Deine Zugriffsrechte wurden geändert', 'Your access rights have changed'),
  },
  {
    // RE-5 (review 05 fixes): a sensitive right given for a time ends soon; to the holder and who gave it.
    key: 'account.rights.sensitive-ending',
    group: 'account',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'User',
    title: both('Ein vertrauliches Recht endet bald', 'A confidential right ends soon'),
    line: both('Das Recht „{right}“ endet am {until}.', 'The right "{right}" ends on {until}.'),
    generic: both('Ein Zugriffsrecht endet bald', 'An access right ends soon'),
    // The right's key; the last day it runs.
    values: { right: 'record', until: 'record' },
  },
  {
    // Review 05, F-38: a push address that has not worked for a day was taken out.
    key: 'account.push.device-removed',
    group: 'account',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'User',
    title: both('Ein Gerät bekommt keine Push-Mitteilungen mehr', 'A device no longer gets push messages'),
    line: both(
      'Die Zustellung klappte einen Tag lang nicht. Öffne das Portal auf dem Gerät, um Push wieder einzuschalten.',
      'Delivery failed for a day. Open the portal on that device to switch push on again.',
    ),
    generic: both('Hinweis zu deinem Konto', 'A notice about your account'),
  },
  {
    key: 'account.sessions.ended',
    group: 'account',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'User',
    title: both('Du wurdest auf allen Geräten abgemeldet', 'You were signed out on all devices'),
    line: both(
      'Von {actor}. Wenn du das nicht erwartet hast, melde dich bei der Systemverwaltung.',
      'By {actor}. If you did not expect this, contact system administration.',
    ),
    generic: both('Hinweis zu deinem Konto', 'A notice about your account'),
  },
  {
    key: 'account.support.started',
    group: 'account',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'User',
    title: both('Support-Zugang für {unit}', 'Support access for {unit}'),
    line: both('Von {from} bis {until}, erteilt von {actor}.', 'From {from} until {until}, granted by {actor}.'),
    generic: both('Hinweis zu deinem Konto', 'A notice about your account'),
  },
  {
    key: 'account.support.ended',
    group: 'account',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'User',
    title: both('Support-Zugang für {unit} beendet', 'Support access for {unit} ended'),
    line: both(
      '{actor, select, none {Die Zeit ist abgelaufen.} other {Beendet von {actor}.}}',
      '{actor, select, none {The time is over.} other {Ended by {actor}.}}',
    ),
    generic: both('Hinweis zu deinem Konto', 'A notice about your account'),
  },
  {
    // Slice 2c (UP-5): the record the upload was for; the person who uploaded it may see it.
    key: 'files.upload.infected',
    group: 'account',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'Task',
    title: both('Datei entfernt: Virus gefunden in „{name}“', 'File removed: virus found in "{name}"'),
    line: both(
      '{kept, select, yes {Diese Version wurde gelöscht; die Datei zeigt wieder ihre letzte geprüfte Version.} other {Die Datei wurde gelöscht und ist nirgends mehr zu sehen.}} Prüfe das Gerät, von dem sie kam.',
      '{kept, select, yes {This version was deleted; the file shows its last checked version again.} other {The file was deleted and is nowhere to be seen.}} Check the device it came from.',
    ),
    generic: both('Hinweis zu deinem Upload', 'A notice about your upload'),
    // The file's name.
    values: { name: 'record' },
  },
  {
    // Review 04 (SC-2): files that wait for the virus check; to system administration, once per outage.
    key: 'files.scan.waiting',
    group: 'system',
    module: 'admin',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'InterfaceConnection',
    title: both(
      '{count, plural, one {# Datei wartet} other {# Dateien warten}} auf die Virenprüfung',
      '{count, plural, one {# file is} other {# files are}} waiting for the virus check',
    ),
    line: both(
      'Seit {since} Uhr, länger als {hours} Stunden. Bis zur Prüfung lassen sie sich nicht öffnen. Einzelheiten unter Schnittstellen › Virenprüfung.',
      'Since {since}, longer than {hours} hours. Until the check they cannot be opened. Details under Interfaces › Virus check.',
    ),
  },
  // ── Files (slice 2c, VD-2): validity dates ─────────────────────────────────
  {
    key: 'files.validity.expiring',
    group: 'files',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'File',
    title: both('Läuft bald ab: {title}', 'Expiring soon: {title}'),
    line: both(
      '{days, select, 0 {Heute ist der letzte Tag (gültig bis {date}).} 1 {Gültig nur noch bis morgen, {date}.} other {Gültig bis {date}.}} Lade eine neue Version hoch.',
      '{days, select, 0 {Today is the last day (valid until {date}).} 1 {Valid only until tomorrow, {date}.} other {Valid until {date}.}} Upload a new version.',
    ),
  },
  {
    key: 'files.validity.expired',
    group: 'files',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'File',
    title: both('Abgelaufen: {title}', 'Expired: {title}'),
    line: both('Gültig war es bis {date}. Lade eine neue Version hoch.', 'It was valid until {date}. Upload a new version.'),
  },
  // ── Comments (slice 2d, CM-5): a mention; never the comment's text ─────────
  {
    key: 'comments.comment.mentioned',
    group: 'comments',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'Task',
    title: both('{actor} hat dich erwähnt', '{actor} mentioned you'),
    line: both('Kommentar zu {record}', 'Comment on {record}'),
    generic: both('Du wurdest erwähnt', 'You were mentioned'),
  },
  // ── Read and understood (slice 2d, AK-2, AK-4): cannot be switched off ─────
  {
    key: 'acknowledgments.requested',
    group: 'acknowledgments',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'File',
    title: both('Bitte bestätigen: {title}', 'Please confirm: {title}'),
    line: both(
      'Gelesen und verstanden{due, select, none {} other {, bis {due}}}. Unter „Offene Aktionen“ auf der Startseite.',
      'Read and understood{due, select, none {} other {, by {due}}}. Under "Open actions" on Home.',
    ),
    generic: both('Ein Dokument wartet auf deine Bestätigung', 'A document waits for your confirmation'),
  },
  {
    // Review 07, F-06 (decision 5): a new version of an internal or disciplinary personnel document cancelled
    // the requests made for the old one; whoever made them asks again whom they choose.
    key: 'acknowledgments.version-replaced',
    group: 'acknowledgments',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'File',
    title: both('Neue Fassung: {title}', 'New version: {title}'),
    line: both(
      'Deine Bitten um „Gelesen und verstanden“ galten der alten Fassung und sind beendet. Bitte frage erneut, wen du möchtest.',
      'Your requests for "read and understood" were for the old version and have ended. Ask again whom you choose.',
    ),
    generic: both('Eine neue Fassung ersetzt deine Bitte um Bestätigung', 'A new version replaced your request for confirmation'),
  },
  {
    key: 'acknowledgments.due',
    group: 'acknowledgments',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'Acknowledgment',
    title: both('Erinnerung: {title} bestätigen', 'Reminder: confirm {title}'),
    line: both('Frist {due}.', 'Deadline {due}.'),
    generic: both('Ein Dokument wartet auf deine Bestätigung', 'A document waits for your confirmation'),
  },
  {
    key: 'acknowledgments.missed',
    group: 'acknowledgments',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'Acknowledgment',
    title: both('Nicht bestätigt: {title}', 'Not confirmed: {title}'),
    line: both('{person} hat bis zur Frist am {due} nicht bestätigt.', '{person} did not confirm by the deadline of {due}.'),
    generic: both('Eine Bestätigung fehlt', 'A confirmation is missing'),
  },
  // ── Exports (slice 2d, EX-4) ──────────────────────────────────────────────
  {
    key: 'exports.export.ready',
    group: 'files',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'ExportJob',
    title: both('Export fertig: {name}', 'Export ready: {name}'),
    line: both('Herunterladen bis {date}.', 'Download until {date}.'),
    values: { name: 'record' },
  },
  {
    key: 'exports.export.failed',
    group: 'files',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'ExportJob',
    title: both('Export fehlgeschlagen: {name}', 'Export failed: {name}'),
    line: both('Bitte starten Sie ihn noch einmal.', 'Please start it again.'),
    values: { name: 'record' },
  },
  // ── Security alerts (holders of admin.sessions_manage) ────────────────────
  {
    key: 'security.sign-in.suspicious',
    group: 'security',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'User',
    title: both('Auffällige Anmeldung: {name}', 'Suspicious sign-in: {name}'),
    line: both('Prüfe die Sitzungen und Geräte des Kontos.', "Check the account's sessions and devices."),
    generic: both('Auffällige Anmeldung', 'Suspicious sign-in'),
    // The account the sign-in was on.
    values: { name: 'person' },
  },
  // ── Master data (a hotel's local value reviewed by Central) ───────────────
  {
    key: 'masterdata.value.reviewed',
    group: 'masterdata',
    module: 'admin',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'MasterValue',
    title: both('Lokaler Wert geprüft: {label}', 'Local value reviewed: {label}'),
    line: both(
      '{outcome, select, MERGE {Zusammengeführt mit „{target}“} KEEP_LOCAL {Als lokaler Wert bestätigt} other {Als zentraler Wert übernommen}} · {note}',
      '{outcome, select, MERGE {Merged into "{target}"} KEEP_LOCAL {Confirmed as a local value} other {Adopted as a central value}} · {note}',
    ),
  },
  // ── Employees (build step 3) ───────────────────────────────────────────────
  {
    key: 'hr.employee.own-change',
    group: 'employees',
    module: 'hr',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'Employee',
    title: both('{name} hat eigene Daten geändert', '{name} changed their own data'),
    line: both(
      'Geändert: {fields}.{bank, select, yes { Die neue Bankverbindung geht in die nächste Abrechnung.} replaced { Die neue Bankverbindung geht in die nächste Abrechnung und ersetzt eine von der Verwaltung geplante Änderung.} other {}}',
      'Changed: {fields}.{bank, select, yes { The new bank details go into the next payroll.} replaced { The new bank details go into the next payroll and replace a change the office had planned.} other {}}',
    ),
    generic: both('Eine Person hat eigene Daten geändert', 'Someone changed their own data'),
    // Who changed it; which fields (phone, address, bank).
    values: { name: 'person', fields: 'record', bank: 'record' },
  },
  {
    // Review 07, F-20 (review 06 decision 8): an office entry of bank details planned for a day was replaced by
    // another office entry with the same start; whoever entered the first is told.
    key: 'hr.employee.bank-replaced',
    group: 'employees',
    module: 'hr',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'Employee',
    title: both('Bankverbindung von {name}: deine Änderung ersetzt', "{name}'s bank details: your change was replaced"),
    line: both(
      'Die Änderung ab {day}, die du eingetragen hast, wurde durch eine neuere mit demselben Datum ersetzt.',
      'The change from {day} you entered was replaced by a newer one with the same day.',
    ),
    generic: both('Eine geplante Änderung der Bankverbindung wurde ersetzt', 'A planned bank change was replaced'),
    // The person whose bank details they are; the day the replaced entry was to start.
    values: { name: 'person', day: 'record' },
  },
  {
    // PF-5: the payroll office filed a certificate in a person's personnel file.
    key: 'hr.personnel.certificate',
    group: 'employees',
    module: 'hr',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'Employee',
    title: both('Neue Bescheinigung vom Lohnbüro', 'New certificate from the payroll office'),
    line: both('In der Personalakte von {name}.', "In {name}'s personnel file."),
    generic: both('Eine neue Bescheinigung liegt in einer Personalakte', 'A new certificate is in a personnel file'),
    // The person whose file it is.
    values: { name: 'person' },
  },
  {
    // Review 06, F-01 (decision 2; fixes decision 3): a department head was set by someone who may not give
    // the head's profiles; the hotel's rights admins give them on the rights page.
    key: 'hr.department.head-profiles',
    group: 'employees',
    module: 'hr',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'User',
    title: both('Abteilungsleitung: Rechte fehlen noch', 'Department head: access still missing'),
    line: both(
      '{name} leitet jetzt eine Abteilung. Die Profile Abteilungsleitung und Mitarbeitende warten auf die Rechteverwaltung.',
      '{name} now heads a department. The department head and employee profiles wait for rights management.',
    ),
    generic: both('Eine Abteilungsleitung wartet auf ihre Rechte', 'A department head is waiting for access'),
    // The new head.
    values: { name: 'person' },
  },
  {
    // ON-3: a person's onboarding waits only for the salary, which Central enters.
    key: 'hr.onboarding.salary-missing',
    group: 'employees',
    module: 'hr',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'Employee',
    title: both('Gehalt für {name} fehlt', 'Salary missing for {name}'),
    line: both('Das Onboarding wartet nur noch auf das Gehalt.', 'Onboarding waits only for the salary.'),
    generic: both('Ein Onboarding wartet auf das Gehalt', 'An onboarding waits for the salary'),
    // The person whose onboarding it is.
    values: { name: 'person' },
  },
  {
    // OF-2: before an exit, something is still open.
    key: 'hr.offboarding.alert',
    group: 'employees',
    module: 'hr',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'Employee',
    title: both('Austritt von {name}: noch offen', 'Exit of {name}: still open'),
    line: both(
      'Austritt am {date}. {count, plural, one {# Punkt ist} other {# Punkte sind}} noch offen.',
      'Exit on {date}. {count, plural, one {# item is} other {# items are}} still open.',
    ),
    generic: both('Bei einem Austritt ist noch etwas offen', 'Something is still open for an exit'),
    // The person leaving; the exit day; how many checks are open.
    values: { name: 'person', date: 'record', count: 'record' },
  },
  {
    // RS-2: a return summary not yet confirmed, once.
    key: 'platform.return-summary.reminder',
    group: 'employees',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'ReturnSummary',
    title: both('Ihre Rückkehr-Übersicht wartet', 'Your return summary is waiting'),
    line: both(
      'Bitte lesen und bestätigen Sie, was während Ihrer Abwesenheit geschah.',
      'Please read and confirm what happened while you were away.',
    ),
    generic: both('Eine Rückkehr-Übersicht wartet', 'A return summary is waiting'),
  },
  // ── Retention (slice 2f, RT-4) ─────────────────────────────────────────────
  {
    key: 'retention.due',
    group: 'system',
    module: 'admin',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'RetentionCandidate',
    title: both(
      '{count, plural, one {# Datensatz hat} other {# Datensätze haben}} das Ende der Aufbewahrung erreicht',
      '{count, plural, one {# record has} other {# records have}} reached the end of retention',
    ),
    line: both(
      'Nichts wird ohne Ihre Bestätigung gelöscht. Die Liste steht unter „Aufbewahrung“.',
      'Nothing is deleted without your confirmation. The list is under "Retention".',
    ),
  },
  // ── Approvals (slice 2e, AP-5; mandatory) ─────────────────────────────────
  {
    key: 'approvals.requested',
    group: 'approvals',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'ApprovalRequest',
    title: both('Wartet auf Ihre Entscheidung: {summary}', 'Waiting for your decision: {summary}'),
    line: both(
      '{kind, select, localValue {Neuer lokaler Wert von {hotel}} timeCorrection {Zeitkorrektur in {hotel}} other {Eine Anfrage}}, von {actor}.',
      '{kind, select, localValue {A new local value from {hotel}} timeCorrection {Time correction in {hotel}} other {A request}}, by {actor}.',
    ),
    // A local list value's name, or (step 6 part 3) a time correction's person and day: a person's name, so treated as one.
    values: { summary: 'person' },
  },
  // ── Privacy (slice 2g, DP-2, DP-4; the group "System", which cannot be switched off) ──────────
  {
    key: 'privacy.request.received',
    group: 'system',
    module: 'admin',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'DataAccessRequest',
    title: both('{name} fragt nach den eigenen Daten', '{name} asks for their data'),
    line: both(
      'Antwort bis {date}. Der Datenexport steht unter Nutzer & Rechte.',
      'Answer by {date}. The data export is under Users & rights.',
    ),
    generic: both('Eine Anfrage nach Daten ist eingegangen', 'A request for data has come in'),
    // Who asked.
    values: { name: 'person' },
  },
  {
    key: 'privacy.request.answered',
    group: 'system',
    module: 'admin',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'DataAccessRequest',
    title: both('Deine Anfrage nach deinen Daten ist beantwortet', 'Your request for your data is answered'),
    line: both(
      'Die zentrale Verwaltung hat dir deine Daten am {date} übergeben.',
      'The central administration handed your data to you on {date}.',
    ),
  },
  // ── Report a problem (slice 2g, RP-5; to system administration) ──────────────────────────
  {
    key: 'problems.report.received',
    group: 'system',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'ProblemReport',
    title: both('Problem gemeldet ({reference}): {area}', 'Problem reported ({reference}): {area}'),
    line: both(
      '{name} auf {page}, Fehlerreferenz {errorReference}{screenshot, select, yes {, mit Bildschirmfoto} other {}}: „{description}“',
      '{name} on {page}, error reference {errorReference}{screenshot, select, yes {, with a screenshot} other {}}: "{description}"',
    ),
    generic: both('Ein Problem wurde gemeldet', 'A problem was reported'),
    // Who reported it.
    values: { name: 'person' },
  },
  {
    key: 'problems.report.replied',
    group: 'system',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'ProblemReport',
    title: both('Antwort auf deine Meldung {reference}', 'Reply to your report {reference}'),
    line: both('{text}', '{text}'),
  },
  // ── Errors (slice 2h, ER-6; to system administration) ──────────────────────────────────────
  {
    key: 'errors.group.new',
    group: 'system',
    module: 'admin',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'ErrorGroup',
    title: both(
      '{again, select, yes {Fehler wieder aufgetreten} other {Neuer Fehler}}: {title}',
      '{again, select, yes {Error occurred again} other {New error}}: {title}',
    ),
    line: both(
      '{module} · Referenz {reference}. Details unter Systemstatus.',
      '{module} · reference {reference}. Details under System status.',
    ),
    generic: both('Im Portal ist ein Fehler aufgetreten', 'An error occurred in the portal'),
  },
  // ── Interfaces (slice 2h, IF-4; an outage and its end, once each) ───────────────────────────
  {
    key: 'interfaces.outage',
    group: 'system',
    module: 'admin',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'InterfaceConnection',
    title: both('{name} antwortet nicht', '{nameEn} does not answer'),
    line: both(
      'Seit {time} Uhr schlagen die Prüfungen fehl. Alle Seiten bleiben nutzbar. Einzelheiten unter Schnittstellen.',
      'The checks have failed since {time}. Every page stays usable. Details under Interfaces.',
    ),
    values: { name: 'record' },
  },
  {
    key: 'interfaces.restored',
    group: 'system',
    module: 'admin',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'InterfaceConnection',
    title: both('Verbindung wiederhergestellt: {name}', 'Connection restored: {nameEn}'),
    line: both('Wieder erreichbar seit {time} Uhr.', 'Reachable again since {time}.'),
    values: { name: 'record' },
  },
  // ── Backups and restore tests (slice 2h, BK-3, BK-5; to system administration) ─────────────
  {
    key: 'backups.failed',
    group: 'system',
    module: 'admin',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'BackupRun',
    title: both(
      '{kind, select, DATABASE {Datenbanksicherung} other {Dokumentensicherung}} fehlgeschlagen',
      '{kind, select, DATABASE {Database backup} other {Document backup}} failed',
    ),
    line: both(
      'Die Sicherung vom {time} ist fehlgeschlagen. {last, select, none {Eine gültige Sicherung ist noch nicht gemeldet.} other {Letzte gültige Sicherung: {last}.}} Einzelheiten unter Systemstatus.',
      'The backup of {time} failed. {last, select, none {No valid backup has been reported yet.} other {Last valid backup: {last}.}} Details under System status.',
    ),
  },
  {
    key: 'backups.overdue',
    group: 'system',
    module: 'admin',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'BackupRun',
    title: both(
      '{kind, select, DATABASE {Datenbanksicherung} other {Dokumentensicherung}} überfällig',
      '{kind, select, DATABASE {Database backup} other {Document backup}} overdue',
    ),
    line: both(
      'Seit mehr als {hours} Stunden ist keine erfolgreiche Sicherung gemeldet. {last, select, none {Eine gültige Sicherung gibt es noch nicht.} other {Letzte gültige Sicherung: {last}.}}',
      'No successful backup has been reported for more than {hours} hours. {last, select, none {There is no valid backup yet.} other {Last valid backup: {last}.}}',
    ),
  },
  {
    key: 'backups.restore-test',
    group: 'system',
    module: 'admin',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'RestoreTest',
    // BK-7: `due` = failed for a test recorded as failed (told at once).
    title: both(
      '{due, select, yes {Wiederherstellungstest fällig} failed {Wiederherstellungstest nicht bestanden} other {Wiederherstellungstest steht an}}',
      '{due, select, yes {Restore test due} failed {Restore test failed} other {Restore test coming up}}',
    ),
    line: both(
      '{due, select, failed {Der Test vom {date} wurde nicht bestanden: die Sicherungen sind möglicherweise nicht verwendbar. Ursache klären und einen neuen Test unter Systemstatus erfassen.} other {{last, select, none {Bisher ist kein Test erfasst.} other {Der letzte Test war am {last}.}} Bitte bis {date} einplanen und unter Systemstatus erfassen.}}',
      '{due, select, failed {The test of {date} failed: the backups may not be usable. Find the cause and record a new test on System status.} other {{last, select, none {No test has been recorded so far.} other {The last test was on {last}.}} Please plan it by {date} and record it on System status.}}',
    ),
  },
  // ── Processor register (slice 2h, PR-5) ───────────────────────────────────────────────────
  {
    key: 'processors.review',
    group: 'system',
    module: 'admin',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'Processor',
    title: both('Prüfung fällig: {name}', 'Review due: {name}'),
    line: both(
      'Die nächste Prüfung dieses Dienstes war für den {date} vorgesehen. Vertrag und Datenschutzinformation ansehen, dann den nächsten Termin setzen.',
      'The next review of this service was set for {date}. Look at the agreement and the privacy information, then set the next day.',
    ),
    values: { name: 'record' },
  },
  // ── Roster (build step 5, part 2; flow 01, R-11 to R-13): publication and confirmation ──
  {
    key: 'roster.week.published',
    group: 'roster',
    module: 'roster',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'RosterWeek',
    title: both('Dienstplan KW {week} veröffentlicht', 'Roster for week {week} published'),
    line: both('{from} bis {to}. Deine Schichten stehen unter „Dienstplan“.', '{from} to {to}. Your shifts are under "Roster".'),
    values: { week: 'record', from: 'record', to: 'record' },
  },
  {
    // A change of day, start or end, an added or a removed shift: confirm by the deadline (R-9, R-10).
    key: 'roster.shift.changed',
    group: 'acknowledgments',
    module: 'roster',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'ShiftChange',
    title: both(
      '{kind, select, removed {Deine Schicht am {day} entfällt} added {Neue Schicht am {day}: {times}} other {Deine Schicht am {day} wurde geändert: {times}}}',
      '{kind, select, removed {Your shift on {day} is cancelled} added {New shift on {day}: {times}} other {Your shift on {day} changed: {times}}}',
    ),
    line: both('Bitte bestätige bis {deadline}.', 'Please confirm by {deadline}.'),
    generic: both('Eine Schichtänderung wartet auf deine Bestätigung', 'A shift change waits for your confirmation'),
    values: { day: 'record', kind: 'record', times: 'record', deadline: 'record' },
  },
  {
    // Place, model, department, home office or note alone: information, no confirmation (R-9).
    key: 'roster.shift.changed-info',
    group: 'roster',
    module: 'roster',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'ShiftChange',
    title: both('Deine Schicht am {day} wurde angepasst', 'Your shift on {day} was adjusted'),
    line: both(
      'Ort oder Angaben geändert; Zeiten unverändert. Keine Bestätigung nötig.',
      'Place or details changed; times unchanged. No confirmation needed.',
    ),
    values: { day: 'record' },
  },
  {
    // Review 08, F-04 (decision 4): information about a shift whose earlier change still waits for confirmation.
    key: 'roster.shift.changed-info-open',
    group: 'acknowledgments',
    module: 'roster',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'ShiftChange',
    title: both('Deine Schicht am {day} wurde angepasst', 'Your shift on {day} was adjusted'),
    line: both(
      'Ort oder Angaben geändert. Die frühere Änderung dieser Schicht wartet noch auf deine Bestätigung.',
      'Place or details changed. The earlier change of this shift still waits for your confirmation.',
    ),
    values: { day: 'record' },
  },
  {
    // Review 09, F-03 (decision 4): a change of day, start or end, an addition or a removal published after the shift
    // has started: it asks nothing (R-10) and replaces an earlier confirmation of the shift.
    key: 'roster.shift.changed-started',
    group: 'roster',
    module: 'roster',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'ShiftChange',
    title: both('Deine Schicht am {day} wurde nach Beginn geändert', 'Your shift on {day} was changed after it began'),
    line: both(
      '{kind, select, removed {Die Schicht entfällt.} other {Jetzt: {times}.}} Keine Bestätigung nötig.',
      '{kind, select, removed {The shift is cancelled.} other {Now: {times}.}} No confirmation needed.',
    ),
    values: { day: 'record', kind: 'record', times: 'record' },
  },
  {
    key: 'roster.ack.reminder',
    group: 'acknowledgments',
    module: 'roster',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'ShiftChange',
    title: both('Erinnerung: Schichtänderung am {day} bestätigen', 'Reminder: confirm your shift change on {day}'),
    line: both('Frist {deadline}.', 'Deadline {deadline}.'),
    generic: both('Eine Schichtänderung wartet auf deine Bestätigung', 'A shift change waits for your confirmation'),
    values: { day: 'record', deadline: 'record' },
  },
  {
    // To the roster admins (R-11, ADM-06).
    key: 'roster.ack.expired',
    group: 'roster',
    module: 'roster',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'ShiftChange',
    title: both('Nicht bestätigt: Schicht am {day}', 'Not confirmed: shift on {day}'),
    line: both(
      '{person} hat die Änderung bis zur Frist am {deadline} nicht bestätigt.',
      '{person} did not confirm the change by the deadline of {deadline}.',
    ),
    generic: both('Eine Schichtänderung ist nicht bestätigt', 'A shift change is not confirmed'),
    values: { day: 'record', deadline: 'record' },
  },
  {
    // To the roster admins, after the deadline (R-12).
    key: 'roster.ack.late',
    group: 'roster',
    module: 'roster',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'ShiftChange',
    title: both('Nach Frist bestätigt: Schicht am {day}', 'Confirmed after the deadline: shift on {day}'),
    line: both('{person} hat die Änderung nach der Frist bestätigt.', '{person} confirmed the change after the deadline.'),
    generic: both('Eine Schichtänderung wurde nach der Frist bestätigt', 'A shift change was confirmed after the deadline'),
    values: { day: 'record' },
  },
  {
    // Part 3 (R-17): a department head's comment on the draft, to the roster admins.
    key: 'roster.draft.comment',
    group: 'roster',
    module: 'roster',
    breaksQuietHours: false,
    pushKind: 'GENERIC',
    emailOffices: false,
    recordType: 'RosterWeek',
    title: both('Kommentar zum Entwurf KW {week}', 'Comment on the draft of week {week}'),
    line: both('{actor} hat den Entwurf für {department} kommentiert.', '{actor} commented on the draft for {department}.'),
    generic: both('Ein Kommentar zum Dienstplan-Entwurf', 'A comment on the roster draft'),
    values: { week: 'record', department: 'record' },
  },
  // ── Time clock (build step 6, part 2; T-16, T-17) ─────────────────────────
  {
    // To the person: a planned start passed without a clock-in (TIME-25). Skipped when they clocked meanwhile.
    key: 'time.clock.missing-start',
    group: 'time',
    module: 'time',
    breaksQuietHours: false,
    askAgainBeforeSending: true,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'Shift',
    title: both('Dein Dienst hat um {time} begonnen', 'Your shift began at {time}'),
    line: both(
      '{where, select, home {Bitte im Home-Office einstempeln.} other {Bitte am Rezeptionsgerät einstempeln.}}',
      '{where, select, home {Please clock in for home office.} other {Please clock in at the reception phone.}}',
    ),
    values: { time: 'record', where: 'record' },
  },
  {
    // To the person: a planned end passed and the session is still open (TIME-25).
    key: 'time.clock.missing-end',
    group: 'time',
    module: 'time',
    breaksQuietHours: false,
    askAgainBeforeSending: true,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'Shift',
    title: both('Noch eingestempelt: Dienstende {time}', 'Still clocked in: shift ended {time}'),
    line: both(
      '{where, select, home {Bitte das Home-Office beenden.} other {Bitte am Rezeptionsgerät ausstempeln.}}',
      '{where, select, home {Please end your home office.} other {Please clock out at the reception phone.}}',
    ),
    values: { time: 'record', where: 'record' },
  },
  {
    // To the person: a session open longer than the limit was closed by the portal (decision 6, T-17).
    key: 'time.session.auto-closed',
    group: 'time',
    module: 'time',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'TimeRecord',
    title: both('Dein Dienst vom {date} wurde um {time} automatisch beendet', 'Your shift of {date} was ended at {time} by the portal'),
    line: both('Stimmt die Zeit nicht, melde dich bei der Hotelleitung.', 'If the time is wrong, please tell the hotel management.'),
    values: { date: 'record', time: 'record' },
  },
  {
    // Step 6 part 3 (T-34, T-35): to the person: the portal set a time (a forgotten pause end, a session it closed, a
    // late clock-out); they complete it with the right time and a reason.
    key: 'time.correction.complete',
    group: 'time',
    module: 'time',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'CorrectionRequest',
    title: both(
      'Bitte {target, select, PAUSE_END {Pausenende} other {Dienstende}} vom {date} nachtragen',
      'Please add the {target, select, PAUSE_END {pause end} other {work end}} of {date}',
    ),
    line: both(
      'Das Portal hat die Zeit gesetzt. Trage die richtige Zeit mit einem Grund nach.',
      'The portal set the time. Add the right time with a reason.',
    ),
    values: { target: 'record', date: 'record' },
  },
  {
    // Step 6 part 3 (T-20, T-22): to the person: their correction was decided; "zählt −1 MAX-Punkt" where it counts.
    key: 'time.correction.decided',
    group: 'time',
    module: 'time',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'CorrectionRequest',
    title: both(
      'Deine Korrektur vom {date} wurde {outcome, select, REJECT {abgelehnt} other {genehmigt}}',
      'Your correction of {date} was {outcome, select, REJECT {rejected} other {approved}}',
    ),
    line: both(
      '{outcome, select, REJECT {Grund: {reason}} other {{max, select, yes {Zählt −1 MAX-Punkt.} other {Die Zeit ist geändert.}}}}',
      '{outcome, select, REJECT {Reason: {reason}} other {{max, select, yes {Counts −1 MAX point.} other {The time is changed.}}}}',
    ),
    values: { date: 'record', outcome: 'record', reason: 'text', max: 'record' },
  },
  {
    // Step 6 part 3 (T-24): to the person: the management changed their record directly.
    key: 'time.record.changed',
    group: 'time',
    module: 'time',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'TimeRecord',
    title: both('Die Hotelleitung hat deine Zeit vom {date} geändert', 'The management changed your time of {date}'),
    line: both('Grund: {reason}', 'Reason: {reason}'),
    values: { date: 'record', reason: 'text' },
  },
  {
    // To whoever manages the hotel's reception phones: too many wrong PINs paused the pad (review 10 F-01, D-1).
    key: 'time.kiosk.pin-paused',
    group: 'time',
    module: 'time',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'KioskDevice',
    title: both('Rezeptionsgerät „{phone}“ pausiert', 'Reception phone "{phone}" paused'),
    line: both(
      '{failures} falsche PINs kurz hintereinander. Bitte prüfen, wer am Gerät ist.',
      '{failures} wrong PINs in a short time. Please check who is at the phone.',
    ),
    values: { phone: 'record', failures: 'record' },
  },
  // ── System ────────────────────────────────────────────────────────────────
  {
    key: 'system.push.test',
    group: 'system',
    module: 'platform',
    breaksQuietHours: false,
    pushKind: 'FULL',
    emailOffices: false,
    recordType: 'User',
    toSelf: true,
    title: both('Test-Push von Elisapart', 'Test push from Elisapart'),
    line: both('Wenn du das liest, kommen Nachrichten an.', 'If you read this, messages arrive.'),
  },
];

export const eventType = (key: string): EventTypeDef | undefined => EVENT_TYPES.find((event) => event.key === key);

export type EventKey = (typeof EVENT_TYPES)[number]['key'];

/**
 * Fills a text with its values. `{name}` is replaced by the value; `{name, select, a {…} other {…}}`
 * picks a branch by the value (`none` stands for an empty value). Values are plain text.
 */
export function fill(template: string, params: Record<string, unknown>): string {
  let out = '';
  let i = 0;
  while (i < template.length) {
    const open = template.indexOf('{', i);
    if (open < 0) {
      out += template.slice(i);
      break;
    }
    out += template.slice(i, open);
    // Find the matching close brace.
    let depth = 0;
    let close = open;
    for (; close < template.length; close += 1) {
      if (template[close] === '{') depth += 1;
      if (template[close] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    const inner = template.slice(open + 1, close);
    const comma = inner.indexOf(',');
    if (comma < 0) {
      const value = params[inner.trim()];
      out += value === undefined || value === null ? '' : String(value);
    } else {
      const name = inner.slice(0, comma).trim();
      const raw = params[name];
      const value = raw === undefined || raw === null || raw === '' ? 'none' : String(raw);
      const branches = inner.slice(inner.indexOf(',', comma + 1) + 1);
      const options = new Map<string, string>();
      let j = 0;
      while (j < branches.length) {
        const start = branches.indexOf('{', j);
        if (start < 0) break;
        const label = branches.slice(j, start).trim();
        let d = 0;
        let end = start;
        for (; end < branches.length; end += 1) {
          if (branches[end] === '{') d += 1;
          if (branches[end] === '}') {
            d -= 1;
            if (d === 0) break;
          }
        }
        options.set(label, branches.slice(start + 1, end));
        j = end + 1;
      }
      out += fill(options.get(value) ?? options.get('other') ?? '', params);
    }
    i = close + 1;
  }
  return out;
}

/** The names of the values a text uses, also those inside the branches of a choice. */
export function valuesIn(template: string): string[] {
  const names = new Set<string>();
  let i = 0;
  while (i < template.length) {
    const open = template.indexOf('{', i);
    if (open < 0) break;
    let depth = 0;
    let close = open;
    for (; close < template.length; close += 1) {
      if (template[close] === '{') depth += 1;
      if (template[close] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    const inner = template.slice(open + 1, close);
    const comma = inner.indexOf(',');
    if (comma < 0) names.add(inner.trim());
    else {
      names.add(inner.slice(0, comma).trim());
      // The branches: "label {text} label {text}"; the values are in the texts.
      const branches = inner.slice(inner.indexOf(',', comma + 1) + 1);
      let j = 0;
      while (j < branches.length) {
        const start = branches.indexOf('{', j);
        if (start < 0) break;
        let d = 0;
        let end = start;
        for (; end < branches.length; end += 1) {
          if (branches[end] === '{') d += 1;
          if (branches[end] === '}') {
            d -= 1;
            if (d === 0) break;
          }
        }
        for (const name of valuesIn(branches.slice(start + 1, end))) names.add(name);
        j = end + 1;
      }
    }
    i = close + 1;
  }
  return [...names];
}

/** DX-3: what a value of a message is; undefined for a value nobody declared (the export then leaves it out). */
export const valueKind = (event: EventTypeDef, name: string): ValueKind | undefined => event.values?.[name] ?? VALUE_KINDS[name];

/**
 * DX-3 (review 04, F-07): a message as a person's data export shows it. Who acted is given as role and
 * hotel (`actor`, worked out by the caller from the account that acted); any other person as "another
 * person"; what someone wrote is left out and says so. A value nobody declared is treated as someone's
 * text: left out.
 */
export function renderForExport(
  key: string,
  params: Record<string, unknown>,
  locale: string,
  words: { actor: string; anotherPerson: string; leftOut: string },
): { title: string; line: string } {
  const event = eventType(key);
  if (!event) return { title: key, line: '' };
  const lang: Locale = languageIn(event.title, locale);
  const shown: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(params)) {
    const kind = valueKind(event, name);
    if (kind === 'record') shown[name] = value;
    else if (value === undefined || value === null || value === '') shown[name] = value;
    else if (kind === 'person') shown[name] = name === 'actor' ? words.actor : words.anotherPerson;
    else shown[name] = words.leftOut;
  }
  return { title: fill(event.title[lang], shown), line: fill(event.line[lang], shown) };
}

export interface RenderedNotification {
  title: string;
  line: string;
  /** What a push shows on a locked phone. */
  push: string;
}

export function renderNotification(key: string, params: Record<string, unknown>, locale: string): RenderedNotification {
  const event = eventType(key);
  if (!event) return { title: key, line: '', push: key };
  const lang: Locale = languageIn(event.title, locale);
  // Review 06, F-17: a value `right` that is a key of the catalogue is shown by its name in the language.
  const right =
    typeof params.right === 'string' ? PERMISSION_NAMES[lang === 'en' ? 'en' : 'de'][permissionTextKey(params.right)] : undefined;
  const shown = right ? { ...params, right } : params;
  const title = fill(event.title[lang], shown);
  return {
    title,
    line: fill(event.line[lang], shown),
    push: event.pushKind === 'GENERIC' ? (event.generic?.[lang] ?? title) : title,
  };
}
