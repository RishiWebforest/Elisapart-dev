// Sending e-mail behind one interface. Until hosting exists (Amazon SES, foundation plan decision 10)
// there are two transports: `file` writes each message into .mail/ at the repository root, so a
// developer can open the link; `memory` keeps messages for tests. Message bodies carry sign-in links
// and are never written to the log.
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { NotSetUpError } from '../errors';
import { logger } from '../logger';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface MailTransport {
  /** How e-mail leaves the portal here ("file", "memory"; "ses" with the hosting), shown on SA-12. */
  readonly name: string;
  send(message: MailMessage): Promise<void>;
}

/** Messages sent through the memory transport, newest last. Tests read and clear it. */
export const sentMail: MailMessage[] = [];

const memoryTransport: MailTransport = {
  name: 'memory',
  async send(message) {
    sentMail.push(message);
  },
};

const fileTransport: MailTransport = {
  name: 'file',
  async send(message) {
    const directory = process.env.MAIL_DIR ?? resolve(import.meta.dirname, '../../../../../.mail');
    await mkdir(directory, { recursive: true });
    const file = join(directory, `${new Date().toISOString().replaceAll(':', '-')}-${message.to.replace(/[^a-zA-Z0-9@.-]/g, '_')}.txt`);
    await writeFile(file, `To: ${message.to}\nSubject: ${message.subject}\n\n${message.text}\n`, { mode: 0o600 });
    logger.info({ to: message.to, subject: message.subject, file }, 'mail written to file (development transport)');
  },
};

export function mailTransport(): MailTransport {
  const configured = process.env.MAIL_TRANSPORT;
  if (configured === 'memory') return memoryTransport;
  if (configured === 'file') return fileTransport;
  if (configured) throw new NotSetUpError(`unknown MAIL_TRANSPORT "${configured}"`);
  if (process.env.APP_ENV === 'production' || process.env.APP_ENV === 'staging') {
    throw new NotSetUpError('MAIL_TRANSPORT is not set: the SES transport comes with the hosting setup');
  }
  return fileTransport;
}
