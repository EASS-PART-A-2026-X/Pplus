import { describe, expect, it } from 'vitest';
import { CODE128_PATTERNS, code128Encodable, code128Symbols, code128Widths } from './code128';

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe('code128 patterns', () => {
  it('has 107 patterns; each symbol is 11 modules, the stop is 13', () => {
    expect(CODE128_PATTERNS).toHaveLength(107);
    CODE128_PATTERNS.slice(0, 106).forEach((p) => {
      expect(p).toHaveLength(6);
      expect(sum([...p].map(Number))).toBe(11);
    });
    expect(sum([...CODE128_PATTERNS[106]!].map(Number))).toBe(13);
  });
});

describe('code128Encodable', () => {
  it('accepts non-empty printable ASCII only', () => {
    expect(code128Encodable('ABC-123 ~')).toBe(true);
    expect(code128Encodable('')).toBe(false);
    expect(code128Encodable('שלום')).toBe(false);
    expect(code128Encodable('tab\there')).toBe(false);
  });
});

describe('code128Symbols', () => {
  it('uses Code C for an even digit run: start C, digit pairs, checksum, stop', () => {
    // start C = 105; pairs 12 and 34; checksum = (105 + 12*1 + 34*2) mod 103 = 185 mod 103 = 82.
    expect(code128Symbols('1234')).toEqual([105, 12, 34, 82, 106]);
  });

  it('uses Code B for odd digit runs and for mixed text', () => {
    const symbols = code128Symbols('123')!;
    expect(symbols[0]).toBe(104);
    expect(symbols.at(-1)).toBe(106);
    expect(symbols.slice(1, -2)).toEqual(['1', '2', '3'].map((c) => c.charCodeAt(0) - 32));
  });

  it('uses Code B for an even run that is not all digits', () => {
    expect(code128Symbols('AB')![0]).toBe(104);
  });

  it('returns null for text that cannot be encoded', () => {
    expect(code128Symbols('שלום')).toBeNull();
    expect(code128Symbols('')).toBeNull();
  });

  it('the checksum is the weighted sum of the data symbols mod 103', () => {
    const symbols = code128Symbols('SKU-42')!;
    const data = symbols.slice(0, -2);
    const expected = data.reduce((acc, v, i) => acc + v * (i === 0 ? 1 : i), 0) % 103;
    expect(symbols.at(-2)).toBe(expected);
  });
});

describe('code128Widths', () => {
  it('is the concatenated symbol patterns with no quiet zone', () => {
    const symbols = code128Symbols('SKU-42')!;
    const widths = code128Widths('SKU-42')!;
    const expectedLength = (symbols.length - 1) * 6 + 7; // stop is 7 bars/spaces wide
    expect(widths).toHaveLength(expectedLength);
    expect(widths.every((w) => w >= 1 && w <= 4)).toBe(true);
  });
  it('returns null when the text cannot be encoded', () => {
    expect(code128Widths('שלום')).toBeNull();
  });
});
