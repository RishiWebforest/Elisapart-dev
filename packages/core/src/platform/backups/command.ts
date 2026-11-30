// The server command that reports a backup run (decision D-9): `pnpm cli ops backup-run …`. The hosting
// side calls it after every backup, successful or not. Reading the arguments is kept apart from the
// command so it can be tested.
import type { BackupRunInput } from './backups.service';

export const BACKUP_RUN_USAGE =
  'Usage: pnpm cli ops backup-run --kind database|files --state succeeded|failed --started <ISO time> --finished <ISO time> ' +
  '[--location "where it is kept"] [--size <bytes>] [--error "why it failed"] [--id <uuid>]';

/** The arguments after `ops backup-run`. Throws with what is wrong; the service checks the values. */
export function parseBackupRunArgs(args: readonly string[]): BackupRunInput & { id?: string } {
  const values = new Map<string, string>();
  const known = ['kind', 'state', 'started', 'finished', 'location', 'size', 'error', 'id'];
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index] ?? '';
    const value = args[index + 1];
    const name = flag.replace(/^--/, '');
    if (!flag.startsWith('--') || !known.includes(name)) throw new Error(`unknown argument ${flag}`);
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    if (values.has(name)) throw new Error(`${flag} is given twice`);
    values.set(name, value);
  }
  for (const name of ['kind', 'state', 'started', 'finished']) if (!values.has(name)) throw new Error(`--${name} is missing`);
  const size = values.get('size');
  if (size !== undefined && !/^\d{1,15}$/.test(size)) throw new Error('--size is a number of bytes');
  return {
    kind: (values.get('kind') ?? '').toUpperCase(),
    state: (values.get('state') ?? '').toUpperCase(),
    startedAt: values.get('started') ?? '',
    finishedAt: values.get('finished') ?? '',
    location: values.get('location') ?? null,
    sizeBytes: size === undefined ? null : Number(size),
    error: values.get('error') ?? null,
    ...(values.has('id') ? { id: values.get('id') } : {}),
  };
}
