// The data export for a person (slice 2g part 2; SA-24; HR-22; rules DX-1 to DX-6, decisions D-5 to
// D-7). The Super Admin asks; the answer is an export job of kind `person` at once (202), made by the
// worker on the queue of slice 2d. It reads the person's rows directly, as the system, for this one
// person only (explicit yes of 30 Nov 2026: some of them, such as sessions and devices, are readable by
// the person alone). Other people appear by role and hotel only, their texts are left out (D-6). The
// result is one ZIP: a workbook (or a CSV per part), the person's own uploaded files, and a read-me.
// Only the Super Admin who asked downloads it, for `privacy.dataExport.fileValidityDays`; each download
// is in the audit log and in the person's access log.
import { strToU8, zipSync } from 'fflate';
import writeXlsxFile from 'write-excel-file/node';
import type { Prisma } from '../../generated/prisma/client';
import { inOrder, systemScope, withScope, type Tx } from '../../db/scope';
import { recordSensitiveAccess, writeAudit } from '../audit/audit.service';
import { berlinDate, berlinTime } from '../dates';
import { csvFile } from '../csv';
import { sameIdAgain } from '../same-id';
import { AppError } from '../errors';
import { fileStorage } from '../files/storage';
import { enqueue, QUEUES } from '../jobs';
import { languageIn } from '../languages/text';
import { isUuid } from '../lists';
import { logger } from '../logger';
import { notify } from '../notifications/notify';
import { renderForExport } from '../notifications/events';
import { authorize } from '../rights/engine/authorize';
import { actorOf, buildAuthContext, scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { ADMIN_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';
import { EXPORT_RIGHT, requestsOf, type DataRequestView } from './requests.service';

/** D-6: the parts whose data exists; later modules add theirs (times and absences, MAX, documents). */
export const PERSON_EXPORT_PARTS = ['account', 'security', 'work', 'files', 'messages', 'views', 'changes', 'access'] as const;
export type PersonExportPart = (typeof PERSON_EXPORT_PARTS)[number];
export type TableFormat = 'XLSX' | 'CSV';

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);

interface Parameters {
  subjectUserId: string;
  parts: PersonExportPart[];
  tableFormat: TableFormat;
  reason: string | null;
  requestId: string | null;
}

export interface PersonExportView {
  id: string;
  state: 'QUEUED' | 'RUNNING' | 'READY' | 'FAILED' | 'CANCELLED' | 'EXPIRED';
  parts: PersonExportPart[];
  tableFormat: TableFormat;
  reason: string | null;
  requestId: string | null;
  partsDone: number;
  fileName: string | null;
  sizeBytes: number | null;
  requestedBy: string;
  /** Only who asked downloads it (DX-5). */
  mine: boolean;
  createdAt: string;
  finishedAt: string | null;
  expiresAt: string | null;
  error: string | null;
}

export interface PersonDataExport {
  person: { id: string; displayName: string; email: string; kind: string };
  requests: DataRequestView[];
  exports: PersonExportView[];
  parts: readonly PersonExportPart[];
  keepDays: number;
}

type JobRow = Prisma.ExportJobGetPayload<{ include: { requestedBy: { select: { displayName: true } } } }>;

function exportViewOf(row: JobRow, me: string): PersonExportView {
  const parameters = row.parameters as unknown as Parameters;
  return {
    id: row.id,
    state: row.status,
    parts: parameters.parts,
    tableFormat: parameters.tableFormat,
    reason: parameters.reason,
    requestId: parameters.requestId,
    partsDone: row.rowsDone,
    fileName: row.fileName,
    sizeBytes: row.sizeBytes,
    requestedBy: row.requestedBy.displayName,
    mine: row.requestedById === me,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    error: row.error,
  };
}

/** SA-24: the person, their requests and every export of them (by any Super Admin; only the asker downloads). */
export async function personDataExport(ctx: AuthContext, subjectUserId: string): Promise<PersonDataExport> {
  if (!isUuid(subjectUserId)) throw notFound();
  const today = berlinDate(ctx.now);
  const { person, requests, keepDays } = await withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, EXPORT_RIGHT, { unitId: null, access: 'read' });
    const person = await tx.user.findUnique({
      where: { id: subjectUserId },
      select: { id: true, displayName: true, email: true, kind: true },
    });
    if (!person) throw notFound();
    return {
      person,
      requests: await requestsOf(tx, subjectUserId, today),
      keepDays: await getSetting(tx, ADMIN_SETTINGS.dataExportFileValidityDays),
    };
  });
  // Export jobs are each asker's own rows; the list of a person's exports is read as the system, after
  // the right was checked above.
  const jobs = await withScope(systemScope('person export: list'), (tx) =>
    tx.exportJob.findMany({
      where: { kind: 'person', parameters: { path: ['subjectUserId'], equals: subjectUserId } },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { requestedBy: { select: { displayName: true } } },
    }),
  );
  return { person, requests, exports: jobs.map((row) => exportViewOf(row, ctx.principal.userId)), parts: PERSON_EXPORT_PARTS, keepDays };
}

export interface PersonExportRequest {
  parts: string[];
  tableFormat: string;
  reason?: string | null;
  requestId?: string | null;
}

