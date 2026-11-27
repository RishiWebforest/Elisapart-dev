// Where files can go (slice 2c, rule FL-2): one declaration in code per record type and purpose. A file
// has no rights of its own (X-11): the place answers who may see the record, who may add files and who
// manages them. A module that wants files on its records adds a place here.
import type { Tx } from '../../db/scope';
import { AppError } from '../errors';
import type { RecordType } from '../registry/record-types';
import type { AuthContext } from '../rights/engine/types';
import type { FileKindKey } from './catalogue';

/** A record as the file service sees it. Loading it throws `NOT_FOUND` when the reader may not see it. */
export interface PlaceRecord {
  unitId: string;
  /** How the record is named in messages ("POT-TSK-2026-00042 · Linen stock check"). */
  label: string;
  /** The record's page, for "linked to" in the viewer; null when it has none. */
  href: string | null;
  /** Files may be added now (a closed task takes none). */
  open: boolean;
  /** The reader manages the record: may remove any file and change its facts. */
  manage: boolean;
}

export interface FilePlace {
  recordType: RecordType;
  purpose: string;
  /** Several files, or exactly one (a logo). */
  many: boolean;
  /** Kinds allowed here; without it the central setting `files.upload.allowedTypes`. */
  kinds?: readonly FileKindKey[];
  retentionCategory: string;
  module: string;
  load(tx: Tx, ctx: AuthContext, recordId: string): Promise<PlaceRecord>;
}

const PLACES: readonly FilePlace[] = [
  {
    // D-1: photos and documents on a task, for everyone who may see it, while it is open.
    recordType: 'Task',
    purpose: 'attachment',
    many: true,
    retentionCategory: 'tasks',
    module: 'tasks',
    async load(tx, ctx, recordId) {
      // Imported here: tasks are a module, the file service a platform service (no cycle at load time).
      const { taskForFiles } = await import('../../modules/tasks/tasks.service');
      return { ...(await taskForFiles(tx, ctx, recordId)), href: `/tasks/${recordId}` };
    },
  },
];

export function placeOf(recordType: string, purpose: string): FilePlace {
  const place = PLACES.find((entry) => entry.recordType === recordType && entry.purpose === purpose);
  // A place that is not declared is treated like a record that does not exist.
  if (!place) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
  return place;
}

export const hasPlace = (recordType: string, purpose: string): boolean =>
  PLACES.some((entry) => entry.recordType === recordType && entry.purpose === purpose);
