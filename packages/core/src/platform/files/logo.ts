// A hotel's logo in the portal (slice 2c, rules LG-1, LG-2): the picture the worker made of the current
// version (an SVG is never handed out as it is). Seen by everyone who works in the hotel; the shell shows
// the active hotel's logo and, without one, the group's.
import type { Tx } from '../../db/scope';
import { withScope } from '../../db/scope';
import { AppError } from '../errors';
import { isUuid } from '../lists';
import { scopeOf } from '../rights/engine/context';
import type { AuthContext } from '../rights/engine/types';
import { fileStorage, pageName, previewKey } from './storage';

export type LogoVariant = 'light' | 'dark';

/** The two logos of a hotel that the shell can show: the version of each picture, or null (then the group's). */
export async function unitLogos(tx: Tx, unitId: string): Promise<{ light: number | null; dark: number | null }> {
  const branding = await tx.unitBranding.findUnique({ where: { unitId }, select: { logoFileId: true, logoDarkFileId: true } });
  const ready = async (fileId: string | null) => {
    if (!fileId) return null;
    const file = await tx.file.findUnique({
      where: { id: fileId },
      select: { currentVersion: { select: { versionNo: true, previewStatus: true } } },
    });
    return file?.currentVersion?.previewStatus === 'READY' ? file.currentVersion.versionNo : null;
  };
  return { light: await ready(branding?.logoFileId ?? null), dark: await ready(branding?.logoDarkFileId ?? null) };
}

/** The picture of a hotel's logo. `NOT_FOUND` when the person has no role reaching the hotel, or it has none. */
export async function unitLogo(ctx: AuthContext, unitId: string, variant: LogoVariant): Promise<Buffer> {
  if (!isUuid(unitId) || !ctx.grants.unitIds.includes(unitId)) throw new AppError('NOT_FOUND', 404, 'This record does not exist.');
  const found = await withScope(scopeOf(ctx), async (tx) => {
    const branding = await tx.unitBranding.findUnique({ where: { unitId }, select: { logoFileId: true, logoDarkFileId: true } });
    const fileId = variant === 'dark' ? branding?.logoDarkFileId : branding?.logoFileId;
    if (!fileId) return null;
    const file = await tx.file.findUnique({
      where: { id: fileId },
      select: { unitId: true, currentVersion: { select: { id: true, previewStatus: true } } },
    });
    return file?.currentVersion?.previewStatus === 'READY' ? { unitId: file.unitId, versionId: file.currentVersion.id } : null;
  });
  if (!found) throw new AppError('NOT_FOUND', 404, 'This hotel has no logo of its own.');
  // Review 05, F-38: a picture the store has lost answers "not available", not a server error.
  const key = previewKey(found.unitId, found.versionId, pageName(1));
  if (!(await fileStorage().exists(key))) throw new AppError('FILE_CONTENT_MISSING', 404, 'The content of this file is not available.');
  return fileStorage().get(key);
}