/** DX-1, DX-2: asks for a person's export under the id the page made; the job at once. The same id again returns it. */
export async function requestPersonExport(
  ctx: AuthContext,
  subjectUserId: string,
  id: string,
  input: PersonExportRequest,
): Promise<PersonExportView> {
  if (ctx.viewAs) throw new AppError('VIEW_AS_READ_ONLY', 403, 'Nothing can be changed while viewing as another person.');
  if (!isUuid(id) || !isUuid(subjectUserId)) throw notFound();
  const parts = [...new Set(input.parts)];
  if (parts.length === 0 || !parts.every((part) => (PERSON_EXPORT_PARTS as readonly string[]).includes(part)))
    throw invalid('parts', 'required', 'At least one part');
  if (input.tableFormat !== 'XLSX' && input.tableFormat !== 'CSV') throw invalid('tableFormat', 'invalid', 'Excel or CSV');
  const tableFormat: TableFormat = input.tableFormat;
  const reason = input.reason?.trim() || null;
  const requestId = input.requestId && isUuid(input.requestId) ? input.requestId : null;
  if (!reason && !requestId) throw invalid('reason', 'required', 'A reason or a request');
  if (reason && reason.length > 300) throw invalid('reason', 'length', 'At most 300 characters');
  const me = ctx.principal.userId;
  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, EXPORT_RIGHT, { unitId: null, access: 'write' });
    // Review 05, F-25 (X-19): the asker's lock first, then "is this id there?", as the audit export does, so
    // the same request twice at the same moment answers the job twice.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('export:' || ${me}))`;
    const again = await tx.exportJob.findUnique({ where: { id }, include: { requestedBy: { select: { displayName: true } } } });
    if (again) return exportViewOf(again, me);
    const person = await tx.user.findUnique({ where: { id: subjectUserId }, select: { id: true, displayName: true } });
    if (!person) throw notFound();
    if (requestId) {
      const request = await tx.dataAccessRequest.findUnique({ where: { id: requestId }, select: { subjectUserId: true, state: true } });
      if (!request || request.subjectUserId !== subjectUserId || request.state !== 'OPEN')
        throw invalid('requestId', 'not_open', 'An open request of this person');
    }
    // One export of the asker at a time (as in slice 2d, EX-1); the lock is held since the start.
    const running = await tx.exportJob.findFirst({
      where: { requestedById: me, status: { in: ['QUEUED', 'RUNNING'] } },
      select: { id: true },
    });
    if (running)
      throw new AppError('EXPORT_RUNNING', 409, 'An export of yours is still running.', [
        { field: 'id', code: 'running', message: running.id },
      ]);
    const parameters: Parameters = { subjectUserId, parts: parts as PersonExportPart[], tableFormat, reason, requestId };
    const row = await tx.exportJob.create({
      data: { id, unitId: null, requestedById: me, kind: 'person', parameters: { ...parameters }, format: 'ZIP', rowsTotal: parts.length },
      include: { requestedBy: { select: { displayName: true } } },
    });
    await enqueue(tx, QUEUES.exportsRun, { jobId: id });
    await writeAudit(tx, actorOf(ctx), {
      unitId: null,
      module: 'admin',
      entityType: 'ExportJob',
      entityId: id,
      root: { entityType: 'User', entityId: subjectUserId },
      action: 'EXPORT',
      changes: [
        { field: 'kind', old: null, new: 'person' },
        { field: 'parts', old: null, new: parts },
        { field: 'format', old: null, new: tableFormat },
        ...(reason ? [{ field: 'reason', old: null, new: reason }] : []),
      ],
    });
    await recordSensitiveAccess(tx, {
      unitId: null,
      userId: me,
      accessType: 'EXPORT',
      entityType: 'User',
      entityId: subjectUserId,
      permissionKey: EXPORT_RIGHT,
    });
    return exportViewOf(row, me);
  }).catch((error: unknown) =>
    // F-25: an id of another Super Admin's export (row-level security hid it) answers "not found".
    sameIdAgain<PersonExportView>(error, async () => null),
  );
}

/** DX-5: a download of a person export is in the audit log and in the person's access log. */
export async function logPersonDownload(ctx: AuthContext, jobId: string): Promise<void> {
  const job = await withScope(systemScope('person export: download'), (tx) => tx.exportJob.findUnique({ where: { id: jobId } }));
  if (!job || job.kind !== 'person') return;
  const subjectUserId = (job.parameters as unknown as Parameters).subjectUserId;
  await withScope(scopeOf(ctx), async (tx) => {
    await writeAudit(tx, actorOf(ctx), {
      unitId: null,
      module: 'admin',
      entityType: 'ExportJob',
      entityId: jobId,
      root: { entityType: 'User', entityId: subjectUserId },
      action: 'EXPORT',
      changes: [{ field: 'downloaded', old: null, new: job.fileName }],
    });
    await recordSensitiveAccess(tx, {
      unitId: null,
      userId: ctx.principal.userId,
      accessType: 'DOWNLOAD_FILE',
      entityType: 'User',
      entityId: subjectUserId,
      permissionKey: EXPORT_RIGHT,
    });
  });
}

// ── The worker ────────────────────────────────────────────────────────────────────────────────────

type Lang = 'de' | 'en';
interface Table {
  sheet: string;
  header: string[];
  rows: string[][];
}
interface PartResult {
  tables: Table[];
  files: { path: string; bytes: Uint8Array }[];
}

const T = {
  de: {
    you: 'Diese Person',
    system: 'System',
    someone: 'Andere Person',
    central: 'Zentrale',
    yes: 'ja',
    no: 'nein',
    textLeftOut: '(Text einer anderen Person, nicht enthalten)',
    fileChecking: 'nicht enthalten: die Virenprüfung läuft noch',
    fileNotAvailable: 'nicht enthalten: nicht verfügbar',
    filedForOther: 'ein Dokument für eine andere Person abgelegt (nicht enthalten)',
    parts: {
      account: 'Konto und Stammdaten',
      security: 'Anmeldungen und Geräte',
      work: 'Aufgaben, Freigaben, Kommentare, Dienstplan und Zeiterfassung',
      files: 'Dateien und Lesebestätigungen',
      messages: 'Nachrichten',
      views: 'Gespeicherte Ansichten',
      changes: 'Änderungen durch die Person',
      access: 'Zugriffe auf die Daten',
    },
    readme: [
      'Datenexport für {name}',
      'Erstellt am {date} um {time}.',
      'Grund: {reason}',
      'Enthaltene Teile: {parts}',
      '',
      'Die Tabellen enthalten die Daten dieser Person. Andere Personen erscheinen nur mit Rolle und Hotel; ihre Texte sind nicht enthalten.',
      'Der Ordner "dateien" enthält die Dateien, die die Person selbst hochgeladen hat.',
    ],
  },
  en: {
    you: 'This person',
    system: 'System',
    someone: 'Another person',
    central: 'Central',
    yes: 'yes',
    no: 'no',
    textLeftOut: '(another person’s text, not included)',
    fileChecking: 'not included: the virus check is still running',
    fileNotAvailable: 'not included: not available',
    filedForOther: 'a document filed for another person (not included)',
    parts: {
      account: 'Account and master data',
      security: 'Sign-ins and devices',
      work: 'Tasks, approvals, comments, roster and time records',
      files: 'Files and acknowledgments',
      messages: 'Messages',
      views: 'Saved views',
      changes: 'Changes made by the person',
      access: 'Access to the data',
    },
    readme: [
      'Data export for {name}',
      'Made on {date} at {time}.',
      'Reason: {reason}',
      'Parts included: {parts}',
      '',
      'The tables hold this person’s data. Other people appear only by role and hotel; their texts are not included.',
      'The folder "dateien" holds the files the person uploaded themselves.',
    ],
  },
} as const;

/** Review 06, F-16: what a request about another person's personnel document is called in the export. */
const OTHER_DOCUMENT: Record<Lang, string> = {
  de: 'Personalunterlage einer anderen Person',
  en: "Another person's personnel document",
};

