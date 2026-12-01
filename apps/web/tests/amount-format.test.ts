// Review 05 fixes, F-15: an amount is read the way the screen's language writes it, or refused.
import { describe, expect, it } from 'vitest';
import { parseAmount } from '@/lib/format';

describe('parseAmount', () => {
  it('reads German and English amounts each in its own way', () => {
    expect(parseAmount('2.450,50', 'de')).toBe(245_050);
    expect(parseAmount('2450,5', 'de')).toBe(245_050);
    expect(parseAmount('2.450', 'de')).toBe(245_000);
    expect(parseAmount('2,450.50', 'en')).toBe(245_050);
    expect(parseAmount('2450.50 €', 'en')).toBe(245_050);
    expect(parseAmount('2,450', 'en')).toBe(245_000);
  });

  it('refuses what the language does not write', () => {
    expect(parseAmount('2450.50', 'de')).toBeUndefined();
    expect(parseAmount('2,450.50', 'de')).toBeUndefined();
    expect(parseAmount('2.450,50', 'en')).toBeUndefined();
    expect(parseAmount('2450,50', 'en')).toBeUndefined();
    expect(parseAmount('12,3456', 'de')).toBeUndefined();
    expect(parseAmount('2x', 'de')).toBeUndefined();
    expect(parseAmount('', 'de')).toBeUndefined();
  });
});
