// Review 06, F-17: core renders messages that name a right; it keeps a copy of the rights' names from the web's
// texts (`packages/core/src/platform/rights/catalogue/permission-names.ts`). The copy must match the texts:
// after changing a right's name, run `pnpm --filter @elisapart/core gen:permission-names`.
import { PERMISSION_NAMES } from '@elisapart/core/permission-names';
import { describe, expect, it } from 'vitest';
import de from '../messages/de.json';
import en from '../messages/en.json';

describe("the rights' names in core", () => {
  it('are the same as the web texts', () => {
    expect(PERMISSION_NAMES.de).toEqual(de.permissions);
    expect(PERMISSION_NAMES.en).toEqual(en.permissions);
  });
});