const HEADERS: Record<Lang, Record<string, string[]>> = {
  de: {
    Konto: ['Feld', 'Wert'],
    Rollen: ['Rolle', 'Wo', 'Von', 'Bis', 'Beendet'],
    Einzelrechte: ['Recht', 'Wo', 'Von', 'Bis', 'Zurückgenommen'],
    Sitzungen: ['Beginn', 'Art', 'Gerät', 'IP', 'Ende', 'Grund'],
    Geräte: ['Plattform', 'Browser', 'Zuerst', 'Zuletzt', 'Entfernt'],
    Passkeys: ['Angelegt', 'Zuletzt benutzt', 'Entfernt'],
    Sicherheit: ['Zeitpunkt', 'Ereignis', 'Auffällig', 'IP'],
    Aufgaben: ['Hotel', 'Titel', 'Beschreibung', 'Status', 'Fällig', 'Angelegt', 'Von', 'Rolle der Person'],
    Dienstplan: ['Hotel', 'Datum', 'Beginn', 'Ende', 'Modell', 'Ort', 'Home-Office', 'Notiz', 'Version', 'Veröffentlicht'],
    Schichtänderungen: ['Hotel', 'Datum', 'Art', 'Bestätigung nötig', 'Frist', 'Bestätigt', 'Nach Frist', 'Ersetzt'],
    Zeiterfassung: [
      'Hotel',
      'Arbeitstag',
      'Version',
      'Grund',
      'Beginn',
      'Ende',
      'Pausen',
      'Pause (Min.)',
      'Gearbeitet (Min.)',
      'Verspätung (Min.)',
      'Markierung',
      'Geschrieben',
      'Offline erfasst',
    ],
    Zeitkorrekturen: [
      'Hotel',
      'Nummer',
      'Arbeitstag',
      'Herkunft',
      'Eintrag',
      'Vorher',
      'Gewünscht',
      'Grund',
      'Status',
      'Ursache',
      'Genehmigt',
      'Entschieden',
      'Begründung',
    ],
    Status: ['Hotel', 'Art', 'Bezeichnung', 'Notiz', 'Sichtbar für', 'Von', 'Bis', 'Beendet', 'Wie beendet'],
    Checklisten: ['Aufgabe', 'Punkt', 'Ergebnis', 'Wert', 'Erledigt'],
    Freigaben: ['Art', 'Status', 'Angefragt', 'Entschieden', 'Rolle der Person'],
    Kommentare: ['Zu', 'Text', 'Geschrieben', 'Zurückgezogen'],
    Dateien: ['Hotel', 'Titel', 'Dateiname', 'Version', 'Hochgeladen', 'Im ZIP'],
    Lesebestätigungen: ['Datei', 'Version', 'Status', 'Angefragt', 'Von', 'Bestätigt'],
    Nachrichten: ['Zeitpunkt', 'Nachricht', 'Gelesen'],
    Benachrichtigungen: ['Feld', 'Wert'],
    Ansichten: ['Liste', 'Name', 'Startansicht', 'Angelegt'],
    Änderungen: ['Zeitpunkt', 'Modul', 'Datensatz', 'Art', 'Felder'],
    Zugriffe: ['Zeitpunkt', 'Wer', 'Art', 'Feld', 'Recht'],
  },
  en: {
    Konto: ['Field', 'Value'],
    Rollen: ['Role', 'Where', 'From', 'To', 'Ended'],
    Einzelrechte: ['Right', 'Where', 'From', 'To', 'Revoked'],
    Sitzungen: ['Start', 'Method', 'Device', 'IP', 'End', 'Reason'],
    Geräte: ['Platform', 'Browser', 'First', 'Last', 'Removed'],
    Passkeys: ['Created', 'Last used', 'Removed'],
    Sicherheit: ['When', 'Event', 'Suspicious', 'IP'],
    Aufgaben: ['Hotel', 'Title', 'Description', 'Status', 'Due', 'Created', 'By', 'The person’s role'],
    Dienstplan: ['Hotel', 'Date', 'Start', 'End', 'Model', 'Place', 'Home office', 'Note', 'Version', 'Published'],
    Schichtänderungen: ['Hotel', 'Date', 'Kind', 'Confirmation needed', 'Deadline', 'Confirmed', 'After the deadline', 'Replaced'],
    Zeiterfassung: [
      'Hotel',
      'Work day',
      'Version',
      'Reason',
      'Start',
      'End',
      'Pauses',
      'Pause (min)',
      'Worked (min)',
      'Late (min)',
      'Mark',
      'Written',
      'Captured offline',
    ],
    Zeitkorrekturen: [
      'Hotel',
      'Number',
      'Work day',
      'Origin',
      'Entry',
      'Before',
      'Asked',
      'Reason',
      'Status',
      'Cause',
      'Approved',
      'Decided',
      'Decision reason',
    ],
    Status: ['Hotel', 'Kind', 'Label', 'Note', 'Visible to', 'From', 'Until', 'Ended', 'How it ended'],
    Checklisten: ['Task', 'Item', 'Result', 'Value', 'Done'],
    Freigaben: ['Kind', 'Status', 'Requested', 'Decided', 'The person’s role'],
    Kommentare: ['On', 'Text', 'Written', 'Withdrawn'],
    Dateien: ['Hotel', 'Title', 'File name', 'Version', 'Uploaded', 'In the ZIP'],
    Lesebestätigungen: ['File', 'Version', 'Status', 'Requested', 'By', 'Confirmed'],
    Nachrichten: ['When', 'Message', 'Read'],
    Benachrichtigungen: ['Field', 'Value'],
    Ansichten: ['List', 'Name', 'Start view', 'Created'],
    Änderungen: ['When', 'Module', 'Record', 'Kind', 'Fields'],
    Zugriffe: ['When', 'Who', 'Kind', 'Field', 'Right'],
  },
};

const SHEET_EN: Record<string, string> = {
  Konto: 'Account',
  Rollen: 'Roles',
  Einzelrechte: 'Individual rights',
  Sitzungen: 'Sessions',
  Geräte: 'Devices',
  Passkeys: 'Passkeys',
  Sicherheit: 'Security',
  Aufgaben: 'Tasks',
  Dienstplan: 'Roster',
  Schichtänderungen: 'Shift changes',
  Zeiterfassung: 'Time records',
  Zeitkorrekturen: 'Time corrections',
  Status: 'Statuses',
  Checklisten: 'Checklists',
  Freigaben: 'Approvals',
  Kommentare: 'Comments',
  Dateien: 'Files',
  Lesebestätigungen: 'Acknowledgments',
  Nachrichten: 'Messages',
  Benachrichtigungen: 'Notification settings',
  Ansichten: 'Saved views',
  Änderungen: 'Changes',
  Zugriffe: 'Access',
};

