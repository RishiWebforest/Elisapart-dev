// IF-1 (slice 2h part 2, decision D-1): the interfaces of the portal, as a list in code. An interface
// exists because it is registered here: its name, what it is for, whether it is a core service (the
// portal cannot run without it: never switched off, never blocked), whether it sends personal data
// outside (then its processor must be documented before it is switched on, D-5), which core processor it
// belongs to, and how it is checked. A module adds its interface with one entry (Clock PMS, document
// recognition …); the row in `interface_connections` is written at deploy.
import { fileStorage } from '../files/storage';
import { scanner } from '../files/scanner';
import { newId } from '../ids';
import { mailTransport } from '../mail/transport';
import { pushTransport } from '../notifications/push-transport';

export interface CheckResult {
  ok: boolean;
  /** How the service runs here: the adapter in use. */
  runsAs: string;
  /** Why it failed, without personal data. */
  message?: string;
}

export interface InterfaceDef {
  key: string;
  label: { de: string; en: string };
  purpose: { de: string; en: string };
  core: boolean;
  sendsPersonalData: boolean;
  /** The core processor it belongs to (`processors.core_key`), when it has one. */
  processorCoreKey: 'hosting' | 'email' | 'push' | null;
  /** IF-2: is the service usable right now? Never throws: a failure is an answer. */
  check(): Promise<CheckResult>;
}

/** A check that answers "failed" with the error's kind in place of throwing. */
async function attempt(runsAs: () => string, work: () => Promise<void>): Promise<CheckResult> {
  let name = 'unknown';
  try {
    name = runsAs();
    await work();
    return { ok: true, runsAs: name };
  } catch (error) {
    return { ok: false, runsAs: name, message: error instanceof Error ? error.message.slice(0, 200) : 'failed' };
  }
}

export const INTERFACES: readonly InterfaceDef[] = [
  {
    key: 'email',
    label: { de: 'E-Mail-Versand', en: 'E-mail delivery' },
    purpose: {
      de: 'Einladungen, Passwort zurücksetzen, Nachrichten an externe Büros',
      en: 'Invitations, password resets, messages to external offices',
    },
    core: true,
    sendsPersonalData: true,
    processorCoreKey: 'email',
    // Set up at all: sending a test message to nobody would be a message to somebody.
    check: () =>
      attempt(
        () => mailTransport().name,
        async () => undefined,
      ),
  },
  {
    key: 'push',
    label: { de: 'Push-Dienst', en: 'Push service' },
    purpose: { de: 'Benachrichtigungen auf Geräte', en: 'Notifications to devices' },
    core: true,
    sendsPersonalData: true,
    processorCoreKey: 'push',
    check: () =>
      attempt(
        () => pushTransport().name,
        async () => undefined,
      ),
  },
  {
    key: 'file-storage',
    label: { de: 'Dateiablage', en: 'File store' },
    purpose: { de: 'Dokumente, Fotos, Exporte', en: 'Documents, photos, exports' },
    core: true,
    sendsPersonalData: true,
    processorCoreKey: 'hosting',
    // A small file written, read back and removed.
    check: () =>
      attempt(
        () => fileStorage().name,
        async () => {
          const key = `health/check-${newId()}`;
          const bytes = Buffer.from('ok');
          await fileStorage().put(key, bytes);
          const back = await fileStorage().get(key);
          await fileStorage().remove(key);
          if (!back.equals(bytes)) throw new Error('the file read back differs from the one written');
        },
      ),
  },
  {
    key: 'virus-scan',
    label: { de: 'Virenprüfung', en: 'Virus check' },
    purpose: { de: 'Prüft jede hochgeladene Datei', en: 'Checks every uploaded file' },
    core: true,
    // The scanner runs on our own server: nothing leaves the portal.
    sendsPersonalData: false,
    processorCoreKey: null,
    check: () =>
      attempt(
        () => scanner().name,
        async () => {
          // Without a scanner (development) files are marked "not checked": that is how it runs here, not a failure.
          if (scanner().name === 'none') return;
          if ((await scanner().scan(Buffer.from('elisapart interface check'))).verdict === 'UNAVAILABLE')
            throw new Error('the scanner cannot be reached');
        },
      ),
  },
];

export const interfaceDef = (key: string): InterfaceDef | undefined => INTERFACES.find((entry) => entry.key === key);
