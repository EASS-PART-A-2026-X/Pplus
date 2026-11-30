import { expect, test } from '@playwright/test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BidiText } from '@/components/bidi';
import { SpecDimension } from '@/components/ui';
import { CAPABILITY, DOC_KIND } from '@/lib/labels';

const html = (el: ReactElement) => renderToStaticMarkup(el);

test.describe('BidiText: dimensions can never render reversed (00 §3)', () => {
  test('N×M becomes an LTR island with a real × sign', () => {
    const out = html(<BidiText text="שקית אשפה 75x90 ס״מ" />);
    // The unit travels with the dimension in a nowrap span, so "ס״מ" never orphans (ADM-P1-2).
    expect(out).toContain('<span style="white-space:nowrap"><span dir="ltr" class="tnum" style="unicode-bidi:isolate">75×90</span> ס״מ</span>');
    expect(out.startsWith('שקית אשפה ')).toBe(true);
    expect(html(<BidiText text="שקית 75×90" />)).toContain('white-space:nowrap">75×90</span>');
  });
  test('spaces and capital X are normalised; order is preserved', () => {
    expect(html(<BidiText text="90 X 75" />)).toContain('>90×75<');
    expect(html(<BidiText text="1.5×2.25" />)).toContain('>1.5×2.25<');
  });
  test('Latin codes are isolated too; plain Hebrew is untouched', () => {
    expect(html(<BidiText text="חומר LDPE-2 שחור" />)).toContain('<span dir="ltr" class="tnum" style="unicode-bidi:isolate;white-space:nowrap">LDPE-2</span>');
    expect(html(<BidiText text="שקית גופיה" />)).toBe('שקית גופיה');
  });
});

test('SpecDimension keeps w×h in an LTR island with the unit outside', () => {
  expect(html(<SpecDimension w="75.0" h="90" />)).toBe('<span class="spec-dim"><span dir="ltr">75×90</span> ס״מ</span>');
  expect(html(<SpecDimension w="40" unit="ליטר" />)).toBe('<span class="spec-dim"><span dir="ltr">40</span> ליטר</span>');
});

test('labels stay consistent with routes and capabilities', () => {
  expect(Object.values(DOC_KIND).map((k) => k.path)).toEqual(['/receipts', '/shipments', '/adjustments', '/transfers']);
  for (const [code, c] of Object.entries(CAPABILITY)) {
    for (const need of c.needs ?? []) expect(CAPABILITY, `${code} needs ${need}`).toHaveProperty(need);
  }
});