const at = (value: Date | null | undefined) => (value ? `${berlinDate(value).split('-').reverse().join('.')} ${berlinTime(value)}` : '');
const onDay = (value: Date | null | undefined) => (value ? value.toISOString().slice(0, 10).split('-').reverse().join('.') : '');
const safe = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/[^\w.-]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 80) || 'datei';

/**
 * D-6: other people by role and hotel ("Hotel director · Potsdam"), never by name. Each person's first
 * role that is in force; the central roles say "Central". Cached for the run.
 */
class People {
  private readonly labels = new Map<string, string>();
  constructor(
    private readonly tx: Tx,
    private readonly subject: string,
    private readonly lang: Lang,
  ) {}

  async label(userId: string | null | undefined): Promise<string> {
    if (!userId) return T[this.lang].system;
    if (userId === this.subject) return T[this.lang].you;
    const known = this.labels.get(userId);
    if (known) return known;
    const now = new Date();
    const assignment = await this.tx.roleAssignment.findFirst({
      where: { userId, endedAt: null, validFrom: { lte: now }, OR: [{ validTo: null }, { validTo: { gt: now } }] },
      orderBy: [{ scopeType: 'desc' }, { validFrom: 'asc' }],
      select: { role: { select: { name: true } }, scopeUnit: { select: { shortName: true } }, scopeType: true },
    });
    const name = assignment ? languageIn(assignment.role.name as { de: string }, this.lang) : null;
    const role = assignment && name ? ((assignment.role.name as Record<string, string>)[name] ?? '') : '';
    const where = assignment?.scopeUnit?.shortName ?? (assignment ? T[this.lang].central : '');
    const label = role ? `${role}${where ? ` · ${where}` : ''}` : T[this.lang].someone;
    this.labels.set(userId, label);
    return label;
  }
}

