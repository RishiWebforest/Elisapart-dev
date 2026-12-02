// The text shown instead of a hidden field (foundation plan G-14; review 05 fixes, part 5). Central has one,
// a hotel may have its own; without a hotel text the central one is shown, in the reader's language or else
// in German. Changed on the rights page (SA-05, "Edit field right") with `admin.field_rules_manage`.
import { isUniqueViolation } from '../../db/conflicts';
import { withScope } from '../../db/scope';
import { writeAudit } from '../../platform/audit/audit.service';
import { AppError } from '../../platform/errors';
import { newId } from '../../platform/ids';
import { PROTECTED_FIELDS } from '../../platform/rights/catalogue';
import { authorize } from '../../platform/rights/engine/authorize';
import { actorOf, scopeOf } from '../../platform/rights/engine/context';
import type { AuthContext } from '../../platform/rights/engine/types';

const MANAGE = 'admin.field_rules_manage';
/** A technical limit of the field, not a business value: the text stands in a table cell. */
export const REPLACEMENT_TEXT_MAX = 200;

export interface ReplacementTextInput {
  /** null: the central text. */
  unitId: string | null;
  /** German; required for the central text; empty for a hotel takes the hotel's own text away. */
  de: string;
  en?: string | null;
  /** The version the screen read; required once the text is shown, left out for a hotel without a text of its own. */
  version?: number;
}

export interface ReplacementText {
  fieldKey: string;
  unitId: string | null;
  de: string;
  en: string | null;
  version: number;
  /** false: the hotel has no text of its own any more (the central one is shown). */
  active: boolean;
}

const notFound = () => new AppError('NOT_FOUND', 404, 'This record does not exist.');
const invalid = (field: string, code: string, message: string) =>
  new AppError('VALIDATION_ERROR', 400, 'Some fields are not valid.', [{ field, code, message }]);

export async function setReplacementText(ctx: AuthContext, fieldKey: string, input: ReplacementTextInput): Promise<ReplacementText> {
  const field = PROTECTED_FIELDS.find((f) => f.key === fieldKey && f.maskStyle === 'REPLACEMENT_TEXT');
  if (!field) throw notFound();
  const de = input.de.trim();
  const en = input.en?.trim() || null;
  if (input.unitId === null && de === '') throw invalid('de', 'required', 'The German text is required.');
  if (de.length > REPLACEMENT_TEXT_MAX) throw invalid('de', 'too_long', `At most ${REPLACEMENT_TEXT_MAX} characters.`);
  if (en && en.length > REPLACEMENT_TEXT_MAX) throw invalid('en', 'too_long', `At most ${REPLACEMENT_TEXT_MAX} characters.`);
  if (de === '' && en) throw invalid('de', 'required', 'The German text is required.');

  return withScope(scopeOf(ctx), async (tx) => {
    await authorize(tx, ctx, MANAGE, { unitId: null, access: 'write' });
    if (input.unitId !== null && !(await tx.unit.findUnique({ where: { id: input.unitId }, select: { id: true } }))) throw notFound();
    const [existing] = await tx.$queryRaw<{ id: string; replacement_text: Record<string, string>; active: boolean; version: number }[]>`
      SELECT id, replacement_text, active, version FROM field_mask_rules
      WHERE field_key = ${fieldKey} AND unit_id IS NOT DISTINCT FROM ${input.unitId}::uuid
      FOR UPDATE`;
    // Review 06, F-16 (R1): a text that is shown is changed only with the version the screen read; without
    // one, a change made meanwhile would be overwritten. A hotel whose own text was taken away starts afresh.
    if (existing?.active && input.version === undefined) {
      throw new AppError('VERSION_CONFLICT', 409, 'Someone else changed this text meanwhile.');
    }
    if (existing && input.version !== undefined && existing.version !== input.version) {
      throw new AppError('VERSION_CONFLICT', 409, 'Someone else changed this text meanwhile.');
    }
    const texts = de === '' ? (existing?.replacement_text ?? {}) : { de, ...(en ? { en } : {}) };
    const active = de !== '';
    let row: { id: string; version: number };
    if (existing) {
      row = await tx.fieldMaskRule.update({
        where: { id: existing.id },
        data: { replacementText: texts, active, setById: ctx.principal.userId, version: { increment: 1 } },
        select: { id: true, version: true },
      });
    } else {
      if (!active) return { fieldKey, unitId: input.unitId, de: '', en: null, version: 0, active: false };
      try {
        row = await tx.fieldMaskRule.create({
          data: { id: newId(), fieldKey, unitId: input.unitId, replacementText: texts, active, setById: ctx.principal.userId },
          select: { id: true, version: true },
        });
      } catch (error) {
        // Two first texts for the same hotel at the same moment: the second is told, as for a changed one.
        if (isUniqueViolation(error)) throw new AppError('VERSION_CONFLICT', 409, 'Someone else changed this text meanwhile.');
        throw error;
      }
    }
    const before = existing ? (existing.active ? existing.replacement_text : null) : null;
    await writeAudit(tx, actorOf(ctx, input.unitId ?? undefined), {
      unitId: input.unitId,
      module: 'admin',
      entityType: 'Setting',
      entityId: row.id,
      action: 'CONFIG_CHANGE',
      changes: [{ field: `${fieldKey}.replacementText`, old: before, new: active ? texts : null }],
    });
    return { fieldKey, unitId: input.unitId, de: active ? de : '', en: active ? en : null, version: row.version, active };
  });
}
