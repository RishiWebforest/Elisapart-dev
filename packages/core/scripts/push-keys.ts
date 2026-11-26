// `pnpm push:keys [--subject mailto:…|https://…] <env file> …`: makes one pair of VAPID keys (the
// portal's identity towards the browsers' push services) and writes them into the env files named,
// replacing earlier VAPID lines. Run once per environment; new keys make every device subscribe again.
// The private key never leaves these files.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { generateVAPIDKeys } from 'web-push';

const args = process.argv.slice(2);
let subject = 'mailto:push@elisapart.invalid';
const files: string[] = [];
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i] ?? '';
  if (arg === '--subject') {
    i += 1;
    subject = args[i] ?? subject;
  } else files.push(arg);
}
if (files.length === 0) {
  process.stderr.write('Name the env files, e.g. pnpm push:keys ../../.env.development\n');
  process.exit(1);
}
if (!/^(mailto:|https:\/\/)/.test(subject)) {
  process.stderr.write('The subject must be a mailto: or https:// address.\n');
  process.exit(1);
}

const MARK = '# Push (pnpm push:keys)';
const keys = generateVAPIDKeys();
const lines = [`VAPID_PUBLIC_KEY=${keys.publicKey}`, `VAPID_PRIVATE_KEY=${keys.privateKey}`, `VAPID_SUBJECT=${subject}`];
// Relative names are read from where pnpm was started.
const base = process.env.INIT_CWD ?? process.cwd();
for (const name of files) {
  const file = resolve(base, name);
  const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const kept = before.split('\n').filter((line) => !/^VAPID_(PUBLIC_KEY|PRIVATE_KEY|SUBJECT)=/.test(line) && line !== MARK);
  while (kept.length > 0 && kept.at(-1) === '') kept.pop();
  writeFileSync(file, `${[...kept, '', MARK, ...lines].join('\n')}\n`, { mode: 0o600 });
  process.stdout.write(`VAPID keys written to ${file}\n`);
}