async function collect(tx: Tx, part: PersonExportPart, subject: string, lang: Lang, people: People): Promise<PartResult> {
  const t = T[lang];
  const yesNo = (value: boolean) => (value ? t.yes : t.no);
  const units = new Map((await tx.unit.findMany({ select: { id: true, shortName: true } })).map((unit) => [unit.id, unit.shortName]));
  const hotel = (unitId: string | null | undefined) => (unitId ? (units.get(unitId) ?? '') : t.central);
  switch (part) {
    case 'account': {
      const user = await tx.user.findUniqueOrThrow({
        where: { id: subject },
        include: { employee: true, preference: { include: { defaultUnit: { select: { shortName: true } } } } },
      });
      const rows: string[][] = [
        ['Name', `${user.firstName} ${user.lastName}`],
        ['E-Mail', user.email],
        ['Organisation', user.organisationName ?? ''],
        ['Sprache / Language', user.locale],
        ['Status', user.status],
        ['Konto seit / Account since', at(user.createdAt)],
        ['Letzte Anmeldung / Last sign-in', at(user.lastLoginAt)],
        ['Darstellung / Appearance', user.preference?.theme ?? 'SYSTEM'],
        ['Größere Schrift / Larger text', yesNo(user.preference?.largeText ?? false)],
        ['Start-Hotel / Start hotel', user.preference?.startAllHotels ? 'ALL' : (user.preference?.defaultUnit?.shortName ?? '')],
      ];
      if (user.employee)
        rows.push(
          ['Personalnummer / Employee number', user.employee.employeeNumber],
          ['Eintritt / Entry date', onDay(user.employee.entryDate)],
          ['Austritt / Exit date', onDay(user.employee.exitDate)],
          [
            'Adresse / Address',
            [user.employee.addressStreet, user.employee.addressPostalCode, user.employee.addressCity, user.employee.addressCountry]
              .filter(Boolean)
              .join(', '),
          ],
          ['Telefon / Phone', user.employee.phone],
        );
      if (user.employee) {
        // Build step 3, part 1 (DX-3): the person's own working conditions, salary, bank details and the
        // changes they made themselves. Their own salary and bank details are theirs to have in full.
        const employeeId = user.employee.id;
        const period = (from: Date, to: Date | null) => `${onDay(from)}${to ? ` – ${onDay(new Date(to.getTime() - 86_400_000))}` : ''}`; // the end is stored as the first day without it
        for (const row of await tx.employeeTerms.findMany({
          where: { employeeId },
          orderBy: { effectiveFrom: 'asc' },
          include: { workingTimeModel: { select: { label: true } } },
        }))
          rows.push([
            `Arbeitszeit / Working time ${period(row.effectiveFrom, row.effectiveTo)}`,
            [
              row.workingTimeModel.label,
              `${row.weeklyMinutes / 60} h`,
              `${Number(row.workdaysPerWeek)} d`,
              `${Number(row.annualLeaveDays)} Urlaub / leave`,
              `Jobticket ${yesNo(row.jobTicket)}`,
              `Jobrad / Job bike ${yesNo(row.jobBike)}`,
            ].join(' · '),
          ]);
        for (const row of await tx.employeeSalary.findMany({ where: { employeeId }, orderBy: { effectiveFrom: 'asc' } }))
          rows.push([
            `Gehalt brutto / Gross salary ${period(row.effectiveFrom, row.effectiveTo)}`,
            (Number(row.monthlyGrossCents) / 100).toFixed(2) + ' EUR',
          ]);
        for (const row of await tx.employeeBankAccount.findMany({
          where: { employeeId },
          orderBy: [{ effectiveFrom: 'asc' }, { createdAt: 'asc' }],
        }))
          rows.push([
            `Bankverbindung / Bank details ${onDay(row.effectiveFrom)}`,
            [row.accountHolder, row.iban, row.bic, row.bankName].filter(Boolean).join(' · '),
          ]);
        // Part 2 (PF-2): the documents of the personnel file marked for the person; never internal ones.
        for (const row of await tx.personnelDocument.findMany({
          where: { employeeId, visibility: 'EMPLOYEE_VISIBLE', removedAt: null, fileId: { not: null } },
          orderBy: { createdAt: 'asc' },
          select: { createdAt: true, documentType: { select: { label: true } }, file: { select: { title: true } } },
        }))
          rows.push([`Personalakte / Personnel file ${at(row.createdAt)}`, `${row.documentType.label} · ${row.file?.title ?? ''}`]);
        for (const row of await tx.employeeOwnChange.findMany({ where: { employeeId }, orderBy: { createdAt: 'asc' } }))
          rows.push([`Eigene Änderung / Own change ${at(row.createdAt)}`, `${row.field}${row.noticedAt ? ` (${at(row.noticedAt)})` : ''}`]);
      }
      const roles = await tx.roleAssignment.findMany({
        where: { userId: subject },
        orderBy: { validFrom: 'asc' },
        include: {
          role: { select: { name: true } },
          scopeUnit: { select: { shortName: true } },
          scopeUnitGroup: { select: { name: true } },
        },
      });
      const overrides = await tx.permissionOverride.findMany({ where: { userId: subject }, orderBy: { validFrom: 'asc' } });
      return {
        tables: [
          { sheet: 'Konto', header: HEADERS[lang].Konto as string[], rows },
          {
            sheet: 'Rollen',
            header: HEADERS[lang].Rollen as string[],
            rows: roles.map((row) => [
              (row.role.name as Record<string, string>)[languageIn(row.role.name as { de: string }, lang)] ?? '',
              row.scopeUnit?.shortName ?? row.scopeUnitGroup?.name ?? t.central,
              at(row.validFrom),
              at(row.validTo),
              at(row.endedAt),
            ]),
          },
          {
            sheet: 'Einzelrechte',
            header: HEADERS[lang].Einzelrechte as string[],
            rows: overrides.map((row) => [
              row.permissionKey ?? '',
              hotel(row.scopeUnitId),
              at(row.validFrom),
              at(row.validTo),
              at(row.revokedAt),
            ]),
          },
        ],
        files: [],
      };
    }
    case 'security': {
      const [sessions, devices, passkeys, events] = await inOrder([
        () => tx.session.findMany({ where: { userId: subject }, orderBy: { startedAt: 'desc' }, take: 5000, include: { device: true } }),
        () => tx.device.findMany({ where: { userId: subject }, orderBy: { firstSeenAt: 'asc' } }),
        () => tx.passkeyCredential.findMany({ where: { userId: subject }, orderBy: { createdAt: 'asc' } }),
        () => tx.securityEvent.findMany({ where: { userId: subject }, orderBy: { occurredAt: 'desc' }, take: 5000 }),
      ]);
      return {
        tables: [
          {
            sheet: 'Sitzungen',
            header: HEADERS[lang].Sitzungen as string[],
            rows: sessions.map((row) => [
              at(row.startedAt),
              row.authMethod,
              `${row.device.platform} · ${row.device.browser}`,
              row.ip ?? '',
              at(row.endedAt),
              row.endReason ?? '',
            ]),
          },
          {
            sheet: 'Geräte',
            header: HEADERS[lang].Geräte as string[],
            rows: devices.map((row) => [row.platform, row.browser, at(row.firstSeenAt), at(row.lastSeenAt), at(row.revokedAt)]),
          },
          {
            sheet: 'Passkeys',
            header: HEADERS[lang].Passkeys as string[],
            rows: passkeys.map((row) => [at(row.createdAt), at(row.lastUsedAt), at(row.revokedAt)]),
          },
          {
            sheet: 'Sicherheit',
            header: HEADERS[lang].Sicherheit as string[],
            rows: events.map((row) => [at(row.occurredAt), row.type, yesNo(row.suspicious), row.ip ?? '']),
          },
        ],
        files: [],
      };
    }
    case 'work': {
      const tasks = await tx.task.findMany({
        where: { OR: [{ assigneeUserId: subject }, { createdById: subject }, { reviewerUserId: subject }, { completedById: subject }] },
        orderBy: { createdAt: 'asc' },
        take: 20_000,
      });
      const taskRows: string[][] = [];
      for (const row of tasks) {
        const roles = [
          row.assigneeUserId === subject ? 'assignee' : null,
          row.createdById === subject ? 'creator' : null,
          row.reviewerUserId === subject ? 'reviewer' : null,
        ].filter(Boolean);
        // Another person's description is their text (review 05, F-38): kept only for what the person wrote.
        taskRows.push([
          hotel(row.unitId),
          row.title,
          row.createdById === subject ? (row.description ?? '') : row.description ? t.textLeftOut : '',
          row.status,
          at(row.dueAt),
          at(row.createdAt),
          await people.label(row.createdById),
          roles.join(', '),
        ]);
      }
      const items = await tx.checklistItem.findMany({
        where: { doneById: subject },
        include: { run: { select: { task: { select: { title: true } } } } },
        orderBy: { doneAt: 'asc' },
      });
      const approvals = await tx.approvalRequest.findMany({
        where: { OR: [{ requestedById: subject }, { decidedById: subject }] },
        orderBy: { requestedAt: 'asc' },
      });
      const comments = await tx.comment.findMany({ where: { authorUserId: subject }, orderBy: { createdAt: 'asc' } });
      // Build step 5, part 2 (DX): the person's published shifts (the latest version of each week) and their changes.
      const employeeId = (await tx.user.findUniqueOrThrow({ where: { id: subject }, select: { employeeId: true } })).employeeId;
      const published = employeeId
        ? (
            await tx.publishedShift.findMany({
              where: { employeeId },
              orderBy: [{ shiftDate: 'asc' }, { startTime: 'asc' }],
              take: 20_000,
              select: {
                unitId: true,
                shiftDate: true,
                startTime: true,
                endTime: true,
                shiftModelName: true,
                locationText: true,
                isHomeOffice: true,
                internalNote: true,
                location: { select: { name: true } },
                rosterVersion: { select: { versionNo: true, publishedAt: true, rosterWeek: { select: { latestVersionNo: true } } } },
              },
            })
          ).filter((row) => row.rosterVersion.versionNo === row.rosterVersion.rosterWeek.latestVersionNo)
        : [];
      const shiftChanges = employeeId
        ? await tx.shiftChange.findMany({
            where: { employeeId },
            orderBy: { createdAt: 'asc' },
            take: 20_000,
            select: {
              unitId: true,
              kind: true,
              requiresAcknowledgment: true,
              deadlineAt: true,
              acknowledgedAt: true,
              acknowledgedAfterDeadline: true,
              supersededById: true,
              newPublishedShift: { select: { shiftDate: true } },
              previousPublishedShift: { select: { shiftDate: true } },
            },
          })
        : [];
      // Step 6 part 3: every version of the person's time records with its pauses, their corrections and statuses.
      const records = employeeId
        ? await tx.timeRecord.findMany({
            where: { employeeId },
            orderBy: [{ workDate: 'asc' }, { recordKey: 'asc' }, { versionNo: 'asc' }],
            take: 50_000,
            include: { pauses: { orderBy: { startAt: 'asc' } } },
          })
        : [];
      const corrections = employeeId
        ? await tx.correctionRequest.findMany({ where: { employeeId }, orderBy: { createdAt: 'asc' }, take: 20_000 })
        : [];
      const statuses = employeeId
        ? await tx.presenceStatusEntry.findMany({ where: { employeeId }, orderBy: { startsAt: 'asc' }, take: 50_000 })
        : [];
      const json = (value: unknown) => (value === null || value === undefined ? '' : JSON.stringify(value));
      return {
        tables: [
          { sheet: 'Aufgaben', header: HEADERS[lang].Aufgaben as string[], rows: taskRows },
          {
            sheet: 'Checklisten',
            header: HEADERS[lang].Checklisten as string[],
            rows: items.map((row) => [
              row.run.task.title,
              row.label,
              row.result ?? '',
              row.valueText ?? row.valueNumber?.toString() ?? '',
              at(row.doneAt),
            ]),
          },
          {
            sheet: 'Freigaben',
            header: HEADERS[lang].Freigaben as string[],
            rows: approvals.map((row) => [
              row.kind,
              row.status,
              at(row.requestedAt),
              at(row.decidedAt),
              [row.requestedById === subject ? 'asked' : null, row.decidedById === subject ? 'decided' : null].filter(Boolean).join(', '),
            ]),
          },
          {
            sheet: 'Kommentare',
            header: HEADERS[lang].Kommentare as string[],
            rows: comments.map((row) => [row.entityType, row.body, at(row.createdAt), at(row.withdrawnAt)]),
          },
          {
            sheet: 'Dienstplan',
            header: HEADERS[lang].Dienstplan as string[],
            rows: published.map((row) => [
              hotel(row.unitId),
              row.shiftDate.toISOString().slice(0, 10),
              row.startTime,
              row.endTime,
              row.shiftModelName ?? '',
              row.location?.name ?? row.locationText ?? '',
              row.isHomeOffice ? 'yes' : '',
              row.internalNote ?? '',
              String(row.rosterVersion.versionNo),
              at(row.rosterVersion.publishedAt),
            ]),
          },
          {
            sheet: 'Schichtänderungen',
            header: HEADERS[lang].Schichtänderungen as string[],
            rows: shiftChanges.map((row) => [
              hotel(row.unitId),
              ((row.newPublishedShift ?? row.previousPublishedShift)?.shiftDate ?? new Date(0)).toISOString().slice(0, 10),
              row.kind,
              row.requiresAcknowledgment ? 'yes' : '',
              at(row.deadlineAt),
              at(row.acknowledgedAt),
              row.acknowledgedAfterDeadline ? 'yes' : '',
              row.supersededById ? 'yes' : '',
            ]),
          },
          {
            sheet: 'Zeiterfassung',
            header: HEADERS[lang].Zeiterfassung as string[],
            rows: records.map((row) => [
              hotel(row.unitId),
              row.workDate.toISOString().slice(0, 10),
              String(row.versionNo),
              row.versionReason,
              at(row.startAt),
              at(row.endAt),
              row.pauses.map((p) => `${at(p.startAt)}–${at(p.endAt)}`).join('; '),
              String(row.pauseMinutes),
              row.workedMinutes === null ? '' : String(row.workedMinutes),
              String(row.lateMinutes),
              row.autoClosed === 'NONE' ? '' : row.autoClosed,
              at(row.createdAt),
              // Step 6 part 4: an entry of this version the reception phone kept offline (P4-1).
              row.capturedOffline ? 'yes' : '',
            ]),
          },
          {
            sheet: 'Zeitkorrekturen',
            header: HEADERS[lang].Zeitkorrekturen as string[],
            rows: corrections.map((row) => [
              hotel(row.unitId),
              row.number,
              row.workDate.toISOString().slice(0, 10),
              row.origin,
              row.target,
              json(row.originalValue),
              json(row.requestedValue),
              row.reason ?? '',
              row.state,
              row.cause ?? '',
              json(row.approvedValue),
              at(row.decidedAt),
              row.decisionReason ?? '',
            ]),
          },
          {
            sheet: 'Status',
            header: HEADERS[lang].Status as string[],
            rows: statuses.map((row) => [
              hotel(row.unitId),
              row.kind,
              row.label ?? '',
              row.note ?? '',
              row.visibility ?? '',
              at(row.startsAt),
              at(row.endsAt),
              at(row.endedAt),
              row.endReason ?? '',
            ]),
          },
        ],
        files: [],
      };
    }
    case 'files': {
      // Review 05, F-03 (decision 4): the files of the person's own records. What they uploaded into
      // somebody else's personnel file is named as such, without title or content; the documents of their
      // own personnel file that are marked for them go in, whoever uploaded them.
      const employeeId = (await tx.user.findUniqueOrThrow({ where: { id: subject }, select: { employeeId: true } })).employeeId;
      const own = employeeId
        ? await tx.personnelDocument.findMany({
            where: { employeeId, visibility: 'EMPLOYEE_VISIBLE', removedAt: null, fileId: { not: null } },
            select: { fileId: true },
          })
        : [];
      const ownFileIds = own.map((row) => row.fileId as string);
      const uploaded = await tx.fileVersion.findMany({
        where: { OR: [{ uploadedById: subject }, ...(ownFileIds.length ? [{ fileId: { in: ownFileIds } }] : [])] },
        orderBy: { uploadedAt: 'asc' },
        include: { file: { select: { title: true, unitId: true } }, blob: { select: { storageKey: true, scanStatus: true } } },
      });
      const othersFiles = new Set(
        (
          await tx.personnelDocument.findMany({
            where: {
              fileId: { in: uploaded.map((version) => version.fileId) },
              ...(employeeId ? { employeeId: { not: employeeId } } : {}),
            },
            select: { fileId: true },
          })
        ).map((row) => row.fileId as string),
      );
      const versions = uploaded;
      const files: PartResult['files'] = [];
      const rows: string[][] = [];
      const used = new Set<string>();
      for (const version of versions) {
        if (othersFiles.has(version.fileId)) {
          rows.push([hotel(version.unitId), t.filedForOther, '', String(version.versionNo), at(version.uploadedAt), t.filedForOther]);
          continue;
        }
        let path = `dateien/${safe(version.file.title)}-v${version.versionNo}-${safe(version.originalFileName)}`;
        while (used.has(path)) path = `${path}-${used.size}`;
        used.add(path);
        // FL-5, FL-12 (review 04, F-20): only content the virus check let through goes into the ZIP, as a
        // download would hand it out; the row stays and says why the file is not in it.
        const scan = version.blob.scanStatus;
        let included: string = scan === 'PENDING' ? t.fileChecking : t.fileNotAvailable;
        if (scan === 'CLEAN' || scan === 'NOT_SCANNED') {
          try {
            files.push({ path, bytes: new Uint8Array(await fileStorage().get(version.blob.storageKey)) });
            included = path;
          } catch (error) {
            logger.warn({ fileVersionId: version.id, err: error }, 'person export: a file could not be read');
          }
        }
        rows.push([
          hotel(version.unitId),
          version.file.title,
          version.originalFileName,
          String(version.versionNo),
          at(version.uploadedAt),
          included,
        ]);
      }
      const acknowledgments = await tx.acknowledgment.findMany({ where: { userId: subject }, orderBy: { requestedAt: 'asc' } });
      const titles = new Map(
        (
          await tx.file.findMany({
            where: { id: { in: acknowledgments.filter((row) => row.entityType === 'File').map((row) => row.entityId) } },
            select: { id: true, title: true },
          })
        ).map((file) => [file.id, file.title]),
      );
      // Review 06, F-16 (DX-3): a request about another person's personnel document names no title: the
      // title is that person's data.
      const othersDocuments = new Set(
        (
          await tx.personnelDocument.findMany({
            where: {
              fileId: { in: [...titles.keys()] },
              ...(employeeId ? { employeeId: { not: employeeId } } : {}),
            },
            select: { fileId: true },
          })
        ).map((row) => row.fileId),
      );
      const ackRows: string[][] = [];
      for (const row of acknowledgments)
        ackRows.push([
          othersDocuments.has(row.entityId) ? OTHER_DOCUMENT[lang] : (titles.get(row.entityId) ?? row.entityType),
          row.entityVersion === null ? '' : String(row.entityVersion),
          row.status,
          at(row.requestedAt),
          await people.label(row.requestedById),
          at(row.acknowledgedAt),
        ]);
      return {
        tables: [
          { sheet: 'Dateien', header: HEADERS[lang].Dateien as string[], rows },
          { sheet: 'Lesebestätigungen', header: HEADERS[lang].Lesebestätigungen as string[], rows: ackRows },
        ],
        files,
      };
    }
    case 'messages': {
      const notifications = await tx.notification.findMany({
        where: { recipientUserId: subject },
        orderBy: { createdAt: 'asc' },
        take: 20_000,
      });
      const preference = await tx.notificationPreference.findUnique({ where: { userId: subject } });
      // DX-3 (review 04, F-07): the message as the person got it, with other people by role and hotel and
      // without what others wrote. Each message type says which of its values those are (`events.ts`).
      // Review 07, F-14: a message about another person's personnel document (a request to confirm it) names
      // no title, as in the part "files": the title is that person's data.
      const employeeId = (await tx.user.findUniqueOrThrow({ where: { id: subject }, select: { employeeId: true } })).employeeId;
      // Review 08, F-23: a reminder is filed under its request (the acknowledgment), not the file: the request's file.
      const requestFiles = new Map(
        (
          await tx.acknowledgment.findMany({
            where: {
              id: { in: notifications.filter((row) => row.entityType === 'Acknowledgment').map((row) => row.entityId) },
              entityType: 'File',
            },
            select: { id: true, entityId: true },
          })
        ).map((row) => [row.id, row.entityId]),
      );
      const fileOf = (row: { entityType: string; entityId: string }) =>
        row.entityType === 'File' ? row.entityId : row.entityType === 'Acknowledgment' ? requestFiles.get(row.entityId) : undefined;
      const othersDocuments = new Set(
        (
          await tx.personnelDocument.findMany({
            where: {
              fileId: { in: notifications.map(fileOf).filter((id): id is string => Boolean(id)) },
              ...(employeeId ? { employeeId: { not: employeeId } } : {}),
            },
            select: { fileId: true },
          })
        ).map((row) => row.fileId),
      );
      const messageRows: string[][] = [];
      for (const row of notifications) {
        const params = { ...((row.params ?? {}) as Record<string, unknown>) };
        const fileId = fileOf(row);
        if (fileId && othersDocuments.has(fileId) && 'title' in params) params.title = OTHER_DOCUMENT[lang];
        // Review 08, F-23: a deadline kept as a moment is shown as the Berlin date.
        for (const key of ['due', 'deadline'])
          if (typeof params[key] === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(params[key] as string))
            params[key] = berlinDate(new Date(params[key] as string))
              .split('-')
              .reverse()
              .join('.');
        const text = renderForExport(row.eventTypeKey, params, lang, {
          actor: await people.label(row.actorUserId),
          anotherPerson: t.someone,
          leftOut: t.textLeftOut,
        });
        messageRows.push([at(row.createdAt), `${text.title}${text.line ? ` – ${text.line}` : ''}`, at(row.readAt)]);
      }
      return {
        tables: [
          {
            sheet: 'Nachrichten',
            header: HEADERS[lang].Nachrichten as string[],
            rows: messageRows,
          },
          {
            sheet: 'Benachrichtigungen',
            header: HEADERS[lang].Benachrichtigungen as string[],
            rows: preference
              ? [
                  ['Push', preference.pushMode],
                  ['Aus / Off', preference.pushOffGroups.join(', ')],
                ]
              : [],
          },
        ],
        files: [],
      };
    }
    case 'views': {
      const views = await tx.savedView.findMany({ where: { ownerUserId: subject }, orderBy: { createdAt: 'asc' } });
      return {
        tables: [
          {
            sheet: 'Ansichten',
            header: HEADERS[lang].Ansichten as string[],
            rows: views.map((row) => [row.listKey, row.name, yesNo(row.isStart), at(row.createdAt)]),
          },
        ],
        files: [],
      };
    }
    case 'changes': {
      // What the person changed: when, where and which fields; values are left out, since they may be
      // other people's data (D-6).
      const entries = await tx.auditEntry.findMany({
        where: { actorUserId: subject },
        orderBy: { occurredAt: 'asc' },
        take: 50_000,
        select: { occurredAt: true, module: true, entityType: true, action: true, changes: true },
      });
      return {
        tables: [
          {
            sheet: 'Änderungen',
            header: HEADERS[lang].Änderungen as string[],
            rows: entries.map((row) => [
              at(row.occurredAt),
              row.module,
              row.entityType,
              row.action,
              ((row.changes ?? []) as { field?: string }[])
                .map((change) => change.field)
                .filter(Boolean)
                .join(', '),
            ]),
          },
        ],
        files: [],
      };
    }
    case 'access': {
      // HR-23: access to the person's sensitive data, by role and hotel, never by name (D-6).
      const employeeId = (await tx.user.findUniqueOrThrow({ where: { id: subject }, select: { employeeId: true } })).employeeId;
      const rows = await tx.sensitiveAccess.findMany({
        where: {
          OR: [{ entityType: 'User', entityId: subject }, ...(employeeId ? [{ subjectEmployeeId: employeeId }] : [])],
        },
        orderBy: { occurredAt: 'asc' },
        take: 50_000,
      });
      // Review 05, decision 9 (F-34): access to a personnel document not shown to the person (internal, or a
      // warning not marked for them) is left out of their own export; it stays in the access log for Central.
      const hiddenDocuments = new Set(
        (
          await tx.personnelDocument.findMany({
            where: {
              id: { in: rows.filter((row) => row.entityType === 'PersonnelDocument' && row.entityId).map((row) => row.entityId as string) },
              visibility: { not: 'EMPLOYEE_VISIBLE' },
            },
            select: { id: true },
          })
        ).map((row) => row.id),
      );
      const lines: string[][] = [];
      for (const row of rows) {
        if (row.entityType === 'PersonnelDocument' && row.entityId && hiddenDocuments.has(row.entityId)) continue;
        lines.push([at(row.occurredAt), await people.label(row.userId), row.accessType, row.fieldKey ?? '', row.permissionKey ?? '']);
      }
      return { tables: [{ sheet: 'Zugriffe', header: HEADERS[lang].Zugriffe as string[], rows: lines }], files: [] };
    }
  }
}

