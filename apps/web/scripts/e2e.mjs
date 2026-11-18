// Runs the end-to-end suite: starts the built app on port 3918 against the test database, waits for
// it, runs Playwright, and always stops exactly the server it started (process group), never anything
// else on that port. Usage: pnpm e2e (builds first).
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

const PORT = 3918;
const ORIGIN = `http://localhost:${PORT}`;
const web = resolve(import.meta.dirname, '..');
const bin = (name) => resolve(web, 'node_modules/.bin', name);

const server = spawn(bin('dotenv'), ['run', '-q', '-f', '../../.env.test', '--', bin('next'), 'start', '-p', String(PORT)], {
  cwd: web,
  env: { ...process.env, APP_ORIGIN: ORIGIN, MAIL_TRANSPORT: 'memory', LOG_LEVEL: 'warn' },
  detached: true, // own process group, so the whole tree can be stopped
  stdio: ['ignore', 'inherit', 'inherit'],
});
const stop = () => {
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch {
    // already gone
  }
};
process.on('exit', stop);
process.on('SIGINT', () => process.exit(130));

let ready = false;
for (let i = 0; i < 120 && !ready; i += 1) {
  await new Promise((r) => setTimeout(r, 500));
  ready = await fetch(`${ORIGIN}/api/v1/health`).then(
    (r) => r.status < 500,
    () => false,
  );
}
if (!ready) {
  process.stderr.write(`the test server did not answer on ${ORIGIN}\n`);
  process.exit(1);
}

const code = await new Promise((done) => {
  const run = spawn(bin('playwright'), ['test', ...process.argv.slice(2)], {
    cwd: web,
    env: { ...process.env, E2E_BASE_URL: ORIGIN },
    stdio: 'inherit',
  });
  run.on('exit', (exitCode) => done(exitCode ?? 1));
});
stop();
process.exit(code);
