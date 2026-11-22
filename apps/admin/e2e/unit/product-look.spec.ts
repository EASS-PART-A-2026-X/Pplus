import { expect, test } from '@playwright/test';
import { dimsFor, iconFor, luminance, paintFor, shade, swatchFor } from '@/lib/product-look';

/* How a product is drawn (src/lib/product-look.ts): icon, colour and size fallbacks. */

test.describe('iconFor', () => {
  test('a saved icon wins', () => {
    expect(iconFor({ icon: 'film' }, 'trash-bags', 'שקית אשפה')).toBe('film');
  });

  test('guesses from the category slug and the name', () => {
    expect(iconFor({}, 'trash-bags', 'שקית אשפה 75×90')).toBe('drawstring');
    expect(iconFor({}, 'nylon-rolls', 'גליל ניילון 200×100')).toBe('roll');
    expect(iconFor({}, 'nylon-rolls', 'ניילון מתיחה 50 ס״מ')).toBe('film');
    expect(iconFor({ size_w_cm: '20' }, 'dog-waste-bags', 'שקית לצואת כלבים')).toBe('handle');
    expect(iconFor({}, 'dog-waste-bags', 'מתקן לשקיות')).toBe('carton');
    expect(iconFor({}, 'other', 'קשירות ניילון')).toBe('carton');
  });

  test('ignores an unknown saved icon', () => {
    expect(iconFor({ icon: 'spaceship' }, 'trash-bags')).toBe('drawstring');
  });
});

test.describe('paintFor / swatchFor', () => {
  test('color_hex wins over the name', () => {
    expect(paintFor({ color: 'שחור', color_hex: '#FF8800' })).toEqual({ clear: false, hex: '#ff8800' });
    expect(swatchFor({ color: 'שחור', color_hex: '#ff8800' })).toBeNull();
  });

  test('reads Hebrew colour names, including inflected forms', () => {
    expect(paintFor({ color: 'שחור' })).toEqual({ clear: false, hex: '#25282c' });
    expect(paintFor({ color: 'כחולה' })).toEqual({ clear: false, hex: '#1f5fa8' });
    expect(swatchFor({ color: 'ירוק' })).toBe('ירוק');
  });

  test('clear film is not a colour', () => {
    expect(paintFor({ color: 'שקוף' })).toEqual({ clear: true });
    expect(paintFor({ color: 'שקופה' })).toEqual({ clear: true });
    expect(swatchFor({ color: 'שקוף' })).toBe('שקוף');
  });

  test('unknown or missing colour falls back to grey', () => {
    expect(paintFor({ color: 'זהב' })).toEqual({ clear: false, hex: '#8a9096' });
    expect(paintFor({})).toEqual({ clear: false, hex: '#8a9096' });
  });
});

test.describe('dimsFor', () => {
  test('width × height with the sticker label', () => {
    expect(dimsFor({ size_w_cm: '75', size_h_cm: '90' }, 'drawstring')).toEqual({ w: 75, h: 90, sized: true, label: '75×90' });
  });

  test('stretch film has one dimension: as tall as its width', () => {
    const d = dimsFor({ size_w_cm: '50' }, 'film');
    expect(d.h).toBe(50);
    expect(d.w).toBeCloseTo(25);
    expect(d.label).toBe('50');
  });

  test('clamps to the 200 cm frame but keeps the real numbers on the label', () => {
    expect(dimsFor({ size_w_cm: '250', size_h_cm: '90' }, 'roll')).toMatchObject({ w: 200, label: '250×90' });
  });

  test('no size: a nominal drawing without numbers', () => {
    expect(dimsFor({}, 'carton')).toMatchObject({ sized: false, label: null });
    expect(dimsFor({ size_w_cm: '0' }, 'carton').sized).toBe(false);
  });
});

test.describe('shade / luminance', () => {
  test('mixes toward white and black', () => {
    expect(shade('#000000', 0.5)).toBe('#808080');
    expect(shade('#ffffff', -0.5)).toBe('#808080');
    expect(shade('#123456', 0)).toBe('#123456');
  });

  test('luminance orders black < grey < white', () => {
    expect(luminance('#000000')).toBe(0);
    expect(luminance('#ffffff')).toBeCloseTo(1);
    expect(luminance('#808080')).toBeGreaterThan(0.2);
  });
});
