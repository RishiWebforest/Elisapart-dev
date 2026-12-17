// The fixed parts of the file service (slice 2c): the kinds of file the portal knows, and the data
// categories files are kept by. Code is the source; `seedCatalogue` writes the categories into
// `retention_categories` when migrations run, and the app only reads them.

/** A kind of file the portal recognises by its content (UP-1). */
export interface FileKind {
  key: FileKindKey;
  /** What the portal sends as Content-Type. */
  mime: string;
  /** Name endings that fit this kind (lower case, with the dot). */
  endings: readonly string[];
  /** The portal can make pictures of it (PV-1). */
  preview: 'image' | 'pdf' | 'svg' | null;
  /** The icon the screens show for it. */
  icon: 'image' | 'pdf' | 'document' | 'sheet';
}

export const FILE_KIND_KEYS = ['pdf', 'jpeg', 'png', 'webp', 'docx', 'xlsx', 'csv', 'svg'] as const;
export type FileKindKey = (typeof FILE_KIND_KEYS)[number];

export const FILE_KINDS: Record<FileKindKey, FileKind> = {
  pdf: { key: 'pdf', mime: 'application/pdf', endings: ['.pdf'], preview: 'pdf', icon: 'pdf' },
  jpeg: { key: 'jpeg', mime: 'image/jpeg', endings: ['.jpg', '.jpeg'], preview: 'image', icon: 'image' },
  png: { key: 'png', mime: 'image/png', endings: ['.png'], preview: 'image', icon: 'image' },
  webp: { key: 'webp', mime: 'image/webp', endings: ['.webp'], preview: 'image', icon: 'image' },
  docx: {
    key: 'docx',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    endings: ['.docx'],
    preview: null,
    icon: 'document',
  },
  xlsx: {
    key: 'xlsx',
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    endings: ['.xlsx'],
    preview: null,
    icon: 'sheet',
  },
  csv: { key: 'csv', mime: 'text/csv', endings: ['.csv'], preview: null, icon: 'sheet' },
  // Logos only (LG-1): never handed out as it is, only as a picture made from it.
  svg: { key: 'svg', mime: 'image/svg+xml', endings: ['.svg'], preview: 'svg', icon: 'image' },
};

export const kindOfMime = (mime: string): FileKind | undefined => Object.values(FILE_KINDS).find((kind) => kind.mime === mime);

export interface RetentionCategoryDef {
  key: string;
  label: { de: string; en: string };
  anchor: 'RECORD_CLOSED' | 'FISCAL_YEAR_END' | 'EMPLOYEE_EXIT' | 'CREATED' | 'VALID_UNTIL';
  action: 'DELETE' | 'ANONYMISE';
  /** Slice 2f (D-9): the period in years, from OQ-25 (our proposal where OQ-25 is silent). */
  years: number;
  /** Slice 2f (D-9): the shortest period allowed; the default until the tax adviser names others (OQ-25). */
  minimumYears: number;
}

/**
 * The data categories (data model RetentionCategory; OQ-25). Periods (slice 2f, decision D-9) are the
 * settings `retention.period.<key>`; the run comes with step 3 (D-13). `emergency-incidents` waits for
 * OQ-126. `general` is for files whose place names no category. The personnel file and time records are
 * anonymised, not deleted: former employees stay referenced (spec §23, p. 43; D-9).
 */