/** `platform/csv.ts`; EX-6: a cell that could be a formula is written as text. */
const csvOf = (header: string[], rows: string[][]) => csvFile([header, ...rows]);

async function finish(jobId: string, data: Prisma.ExportJobUpdateInput): Promise<void> {
  await withScope(systemScope('person export: run'), (tx) => tx.exportJob.update({ where: { id: jobId }, data }));
}

async function tell(
  job: { id: string; requestedById: string },
  event: 'exports.export.ready' | 'exports.export.failed',
  params: Record<string, string>,
) {
  await withScope(systemScope('person export: tell'), (tx) =>
    notify(tx, {
      event,
      recordType: 'ExportJob',
      recordId: job.id,
      unitId: null,
      recipients: { users: [job.requestedById] },
      actorUserId: null,
      params,
      dedupeKey: `${event}:${job.id}`,
    }),
  );
}

/** DX-2 to DX-4: the job `exports.run` for an export of kind `person`. */
export async function runPersonExport(jobId: string): Promise<{ rows: number; state: string }> {
  const job = await withScope(systemScope('person export: run'), (tx) => tx.exportJob.findUnique({ where: { id: jobId } }));
  if (!job || job.status !== 'QUEUED') return { rows: 0, state: job?.status ?? 'missing' };
  await finish(jobId, { status: 'RUNNING', startedAt: new Date() });
  const parameters = job.parameters as unknown as Parameters;
  const href = `/settings/users/${parameters.subjectUserId}/export`;
  try {
    // The asker must still hold the right when it runs (as every export: rights rebuilt, never stored).
    const ctx = await buildAuthContext(job.requestedById);
    const held = ctx.grants.group.get(EXPORT_RIGHT);
    if (!held || held.missing.length > 0 || held.scopes.length === 0)
      throw new AppError('PERMISSION_DENIED', 403, 'The right was taken away.');
    const lang = languageIn(T, ctx.principal.locale) as Lang;
    const subject = await withScope(systemScope('person export: run'), (tx) =>
      tx.user.findUniqueOrThrow({ where: { id: parameters.subjectUserId }, select: { displayName: true, lastName: true } }),
    );
    const tables: Table[] = [];
    const files: PartResult['files'] = [];
    let done = 0;
    for (const part of parameters.parts) {
      const result = await withScope(systemScope(`person export of one person: ${part}`), (tx) =>
        collect(tx, part, parameters.subjectUserId, lang, new People(tx, parameters.subjectUserId, lang)),
      );
      tables.push(...result.tables);
      files.push(...result.files);
      done += 1;
      const state = await withScope(systemScope('person export: run'), async (tx) => {
        const fresh = await tx.exportJob.findUniqueOrThrow({ where: { id: jobId }, select: { status: true } });
        if (fresh.status === 'RUNNING') await tx.exportJob.update({ where: { id: jobId }, data: { rowsDone: done } });
        return fresh.status;
      });
      if (state === 'CANCELLED') return { rows: done, state };
    }
    const now = new Date();
    const date = berlinDate(now);
    const sheetName = (sheet: string) => (lang === 'en' ? (SHEET_EN[sheet] ?? sheet) : sheet).slice(0, 31);
    const entries: Record<string, Uint8Array> = {};
    const t = T[lang];
    entries['README.txt'] = strToU8(
      t.readme
        .join('\r\n')
        .replace('{name}', subject.displayName)
        .replace('{date}', date.split('-').reverse().join('.'))
        .replace('{time}', berlinTime(now))
        .replace('{reason}', parameters.reason ?? (parameters.requestId ? `#${parameters.requestId.slice(-8)}` : ''))
        .replace('{parts}', parameters.parts.map((part) => t.parts[part]).join(', ')),
    );
    if (parameters.tableFormat === 'XLSX') {
      const workbook = await writeXlsxFile(
        tables.map((table) => ({
          sheet: sheetName(table.sheet),
          data: [
            table.header.map((value) => ({ value, fontWeight: 'bold' as const })),
            ...table.rows.map((row) => row.map((value) => ({ value }))),
          ],
          stickyRowsCount: 1,
        })),
      ).toBuffer();
      entries['daten.xlsx'] = new Uint8Array(workbook);
    } else {
      for (const table of tables) entries[`tabellen/${safe(sheetName(table.sheet))}.csv`] = new Uint8Array(csvOf(table.header, table.rows));
    }
    for (const file of files) entries[file.path] = file.bytes;
    const bytes = Buffer.from(zipSync(entries, { level: 6 }));
    // Review 05, F-38: the file name names no person (it shows in lists and in the messages about the export).
    const name = `datenexport-${jobId.slice(-8)}-${date}.zip`;
    const key = `exports/${job.requestedById}/${jobId}/${name}`;
    await fileStorage().put(key, bytes);
    const keepDays = await withScope(systemScope('person export: run'), (tx) => getSetting(tx, ADMIN_SETTINGS.dataExportFileValidityDays));
    const expiresAt = new Date(Date.now() + keepDays * 86_400_000);
    await finish(jobId, {
      status: 'READY',
      rowsDone: done,
      storageKey: key,
      fileName: name,
      sizeBytes: bytes.length,
      finishedAt: new Date(),
      expiresAt,
    });
    await tell(job, 'exports.export.ready', { name, date: berlinDate(expiresAt).split('-').reverse().join('.'), href });
    return { rows: done, state: 'READY' };
  } catch (error) {
    logger.warn({ jobId, err: error }, 'person export failed');
    const reason = error instanceof AppError ? error.code : 'INTERNAL_ERROR';
    await finish(jobId, { status: 'FAILED', error: reason, finishedAt: new Date() });
    await tell(job, 'exports.export.failed', { name: 'datenexport.zip', href });
    return { rows: 0, state: 'FAILED' };
  }
}
