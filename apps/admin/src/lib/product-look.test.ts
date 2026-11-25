import { describe, expect, it } from 'vitest';
import {
  dimsFor,
  FRAME_CM,
  iconFor,
  isHex,
  isIconKind,
  luminance,
  paintFor,
  shade,
  swatchFor,
} from './product-look';

describe('isIconKind and isHex', () => {
  it('accepts the known icon kinds only', () => {
    expect(isIconKind('roll')).toBe(true);
    expect(isIconKind('spaceship')).toBe(false);
    expect(isIconKind(3)).toBe(false);
  });
  it('accepts six-digit hex colours only', () => {
    expect(isHex('#1F5FA8')).toBe(true);
    expect(isHex('#fff')).toBe(false);
    expect(isHex('blue')).toBe(false);
    expect(isHex(undefined)).toBe(false);
  });
});

describe('iconFor', () => {
  it('uses the saved icon when there is one', () => {
    expect(iconFor({ icon: 'handle' }, 'trash-bags', 'שקית')).toBe('handle');
  });
  it('guesses from the name and category when none is saved', () => {
    expect(iconFor({}, null, 'ניילון מתיחה 50')).toBe('film');
    expect(iconFor({}, 'nylon-roll', 'nylon')).toBe('roll');
    expect(iconFor({}, null, 'גליל ניילון')).toBe('roll');
    expect(iconFor({}, 'trash-bags', 'x')).toBe('drawstring');
    expect(iconFor({}, null, 'שקיות ידיות')).toBe('drawstring');
  });
  it('a dog bag is a handle bag when it has a width, a carton otherwise', () => {
    expect(iconFor({ size_w_cm: '30' }, 'dog-bags', 'x')).toBe('handle');
    expect(iconFor({}, 'dog-bags', 'x')).toBe('carton');
    expect(iconFor({}, null, 'שקיות כלב')).toBe('carton');
  });
  it('anything else is a carton', () => {
    expect(iconFor({}, null, null)).toBe('carton');
  });
});

describe('paintFor and swatchFor', () => {
  it('a hex colour wins and is lower-cased', () => {
    expect(paintFor({ color_hex: '#ABCDEF', color: 'שחור' })).toEqual({ clear: false, hex: '#abcdef' });
  });
  it('matches a Hebrew colour by the stem, so inflected forms find the swatch', () => {
    expect(paintFor({ color: 'שחורה' })).toEqual({ clear: false, hex: '#25282c' });
    expect(paintFor({ color: 'כחולים' })).toEqual({ clear: false, hex: '#1f5fa8' });
  });
  it('clear film is recognised by name', () => {
    expect(paintFor({ color: 'שקוף' })).toEqual({ clear: true });
    expect(paintFor({ color: 'Transparent' })).toEqual({ clear: true });
    expect(paintFor({ color: 'שקופה' })).toEqual({ clear: true });
  });
  it('an unknown or missing colour is a neutral grey', () => {
    expect(paintFor({ color: 'ורוד' })).toEqual({ clear: false, hex: '#8a9096' });
    expect(paintFor({})).toEqual({ clear: false, hex: '#8a9096' });
    expect(paintFor({ color: 5 })).toEqual({ clear: false, hex: '#8a9096' });
  });
  it('swatchFor names the swatch shown, or null for a custom hex', () => {
    expect(swatchFor({ color: 'שחור' })).toBe('שחור');
    expect(swatchFor({ color: 'שקוף' })).toBe('שקוף');
    expect(swatchFor({ color_hex: '#123456' })).toBeNull();
    expect(swatchFor({ color_hex: '#25282C' })).toBe('שחור');
  });
});

describe('shade and luminance', () => {
  it('mixes toward white and black', () => {
    expect(shade('#000000', 1)).toBe('#ffffff');
    expect(shade('#ffffff', -1)).toBe('#000000');
    expect(shade('#808080', 0)).toBe('#808080');
    expect(shade('#ff0000', 0.5)).toBe('#ff8080');
    expect(shade('#ffffff', -0.5)).toBe('#808080');
  });
  it('relative luminance runs from black to white', () => {
    expect(luminance('#000000')).toBeCloseTo(0);
    expect(luminance('#ffffff')).toBeCloseTo(1, 3);
    expect(luminance('#ffffff')).toBeGreaterThan(luminance('#808080'));
  });
});

describe('dimsFor', () => {
  it('a width and height draw as a rectangle with a sticker label', () => {
    expect(dimsFor({ size_w_cm: '75', size_h_cm: '90' }, 'drawstring')).toEqual({ w: 75, h: 90, sized: true, label: '75×90' });
  });
  it('a width alone draws a square with a one-dimension label', () => {
    expect(dimsFor({ size_w_cm: '50' }, 'flat')).toEqual({ w: 50, h: 50, sized: true, label: '50' });
  });
  it('stretch film is a roll as tall as its width and half as wide', () => {
    expect(dimsFor({ size_w_cm: '50' }, 'film')).toEqual({ w: 25, h: 50, sized: true, label: '50' });
  });
  it('clamps oversize products to the drawing frame', () => {
    const d = dimsFor({ size_w_cm: '400', size_h_cm: '400' }, 'carton');
    expect(d.w).toBe(FRAME_CM);
    expect(d.h).toBe(FRAME_CM);
    expect(d.label).toBe('400×400');
  });
  it('a product with no size gets a nominal drawing and no label', () => {
    expect(dimsFor({}, 'carton')).toEqual({ w: 40, h: 34, sized: false, label: null });
    expect(dimsFor({ size_w_cm: 'abc' }, 'carton').sized).toBe(false);
    expect(dimsFor({ size_w_cm: '-5' }, 'carton').sized).toBe(false);
  });
  it('rounds labels to one decimal', () => {
    expect(dimsFor({ size_w_cm: '50.25', size_h_cm: '60' }, 'flat').label).toBe('50.3×60');
  });
});