export const RETENTION_CATEGORIES: readonly RetentionCategoryDef[] = [
  {
    key: 'accounting',
    label: { de: 'Buchhaltung', en: 'Accounting' },
    anchor: 'FISCAL_YEAR_END',
    action: 'DELETE',
    years: 10,
    minimumYears: 10,
  },
  { key: 'payroll', label: { de: 'Lohn', en: 'Payroll' }, anchor: 'FISCAL_YEAR_END', action: 'DELETE', years: 10, minimumYears: 10 },
  {
    key: 'personnel-file',
    label: { de: 'Personalakte', en: 'Personnel file' },
    anchor: 'EMPLOYEE_EXIT',
    action: 'ANONYMISE',
    years: 3,
    minimumYears: 3,
  },
  {
    key: 'time-records',
    label: { de: 'Zeiterfassung', en: 'Time records' },
    anchor: 'EMPLOYEE_EXIT',
    action: 'ANONYMISE',
    years: 3,
    minimumYears: 3,
  },
  { key: 'tasks', label: { de: 'Aufgaben', en: 'Tasks' }, anchor: 'RECORD_CLOSED', action: 'DELETE', years: 2, minimumYears: 2 },
  { key: 'notices', label: { de: 'Mitteilungen', en: 'Notices' }, anchor: 'RECORD_CLOSED', action: 'DELETE', years: 2, minimumYears: 2 },
  { key: 'audit', label: { de: 'Protokolle', en: 'Audit' }, anchor: 'CREATED', action: 'ANONYMISE', years: 10, minimumYears: 10 },
  { key: 'comments', label: { de: 'Kommentare', en: 'Comments' }, anchor: 'RECORD_CLOSED', action: 'DELETE', years: 2, minimumYears: 2 },
  { key: 'media', label: { de: 'Medien', en: 'Media' }, anchor: 'CREATED', action: 'DELETE', years: 10, minimumYears: 10 },
  { key: 'general', label: { de: 'Allgemein', en: 'General' }, anchor: 'CREATED', action: 'DELETE', years: 10, minimumYears: 10 },
];

/**
 * The values the list `document-type` starts with (slice 2c, D-11): written once, when the list has no
 * values yet; after that they belong to the Super Admin like any value. The personnel file's types come
 * with step 3.
 */
export const STARTER_DOCUMENT_TYPES: ReadonlyArray<{ code: string; de: string; en: string; retentionCategory: string | null }> = [
  { code: 'photo', de: 'Foto', en: 'Photo', retentionCategory: null },
  { code: 'document', de: 'Dokument', en: 'Document', retentionCategory: null },
  { code: 'proof', de: 'Nachweis', en: 'Proof', retentionCategory: null },
  { code: 'protocol', de: 'Protokoll', en: 'Protocol', retentionCategory: null },
  { code: 'logo', de: 'Logo', en: 'Logo', retentionCategory: 'media' },
  { code: 'other', de: 'Sonstiges', en: 'Other', retentionCategory: null },
];

/**
 * The document types of the personnel file (build step 3, part 2): written by the seed, each once, by its
 * code (the list of document types usually has values already). After that the Super Admin keeps them.
 */
