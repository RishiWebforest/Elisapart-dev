// Review 07, F-21: the pool size and the wait for a free connection come from the environment; an empty or
// unusable value falls back to the default instead of becoming 0 (every transaction would wait 0 ms).
import { describe, expect, it } from 'vitest';
import { positiveOr } from '../../src/db/client';

describe('the pool settings (DATABASE_POOL_MAX, DATABASE_TX_WAIT_MS)', () => {
  it('take a whole number above 0, else the default', () => {
    expect(positiveOr('25', 10)).toBe(25);
    expect(positiveOr(' 12 ', 10)).toBe(12);
    for (const value of [undefined, '', '   ', '0', '-3', '2.5', 'many']) expect(positiveOr(value, 10), String(value)).toBe(10);
  });
});
