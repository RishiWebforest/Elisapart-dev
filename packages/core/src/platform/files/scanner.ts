// The virus check of every upload, behind one interface (slice 2c, decision D-6; rule SC-1):
// - `clamav`: the ClamAV daemon (`CLAMAV_HOST`, `CLAMAV_PORT` 3310), asked over its INSTREAM command;
// - `none`: development without a scanner: nothing is checked, files are marked "not checked";
// - `memory`: tests: finds the standard EICAR test file, and can be told to be unreachable.
// Staging and production refuse to start without a scanner.
import { Socket } from 'node:net';

export type ScanAnswer =
  | { verdict: 'CLEAN' }
  | { verdict: 'INFECTED'; signature: string }
  | { verdict: 'UNAVAILABLE'; error: string }
  /** SC-2: the scanner answers, and refuses this content as larger than it takes. Trying again changes nothing. */
  | { verdict: 'TOO_LARGE' };

export interface Scanner {
  readonly name: 'clamav' | 'none' | 'memory';
  scan(bytes: Buffer): Promise<ScanAnswer>;
}

/** The industry's harmless test "virus": every scanner reports it. */
export const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

/** Tests: the memory scanner answers "unavailable" while this is set, and "too large" above `maxBytes`. */
export const scannerControl: { unavailable: boolean; maxBytes: number | null } = { unavailable: false, maxBytes: null };

const memoryScanner: Scanner = {
  name: 'memory',
  async scan(bytes) {
    if (scannerControl.unavailable) return { verdict: 'UNAVAILABLE', error: 'scanner not reachable (test)' };
    if (scannerControl.maxBytes !== null && bytes.length > scannerControl.maxBytes) return { verdict: 'TOO_LARGE' };
    return bytes.toString('latin1').includes(EICAR) ? { verdict: 'INFECTED', signature: 'Eicar-Test-Signature' } : { verdict: 'CLEAN' };
  },
};

const noScanner: Scanner = {
  name: 'none',
  async scan() {
    return { verdict: 'CLEAN' };
  },
};

const CHUNK = 64 * 1024;

/** What the daemon's reply means; null while it is no full answer. */
function readReply(reply: string): ScanAnswer | null {
  const text = reply.replace(/\0/g, '').trim();
  if (/OK$/.test(text)) return { verdict: 'CLEAN' };
  const found = /stream: (.+) FOUND$/.exec(text);
  if (found) return { verdict: 'INFECTED', signature: found[1] ?? 'unknown' };
  // clamd: "INSTREAM size limit exceeded. ERROR" (its StreamMaxLength).
  if (/size limit exceeded/i.test(text)) return { verdict: 'TOO_LARGE' };
  return null;
}

/** The ClamAV daemon over its INSTREAM command. Exported for its test against a stand-in for the daemon's socket. */
export function clamavScanner(host: string, port: number, timeoutMs = 60_000): Scanner {
  return {
    name: 'clamav',
    scan: (bytes) =>
      new Promise<ScanAnswer>((resolve) => {
        const socket = new Socket();
        let reply = '';
        const done = (answer: ScanAnswer) => {
          socket.destroy();
          resolve(answer);
        };
        socket.setTimeout(timeoutMs, () => done({ verdict: 'UNAVAILABLE', error: 'scanner timed out' }));
        // The daemon closes the line as soon as it refuses a content as too large, while the rest is still
        // being sent: the write then fails. Its answer, when it came, counts before the failed write.
        socket.on('error', (error) => done(readReply(reply) ?? { verdict: 'UNAVAILABLE', error: error.message }));
        socket.on('data', (data) => {
          reply += data.toString('utf8');
        });
        socket.on('end', () =>
          done(readReply(reply) ?? { verdict: 'UNAVAILABLE', error: `scanner answered: ${reply.replace(/\0/g, '').trim().slice(0, 200)}` }),
        );
        socket.connect(port, host, () => {
          socket.write('zINSTREAM\0');
          for (let offset = 0; offset < bytes.length; offset += CHUNK) {
            const part = bytes.subarray(offset, offset + CHUNK);
            const size = Buffer.alloc(4);
            size.writeUInt32BE(part.length);
            socket.write(size);
            socket.write(part);
          }
          socket.write(Buffer.alloc(4));
        });
      }),
  };
}

export function scanner(): Scanner {
  const configured = process.env.FILES_SCANNER;
  if (configured === 'memory') return memoryScanner;
  if (configured === 'clamav') return clamavScanner(process.env.CLAMAV_HOST ?? '127.0.0.1', Number(process.env.CLAMAV_PORT ?? 3310));
  if (configured && configured !== 'none') throw new Error(`unknown FILES_SCANNER "${configured}"`);
  if (process.env.APP_ENV === 'production' || process.env.APP_ENV === 'staging') {
    throw new Error('FILES_SCANNER is not set: staging and production need the virus scanner');
  }
  return noScanner;
}
