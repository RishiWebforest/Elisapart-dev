// Builds the demo database from scratch and fills it (pnpm demo:setup; with --client the client demo). The demo has its own
// database (elisapart_demo), so the dev database is never touched. Its settings are written to
// ../../.env.demo (git-ignored) from .env.development: same roles and passwords, other database.
// Destroys what the demo database held; refuses any database whose name does not contain "demo".
// Needs the local PostgreSQL superuser like db:setup-local (PG_SUPERUSER_URL to override).
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'dotenv';
import pg from 'pg';
import { generateVAPIDKeys } from 'web-push';

// `--client` (pnpm demo:client-setup, docs/plans/gastromatic-demo.md): the client demo, invented people shaped
// like the client's staff, in a database of its own; the demo above stays as it is.
const CLIENT = process.argv.includes('--client');
const DATABASE = CLIENT ? 'elisapart_demo_client' : 'elisapart_demo';
const ORIGIN = CLIENT ? 'http://localhost:3300' : 'http://localhost:3200';
const root = resolve(import.meta.dirname, '../../..');
const envFile = resolve(root, CLIENT ? '.env.demo-client' : '.env.demo');

const dev = parse(readFileSync(resolve(root, '.env.development')));
const withDatabase = (url: string | undefined) => {
  if (!url) throw new Error('.env.development has no database URL');
  const next = new URL(url);
  next.pathname = `/${DATABASE}`;
  return next.toString();
};
const appUrl = withDatabase(dev.DATABASE_URL);
const ownerUrl = withDatabase(dev.DATABASE_OWNER_URL);
// Written anew each time: everything in it is derived from .env.development, except its secrets, which are new for
// each demo database (a secret is never shared with another environment): the reception phone's PIN secret (step 6,
// part 3: the demo gives PINs, and the PINs of the database before go with it) and the push key pair (review 11 F-39:
// the devices of the database before subscribe again).
const pinPepper = randomBytes(32).toString('base64url');
process.env.KIOSK_PIN_PEPPER = pinPepper;
const push = generateVAPIDKeys();
{
  writeFileSync(
    envFile,
    [
      CLIENT
        ? '# The client demo database (pnpm demo:client-setup rebuilds it, pnpm demo:client starts the portal on it).'
        : '# The demo database (pnpm demo:setup rebuilds it, pnpm demo starts the portal on it).',
      `DATABASE_URL=${appUrl}`,
      `DATABASE_OWNER_URL=${ownerUrl}`,
      `APP_ORIGIN=${ORIGIN}`,
      `LOG_LEVEL=${dev.LOG_LEVEL ?? 'info'}`,
      // E-mails (invitations, reset links) are written to the folder .mail/ instead of being sent.
      'MAIL_TRANSPORT=file',
      // The reception phone's PIN secret, made for this database by the setup.
      `KIOSK_PIN_PEPPER=${pinPepper}`,
      // The push key pair, made for this database by the setup; the subject (not a secret) as in the development file.
      `VAPID_PUBLIC_KEY=${push.publicKey}`,
      `VAPID_PRIVATE_KEY=${push.privateKey}`,
      `VAPID_SUBJECT=${dev.VAPID_SUBJECT ?? 'mailto:push@elisapart.invalid'}`,
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
}

const ident = (value: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(value)) throw new Error(`unexpected identifier: ${value}`);
  return `"${value}"`;
};
const owner = new URL(ownerUrl);
const admin = new pg.Client({ connectionString: process.env.PG_SUPERUSER_URL ?? 'postgresql:///postgres' });
await admin.connect();
try {
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [DATABASE]);
  if (!exists.rowCount) await admin.query(`CREATE DATABASE ${ident(DATABASE)} OWNER ${ident(owner.username)}`);
  await admin.query(`ALTER DATABASE ${ident(DATABASE)} SET timezone TO 'UTC'`);
  await admin.query(`REVOKE ALL ON DATABASE ${ident(DATABASE)} FROM PUBLIC`);
  await admin.query(`GRANT CONNECT ON DATABASE ${ident(DATABASE)} TO ${ident(new URL(appUrl).username)}`);
} finally {
  await admin.end();
}

// Everything below runs against the demo database only.
process.env.DATABASE_URL = appUrl;
process.env.DATABASE_OWNER_URL = ownerUrl;
process.env.APP_ORIGIN = ORIGIN;
process.env.MAIL_TRANSPORT = 'memory';
process.env.LOG_LEVEL = 'warn';
if (!new URL(ownerUrl).pathname.includes('demo')) throw new Error('refusing: not a demo database');

const pool = new pg.Pool({ connectionString: ownerUrl, max: 1 });
try {
  await pool.query(`
    DROP SCHEMA IF EXISTS pgboss CASCADE;
    DROP SCHEMA IF EXISTS audit_parts CASCADE;
    DROP SCHEMA IF EXISTS audit CASCADE;
    DROP SCHEMA IF EXISTS app CASCADE;
    DROP SCHEMA IF EXISTS public CASCADE;
    CREATE SCHEMA public;
  `);
} finally {
  await pool.end();
}
execFileSync('prisma', ['migrate', 'deploy'], { stdio: 'inherit', env: process.env });
const { setupJobs, stopSenderBoss } = await import('../src/platform/jobs');
const { seedCatalogue } = await import('../src/platform/rights/seed');
await setupJobs(ownerUrl);
await seedCatalogue(ownerUrl);

const summary = CLIENT
  ? await (async () => {
      const { seedClientDemo, CLIENT_DEMO_PASSWORD } = await import('./demo-client-data');
      const made = await seedClientDemo();
      return {
        hotels: 1,
        accounts: made.accounts,
        employees: made.employees,
        tasks: made.tasks,
        people: made.people,
        pins: made.pins,
        password: CLIENT_DEMO_PASSWORD,
      };
    })()
  : await (async () => {
      const { seedDemo, DEMO_PASSWORD } = await import('./demo-data');
      return { ...(await seedDemo()), password: DEMO_PASSWORD };
    })();
// Slice 2f: the demo's records in the search (the seed writes no search jobs of its own to wait for).
const { reindexSearch } = await import('../src/platform/search/index.service');
await reindexSearch();
const { disconnectDb } = await import('../src/db/client');
await stopSenderBoss();
await disconnectDb();

process.stdout.write(
  [
    '',
    `Demo database ${DATABASE} is ready: ${summary.hotels} hotels, ${summary.accounts} accounts, ${summary.employees} employees, ${summary.tasks} tasks.`,
    CLIENT
      ? `Start the portal on it with: pnpm demo:client   (${ORIGIN}; pnpm demo:client:worker for the background jobs)`
      : `Start the portal on it with: pnpm demo   (${ORIGIN}; pnpm demo:worker for the background jobs)`,
    `Every account signs in with the password: ${summary.password}`,
    ...summary.people.map((p) => `  ${p.email.padEnd(38)} ${p.what}`),
    'Reception phone PINs (register the phone at /kiosk/setup, signed in as the hotel director):',
    ...summary.pins.map((p) => `  ${p.name.padEnd(38)} ${p.pin}`),
    '',
  ].join('\n'),
);
