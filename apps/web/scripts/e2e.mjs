// Runs the end-to-end suite: starts the built app on port 3918 against the test database and a worker
// for the notification queue, waits for the app, runs Playwright, and always stops exactly the two
// processes it started (process groups), never anything else on that port. Usage: pnpm e2e (builds first).
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const PORT = 3918;
const ORIGIN = `http://localhost:${PORT}`;
const web = resolve(import.meta.dirname, '..');
const bin = (name) => resolve(web, 'node_modules/.bin', name);

// Files of the test run (slice 2c): a folder of their own, emptied at the start; both processes use it.
const FILES_DIR = resolve(web, 'e2e/.files');
rmSync(FILES_DIR, { recursive: true, force: true });
const FILES = { FILES_STORAGE: 'local', FILES_DIR, FILES_SCANNER: 'memory' };

const server = spawn(bin('dotenv'), ['run', '-q', '-f', '../../.env.test', '--', bin('next'), 'start', '-p', String(PORT)], {
  cwd: web,
  env: { ...process.env, ...FILES, APP_ORIGIN: ORIGIN, MAIL_TRANSPORT: 'memory', PUSH_TRANSPORT: 'memory', LOG_LEVEL: 'warn' },
  detached: true, // own process group, so the whole tree can be stopped
  stdio: ['ignore', 'inherit', 'inherit'],
});
// The worker, for the notification queue only (slice 2b): messages reach the Info Board as they would
// in use, and no timed job of the real schedule touches the tests' data. It starts once Playwright's
// global setup has rebuilt the database (the setup writes SETUP_DONE), in a process group of its own.
const SETUP_DONE = resolve(web, 'e2e/.setup-done');
rmSync(SETUP_DONE, { force: true });
let worker = null;
const startWorker = () => {
  const workerDir = resolve(web, '../worker');
  worker = spawn(bin('dotenv'), ['run', '-q', '-f', '../../.env.test', '--', resolve(workerDir, 'node_modules/.bin/tsx'), 'src/main.ts'], {
    cwd: workerDir,
    env: {
      ...process.env,
      ...FILES,
      WORKER_QUEUES: 'notifications.fanout,files.scan,files.process,exports.run,search.index,imports.validate,imports.execute',
      // Review 06, F-20: the worker takes few connections, so the app server keeps its pool for the browser.
      DATABASE_POOL_MAX: '4',
      MAIL_TRANSPORT: 'memory',
      PUSH_TRANSPORT: 'memory',
      LOG_LEVEL: 'warn',
    },
    detached: true,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
};
const waitForSetup = setInterval(() => {
  if (existsSync(SETUP_DONE)) {
    clearInterval(waitForSetup);
    startWorker();
  }
}, 200);

const signal = (sig) => {
  for (const child of [server, worker].filter(Boolean)) {
    try {
      process.kill(-child.pid, sig);
    } catch {
      // already gone
    }
  }
};
const stop = () => {
  clearInterval(waitForSetup);
  signal('SIGTERM');
};
const alive = (child) => {
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch {
    return false;
  }
};
/**
 * Review 06 (the long wait of 1 Dec): our own server and worker must be gone before the run ends, or they
 * hold locks on the test database while the next `pnpm check` runs. Only the processes this script started.
 */
const stopAndWait = async () => {
  stop();
  for (let i = 0; i < 40 && [server, worker].filter(Boolean).some(alive); i += 1) await new Promise((r) => setTimeout(r, 250));
  const left = [server, worker].filter(Boolean).filter(alive);
  if (left.length > 0) {
    process.stderr.write(`e2e: ${left.length} process(es) of this run still running after 10 s; stopping them now\n`);
    signal('SIGKILL');
  }
};
process.on('exit', stop);
// Review 07, F-21: after Ctrl-C (or a stop from outside) the run also waits until its own server and worker
// are gone, as at a normal end, so none of them holds the test database for the next command.
let stopping = false;
/** The Playwright run, once started: it is told to stop too (a terminal tells it anyway; a stop from outside does not). */
let tests = null;
for (const [sig, exitCode] of [
  ['SIGINT', 130],
  ['SIGTERM', 143],
]) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    tests?.kill(sig);
    void stopAndWait().finally(() => process.exit(exitCode));
  });
}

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
  tests = run;
  run.on('exit', (exitCode) => done(exitCode ?? 1));
});
await stopAndWait();
process.exit(code);