export const STARTER_PERSONNEL_TYPES: ReadonlyArray<{
  code: string;
  de: string;
  en: string;
  sensitivity: 'NORMAL' | 'DISCIPLINARY';
  requiredAtOnboarding: boolean;
  validity: 'NONE' | 'OPTIONAL';
}> = [
  {
    code: 'arbeitsvertrag',
    de: 'Arbeitsvertrag',
    en: 'Employment contract',
    sensitivity: 'NORMAL',
    requiredAtOnboarding: true,
    validity: 'NONE',
  },
  {
    code: 'personalstammblatt',
    de: 'Personalstammblatt',
    en: 'Personnel data sheet',
    sensitivity: 'NORMAL',
    requiredAtOnboarding: true,
    validity: 'NONE',
  },
  {
    code: 'vertragsaenderung',
    de: 'Vertragsänderung',
    en: 'Contract amendment',
    sensitivity: 'NORMAL',
    requiredAtOnboarding: false,
    validity: 'NONE',
  },
  { code: 'abmahnung', de: 'Abmahnung', en: 'Formal warning', sensitivity: 'DISCIPLINARY', requiredAtOnboarding: false, validity: 'NONE' },
  {
    code: 'schulungsnachweis',
    de: 'Schulungsnachweis',
    en: 'Training certificate',
    sensitivity: 'NORMAL',
    requiredAtOnboarding: false,
    validity: 'OPTIONAL',
  },
  {
    code: 'lohnbuero-bescheinigung',
    de: 'Bescheinigung vom Lohnbüro',
    en: 'Certificate from the payroll office',
    sensitivity: 'NORMAL',
    requiredAtOnboarding: false,
    validity: 'NONE',
  },
  {
    code: 'personalunterlage-sonstige',
    de: 'Sonstige Personalunterlage',
    en: 'Other personnel document',
    sensitivity: 'NORMAL',
    requiredAtOnboarding: false,
    validity: 'NONE',
  },
];
/** Step 4: the area types the list `area-type` starts with (written once, while the list has no values). */
export const STARTER_AREA_TYPES: ReadonlyArray<{ code: string; de: string; en: string }> = [
  { code: 'lobby', de: 'Lobby', en: 'Lobby' },
  { code: 'rezeption', de: 'Rezeption', en: 'Reception' },
  { code: 'flur', de: 'Flur', en: 'Corridor' },
  { code: 'treppenhaus', de: 'Treppenhaus', en: 'Stairwell' },
  { code: 'aufzug', de: 'Aufzug', en: 'Lift' },
  { code: 'technikraum', de: 'Technikraum', en: 'Technical room' },
  { code: 'garage', de: 'Garage', en: 'Garage' },
  { code: 'aussenbereich', de: 'Außenbereich', en: 'Outdoor area' },
  { code: 'waescherei', de: 'Wäscherei', en: 'Laundry' },
  { code: 'lager', de: 'Lager', en: 'Storage' },
];

/** The type the payroll office files its certificates under (PF-5). */
export const PAYROLL_CERTIFICATE_TYPE = 'lohnbuero-bescheinigung';

/**
 * The working-time models the list `working-time-model` starts with (step 3, part 1; OQ-20): written once,
 * when the list has no values yet; after that the Super Admin keeps them (and hotels add their part-time
 * models as local values). Leave days are the proposed default (OQ-121), changed on the value.
 */
export const STARTER_WORKING_TIME_MODELS: ReadonlyArray<{
  code: string;
  de: string;
  en: string;
  weeklyMinutes: number;
  workdays: number;
  leaveDays: number;
}> = [
  { code: 'vz40', de: 'Vollzeit 40 h · 5 Tage', en: 'Full time 40 h · 5 days', weeklyMinutes: 2400, workdays: 5, leaveDays: 30 },
  { code: 'vz48', de: 'Vollzeit 48 h · 6 Tage', en: 'Full time 48 h · 6 days', weeklyMinutes: 2880, workdays: 6, leaveDays: 30 },
];

/** Build step 5 (decision 9): the starter shift models, written once as central values; each hotel adapts them. */
export const STARTER_SHIFT_MODELS: ReadonlyArray<{
  code: string;
  de: string;
  en: string;
  startTime: string;
  endTime: string;
  colour: string;
}> = [
  { code: 'frueh', de: 'Früh', en: 'Early', startTime: '06:30', endTime: '14:30', colour: 'blue' },
  { code: 'spaet', de: 'Spät', en: 'Late', startTime: '14:00', endTime: '22:00', colour: 'teal' },
  { code: 'housekeeping', de: 'Housekeeping', en: 'Housekeeping', startTime: '08:00', endTime: '16:00', colour: 'green' },
];

/** Build step 6, part 2 (TIME-19): the starter temporary statuses, written once as central values. */
export const STARTER_PRESENCE_STATUSES: ReadonlyArray<{ code: string; de: string; en: string }> = [
  { code: 'besprechung', de: 'Besprechung', en: 'Meeting' },
  { code: 'schulung', de: 'Schulung', en: 'Training' },
  { code: 'aussentermin', de: 'Außentermin', en: 'External appointment' },
];
