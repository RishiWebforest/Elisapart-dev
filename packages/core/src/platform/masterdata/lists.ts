// The catalogue of governed lists (PLAT-61, PLAT-62; data model: MasterList). Code is the source: the
// rows of `master_lists` are written from here when migrations run (`seedCatalogue`), and the app role
// only reads them. A module that needs a list adds it here; a module that uses a list's values on its
// records names the column in `uses` (rule MD-9), so "used" can be counted and a merge can move them.

export interface MasterListUse {
  /** Table and column that hold the id of a value of this list. */
  table: string;
  column: string;
  /** What the rows are, for the sentence "used by 3 employees": a key of the `masterdata` texts. */
  noun: string;
  /**
   * The table has no hotel of its own; its rows belong to a person (`employee_id`), and they count in the
   * hotels of the person's assignments (review 05, F-13: `employee_terms`).
   */
  hotelThroughEmployee?: true;
}

export interface MasterListDef {
  key: string;
  label: { de: string; en: string };
  module: string;
  /** GENERIC: values in `master_values`. OWN_TABLE: the list has a table and a screen of its own. */
  storage: 'GENERIC' | 'OWN_TABLE';
  /** A hotel may add values of its own (marked local, mapped to a central value). */
  allowsLocal: boolean;
  /** Local additions are reviewed by Central (OQ-76: system administration, proposed default). */
  reviewLocal: boolean;
  uses: readonly MasterListUse[];
  /** OWN_TABLE: where the list is kept. */
  screen?: string;
}

export const MASTER_LISTS: readonly MasterListDef[] = [
  {
    key: 'department',
    label: { de: 'Abteilungen', en: 'Departments' },
    module: 'hr',
    storage: 'OWN_TABLE',
    allowsLocal: false,
    reviewLocal: false,
    uses: [],
    screen: '/admin/employees?tab=departments',
  },
  {
    key: 'employee-function',
    label: { de: 'Funktionen', en: 'Functions' },
    module: 'hr',
    storage: 'GENERIC',
    allowsLocal: true,
    reviewLocal: true,
    // E-10: the function of an employee's assignment to a hotel.
    uses: [{ table: 'employee_units', column: 'function_value_id', noun: 'employees' }],
  },
  {
    // Slice 2c (D-11, DT-1): the kind of a document; its file rules are in `document_types`.
    key: 'document-type',
    label: { de: 'Dokumenttypen', en: 'Document types' },
    module: 'platform',
    storage: 'GENERIC',
    allowsLocal: true,
    reviewLocal: true,
    // Review 05, F-34: a merge moves the personnel documents with their files.
    uses: [
      { table: 'files', column: 'document_type_id', noun: 'files' },
      { table: 'personnel_documents', column: 'document_type_id', noun: 'personnel-documents' },
    ],
  },
  {
    // Step 3, part 1: a working-time model (40 h, 48 h, a hotel's part-time model); its values are in
    // `working_time_models`.
    key: 'working-time-model',
    label: { de: 'Arbeitszeitmodelle', en: 'Working-time models' },
    module: 'hr',
    storage: 'GENERIC',
    allowsLocal: true,
    reviewLocal: true,
    uses: [{ table: 'employee_terms', column: 'working_time_model_id', noun: 'employees', hotelThroughEmployee: true }],
  },
  {
    // Step 4 (PLAT-61, TECH-14): the kind of a general area of a hotel (lobby, garage, technical room…).
    key: 'area-type',
    label: { de: 'Bereichsarten', en: 'Area types' },
    module: 'admin',
    storage: 'GENERIC',
    allowsLocal: true,
    reviewLocal: true,
    uses: [{ table: 'locations', column: 'area_type_id', noun: 'locations' }],
  },
  {
    // Build step 5 (TIME-08, PLAT-64): shift models, central or a hotel's own; their times in `shift_models`.
    // A hotel's own model is not reviewed by Central (hotel-specific templates are expected, PLAT-64).
    key: 'shift-model',
    label: { de: 'Schichtmodelle', en: 'Shift models' },
    module: 'roster',
    storage: 'GENERIC',
    allowsLocal: true,
    reviewLocal: false,
    uses: [{ table: 'shifts', column: 'shift_model_value_id', noun: 'shifts' }],
  },
  {
    // Build step 6, part 2 (TIME-19): the temporary statuses a person may set ("Besprechung", "Schulung", …).
    // A hotel may add its own; they are not reviewed by Central (a hotel's own word for a meeting room is expected).
    key: 'presence-status',
    label: { de: 'Vorübergehende Status', en: 'Temporary statuses' },
    module: 'time',
    storage: 'GENERIC',
    allowsLocal: true,
    reviewLocal: false,
    uses: [{ table: 'presence_status_entries', column: 'label_value_id', noun: 'presence-statuses' }],
  },
];

export const masterList = (key: string): MasterListDef | undefined => MASTER_LISTS.find((list) => list.key === key);

/** Table and column names come from this file only; still, nothing but plain names reaches a query. */
const NAME = /^[a-z][a-z0-9_]*$/;
for (const list of MASTER_LISTS)
  for (const use of list.uses)
    if (!NAME.test(use.table) || !NAME.test(use.column))
      throw new Error(`master list ${list.key}: "${use.table}.${use.column}" is not a plain name`);
