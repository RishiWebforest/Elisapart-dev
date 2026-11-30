// Where file bytes are kept, behind one interface (slice 2c, decision D-5; step 2 decision 11b):
// - `local`: a folder on the machine (`FILES_DIR`, default `.files/` at the repository root, ignored by
//   git): development and the demo;
// - `memory`: tests.
// The S3 form comes with the hosting and must pass the same tests. Object names are made by the
// portal only (`blobKey`, `previewKey`); a name a person gave a file never becomes a path.
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile, rename } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';

export interface FileStorage {
  readonly name: string;
  /** Writes an object; writing the same name again replaces it (names are content-addressed). */
  put(key: string, bytes: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  /** For sending a large file without holding it in memory. */
  stream(key: string): Promise<Readable>;
  exists(key: string): Promise<boolean>;
  remove(key: string): Promise<void>;
}

const KEY = /^[a-z0-9][a-z0-9/._-]*$/;
function checkKey(key: string): string {
  if (!KEY.test(key) || key.includes('..') || key.includes('//')) throw new Error(`not a storage name: ${key}`);
  return key;
}

/** The name of a stored file: one per hotel and content (FL-11). */
export const blobKey = (unitId: string, sha256Hex: string) => `blobs/${unitId}/${sha256Hex.slice(0, 2)}/${sha256Hex}`;
/** The names of the pictures of a version (PV-1). */
export const pageName = (page: number) => `page-${page}.webp`;
export const THUMBNAIL = 'thumbnail.webp';
/** The name of a picture made from a version (PV-1): made again whenever needed, so no row of its own. */
export const previewKey = (unitId: string, versionId: string, name: string) => `previews/${unitId}/${versionId}/${name}`;

const memoryObjects = new Map<string, Buffer>();
/** Tests: what the memory store holds. */
export const storedObjects: ReadonlyMap<string, Buffer> = memoryObjects;

const memoryStorage: FileStorage = {
  name: 'memory',
  async put(key, bytes) {
    memoryObjects.set(checkKey(key), Buffer.from(bytes));
  },
  async get(key) {
    const bytes = memoryObjects.get(checkKey(key));
    if (!bytes) throw new Error(`no stored object ${key}`);
    return bytes;
  },
  async stream(key) {
    return Readable.from([await this.get(key)]);
  },
  async exists(key) {
    return memoryObjects.has(checkKey(key));
  },
  async remove(key) {
    memoryObjects.delete(checkKey(key));
  },
};

/** A folder on the machine. Exported for its test against a temporary folder. */
export function localStorage(root: string): FileStorage {
  const path = (key: string) => join(root, checkKey(key));
  return {
    name: 'local',
    async put(key, bytes) {
      const target = path(key);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      // Written under a temporary name first: a reader never sees half a file.
      const temporary = `${target}.${process.pid}.${Date.now()}.part`;
      await writeFile(temporary, bytes, { mode: 0o600 });
      await rename(temporary, target);
    },
    async get(key) {
      return readFile(path(key));
    },
    async stream(key) {
      return createReadStream(path(key));
    },
    async exists(key) {
      return stat(path(key)).then(
        () => true,
        () => false,
      );
    },
    async remove(key) {
      await rm(path(key), { force: true });
    },
  };
}

let chosen: FileStorage | null = null;

export function fileStorage(): FileStorage {
  if (chosen) return chosen;
  const configured = process.env.FILES_STORAGE;
  if (configured === 'memory') chosen = memoryStorage;
  else if (configured === 'local' || !configured) {
    if (!configured && (process.env.APP_ENV === 'production' || process.env.APP_ENV === 'staging')) {
      throw new Error('FILES_STORAGE is not set: the S3 store comes with the hosting setup');
    }
    chosen = localStorage(resolve(process.env.FILES_DIR ?? resolve(import.meta.dirname, '../../../../../.files')));
  } else throw new Error(`unknown FILES_STORAGE "${configured}"`);
  return chosen;
}
