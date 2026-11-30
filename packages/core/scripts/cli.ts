// Operator commands. Usage (development): pnpm cli bootstrap --central ZEN "Elisapart Zentrale" \
//   --hotel POT "Elisapart – Apartments am Sommerschloss" --short Potsdam \
//   --admin name@example.com "First" "Last"
// Every part is optional: `--hotel` alone adds a hotel, `--admin` alone invites another Super Admin
// or prints a fresh link for one who has not signed in yet.
//
// `pnpm cli ops backup-run --kind database --state succeeded --started <ISO> --finished <ISO> …` reports a
// backup run (slice 2h, decision D-9): the hosting side calls it after every backup. System status shows
// it; a failed run tells system administration.
import { disconnectDb } from '../src/db/client';
import { bootstrap, type BootstrapInput } from '../src/modules/auth/bootstrap';
import { recordBackupRun } from '../src/platform/backups/backups.service';
import { BACKUP_RUN_USAGE, parseBackupRunArgs } from '../src/platform/backups/command';
import { AppError } from '../src/platform/errors';
import { stopSenderBoss } from '../src/platform/jobs';

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'ops') {
  if (rest[0] !== 'backup-run') fail(BACKUP_RUN_USAGE);
  let parsed: ReturnType<typeof parseBackupRunArgs>;
  try {
    parsed = parseBackupRunArgs(rest.slice(1));
  } catch (error) {
    fail(`${error instanceof Error ? error.message : String(error)}\n${BACKUP_RUN_USAGE}`);
  }
  try {
    const { id, ...input } = parsed;
    const run = await recordBackupRun(input, id);
    process.stdout.write(`Backup run recorded: ${run.kind} ${run.state} ${run.finishedAt} (${run.id})\n`);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    process.exitCode = 1;
    process.stderr.write(`${error.details.map((detail) => `${detail.field}: ${detail.message}`).join('; ') || error.message}\n`);
  } finally {
    await stopSenderBoss();
    await disconnectDb();
  }
  process.exit();
}
if (command !== 'bootstrap')
  fail(
    'Usage: pnpm cli bootstrap [--central CODE "Name"] [--hotel CODE "Name" [--short "Short name"]] [--admin email "First" "Last"]\n' +
      BACKUP_RUN_USAGE,
  );

const input: BootstrapInput = {};
const args = [...rest];
const take = (flag: string, count: number): string[] => {
  const values = args.splice(0, count);
  if (values.length < count || values.some((value) => value.startsWith('--'))) fail(`${flag} needs ${count} values`);
  return values;
};
while (args.length) {
  const flag = args.shift();
  if (flag === '--central') {
    const [code, name] = take(flag, 2) as [string, string];
    input.central = { code, name };
  } else if (flag === '--hotel') {
    const [code, name] = take(flag, 2) as [string, string];
    input.hotel = { code, name };
  } else if (flag === '--short') {
    if (!input.hotel) fail('--short belongs after --hotel');
    input.hotel.shortName = take(flag, 1)[0];
  } else if (flag === '--admin') {
    const [email, firstName, lastName] = take(flag, 3) as [string, string, string];
    input.admin = { email, firstName, lastName };
  } else fail(`unknown argument ${flag}`);
}
for (const unit of [input.central, input.hotel])
  if (unit && !/^[A-Z]{3}$/.test(unit.code)) fail(`unit code "${unit.code}" must be three capital letters`);
if (input.admin && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.admin.email)) fail(`"${input.admin.email}" is not an e-mail address`);

try {
  const result = await bootstrap(input);
  const lines = [
    ...(result.centralId ? [`Central: ${result.centralId}`] : []),
    ...(result.hotelId ? [`Hotel: ${result.hotelId}`] : []),
    ...(result.admin ? [`Super Admin: ${result.admin.userId}${result.admin.created ? ' (created)' : ''}`] : []),
    ...(result.admin?.invitationLink
      ? [
          '',
          'Invitation link (works once; open it in the browser to set a passkey or password):',
          result.admin.invitationLink,
          `valid until ${result.admin.validUntil?.toISOString()}`,
        ]
      : []),
    ...result.notes.map((note) => `note: ${note}`),
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
} finally {
  await stopSenderBoss();
  await disconnectDb();
}
