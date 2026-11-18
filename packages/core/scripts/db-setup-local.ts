// One-time local setup: creates the roles elisapart_owner and elisapart_app and the dev and test
// databases, using the users, passwords and database names in ../../.env.development and
// ../../.env.test. Needs a local PostgreSQL superuser (default: your OS user over the socket;
// override with PG_SUPERUSER_URL). Safe to run again. AWS environments are set up separately.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'dotenv';
import pg from 'pg';

const root = resolve(import.meta.dirname, '../../..');
const files = ['.env.development', '.env.test'];
const superUrl = process.env.PG_SUPERUSER_URL ?? 'postgresql:///postgres';

const ident = (value: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(value)) throw new Error(`unexpected identifier: ${value}`);
  return `"${value}"`;
};
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

const admin = new pg.Client({ connectionString: superUrl });
await admin.connect();
try {
  for (const file of files) {
    const env = parse(readFileSync(resolve(root, file)));
    const app = new URL(env.DATABASE_URL ?? '');
    const owner = new URL(env.DATABASE_OWNER_URL ?? '');
    const database = owner.pathname.slice(1);
    if (app.pathname !== owner.pathname) throw new Error(`${file}: both URLs must name the same database`);

    for (const [user, password] of [
      [owner.username, owner.password],
      [app.username, app.password],
    ] as const) {
      const exists = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [user]);
      const verb = exists.rowCount ? 'ALTER' : 'CREATE';
      await admin.query(`${verb} ROLE ${ident(user)} LOGIN PASSWORD ${literal(decodeURIComponent(password))} NOSUPERUSER NOBYPASSRLS`);
    }
    const dbExists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
    if (!dbExists.rowCount) await admin.query(`CREATE DATABASE ${ident(database)} OWNER ${ident(owner.username)}`);
    // The database itself in UTC as well, as on AWS (RDS parameter group timezone = UTC).
    await admin.query(`ALTER DATABASE ${ident(database)} SET timezone TO 'UTC'`);
    await admin.query(`REVOKE ALL ON DATABASE ${ident(database)} FROM PUBLIC`);
    await admin.query(`GRANT CONNECT ON DATABASE ${ident(database)} TO ${ident(app.username)}`);
    process.stdout.write(`${file}: database ${database}, owner ${owner.username}, app ${app.username}\n`);
  }
} finally {
  await admin.end();
}
