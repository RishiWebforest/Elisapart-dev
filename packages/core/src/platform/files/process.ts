// The pictures and text of a version (slice 2c, rules PV-1 and PV-2; decision D-3), made by the job
// Loaded only by the worker (`@elisapart/core/files-process`): its packages have native parts that the
// web server's bundle must not carry.
//
// `files.process` once the file is checked. Pictures are stored beside the original under fixed names
// (`previewKey`) and can be made again at any time; they have no rows of their own.
// - JPG, PNG, WebP: a small picture and a large one, turned the right way up;
// - PDF: one picture per page up to `files.preview.maxPages`, the page count, and its text layer;
// - SVG (logos only): one picture; the drawing itself is never handed out.
// A file that cannot be read gets "no preview" and stays downloadable; a broken or hostile PDF never
// fails an upload. The PDF reader runs without fonts from the file, without forms (XFA) and with a time
// limit; pdf.js never runs a PDF's scripts.
import { queueSearchIndex } from '../search/index.service';
import { systemScope, withScope } from '../../db/scope';
import { logger } from '../logger';
import { FILE_SETTINGS } from '../settings/catalogue';
import { getSetting } from '../settings/settings.service';
import { kindOfMime } from './catalogue';
import { fileStorage, pageName, previewKey, THUMBNAIL } from './storage';

/** Width of the large picture and of a PDF page, and of the small picture on a tile (pixels). */
const LARGE = 1600;
const SMALL = 320;
/** The longest side of a page's picture (WebP takes 16,383), and the most points a picture has. */
const MAX_SIDE = 16_000;
const MAX_POINTS = 40_000_000;
/** The longest a PDF may take to be read and drawn. */
const TIME_LIMIT_MS = 60_000;
/** Text kept for the search of slice 2f. */
const TEXT_LIMIT = 1_000_000;

interface Made {
  pages: number;
  pageCount: number | null;
  text: string | null;
}

async function sharpOf() {
  return (await import('sharp')).default;
}

async function pictures(unitId: string, versionId: string, bytes: Buffer, density?: number): Promise<Made> {
  const sharp = await sharpOf();
  const source = () => sharp(bytes, { failOn: 'error', ...(density ? { density } : {}) }).rotate();
  const storage = fileStorage();
  await storage.put(
    previewKey(unitId, versionId, pageName(1)),
    await source().resize({ width: LARGE, withoutEnlargement: true }).webp({ quality: 82 }).toBuffer(),
  );
  await storage.put(
    previewKey(unitId, versionId, THUMBNAIL),
    await source().resize({ width: SMALL, height: SMALL, fit: 'cover' }).webp({ quality: 75 }).toBuffer(),
  );
  return { pages: 1, pageCount: null, text: null };
}

async function pdfPictures(unitId: string, versionId: string, bytes: Buffer, maxPages: number): Promise<Made> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { createCanvas } = await import('@napi-rs/canvas');
  const sharp = await sharpOf();
  const storage = fileStorage();
  const loading = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    disableFontFace: true,
    enableXfa: false,
    verbosity: 0,
  });
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('PDF took too long to read')), TIME_LIMIT_MS);
  });
  try {
    return await Promise.race([
      limit,
      (async () => {
        const doc = await loading.promise;
        const pages = Math.min(doc.numPages, maxPages);
        const texts: string[] = [];
        for (let number = 1; number <= doc.numPages; number += 1) {
          const page = await doc.getPage(number);
          if (number <= pages) {
            const base = page.getViewport({ scale: 1 });
            // A page of extreme height or width (a roll, a plan) gets a smaller picture: no side beyond what a
            // WebP picture can have, and no more points than the worker can hold (review 04, F-20).
            const scale = Math.min(
              LARGE / base.width,
              3,
              MAX_SIDE / base.height,
              MAX_SIDE / base.width,
              Math.sqrt(MAX_POINTS / (base.width * base.height)),
            );
            const viewport = page.getViewport({ scale });
            const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
            await page.render({ canvas: canvas as unknown as Parameters<typeof page.render>[0]['canvas'], viewport }).promise;
            const png = canvas.toBuffer('image/png');
            await storage.put(previewKey(unitId, versionId, pageName(number)), await sharp(png).webp({ quality: 80 }).toBuffer());
            if (number === 1) {
              await storage.put(
                previewKey(unitId, versionId, THUMBNAIL),
                await sharp(png).resize({ width: SMALL, height: SMALL, fit: 'cover', position: 'top' }).webp({ quality: 75 }).toBuffer(),
              );
            }
          }
          if (texts.join('\n').length < TEXT_LIMIT) {
            const content = await page.getTextContent();
            texts.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
          }
          page.cleanup();
        }
        const text = texts.join('\n').replace(/\s+\n/g, '\n').trim().slice(0, TEXT_LIMIT);
        return { pages, pageCount: doc.numPages, text };
      })(),
    ]);
  } finally {
    clearTimeout(timer);
    await loading.destroy().catch(() => undefined);
  }
}

/** The job `files.process`: pictures and text of one version. Safe to run twice. */
export async function processVersion(job: { versionId: string }): Promise<{ preview: string; text: string }> {
  const version = await withScope(systemScope('files: pictures'), (tx) =>
    tx.fileVersion.findUnique({
      where: { id: job.versionId },
      select: {
        id: true,
        fileId: true,
        unitId: true,
        previewStatus: true,
        blob: { select: { storageKey: true, mimeType: true, scanStatus: true } },
      },
    }),
  );
  if (!version || version.previewStatus !== 'PENDING') return { preview: 'nothing to do', text: '' };
  const scan = version.blob.scanStatus;
  if (scan !== 'CLEAN' && scan !== 'NOT_SCANNED') return { preview: 'not checked yet', text: '' };
  const kind = kindOfMime(version.blob.mimeType);
  const maxPages = await withScope(systemScope('files: pictures'), (tx) => getSetting(tx, FILE_SETTINGS.previewMaxPages));
  let made: Made | null = null;
  let failed = false;
  if (kind?.preview) {
    try {
      const bytes = await fileStorage().get(version.blob.storageKey);
      made =
        kind.preview === 'pdf'
          ? await pdfPictures(version.unitId, version.id, bytes, maxPages)
          : await pictures(version.unitId, version.id, bytes, kind.preview === 'svg' ? 300 : undefined);
    } catch (error) {
      failed = true;
      logger.warn({ versionId: version.id, error: error instanceof Error ? error.message : String(error) }, 'no preview for a file');
    }
  }
  const preview = !kind?.preview ? 'UNSUPPORTED' : failed ? 'FAILED' : 'READY';
  const text = kind?.preview !== 'pdf' ? 'UNSUPPORTED' : failed ? 'FAILED' : made?.text ? 'EXTRACTED' : 'NO_TEXT';
  await withScope(systemScope('files: pictures'), async (tx) => {
    await tx.fileVersion.updateMany({
      where: { id: version.id, previewStatus: 'PENDING' },
      data: {
        previewStatus: preview,
        previewPages: made?.pages ?? 0,
        pageCount: made?.pageCount ?? null,
        textStatus: text,
      },
    });
    if (text === 'EXTRACTED' && made?.text) {
      await tx.fileText.createMany({
        data: { fileVersionId: version.id, unitId: version.unitId, method: 'TEXT_LAYER', content: made.text },
        skipDuplicates: true,
      });
    }
    // Slice 2f (SE-2, D-4): the text is now findable.
    if (text === 'EXTRACTED') await queueSearchIndex(tx, 'File', version.fileId);
  });
  return { preview, text };
}
