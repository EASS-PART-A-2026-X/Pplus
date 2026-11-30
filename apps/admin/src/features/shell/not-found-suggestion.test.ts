import { describe, expect, it } from 'vitest';
import { suggestPath } from './not-found-suggestion';

const KNOWN = ['/today', '/items', '/items/new', '/receipts', '/receipts/new', '/shipments', '/moves', '/settings'];

describe('suggestPath', () => {
  it('fixes a one-letter typo in the first segment and keeps the rest', () => {
    expect(suggestPath('/reciepts', KNOWN)).toBe('/receipts');
    expect(suggestPath('/item/abc', KNOWN)).toBe('/items/abc');
    expect(suggestPath('/Shipment/', KNOWN)).toBe('/shipments');
  });
  it('stays quiet for a real screen or something far from any screen', () => {
    expect(suggestPath('/items/zzz', KNOWN)).toBeNull();
    expect(suggestPath('/banana', KNOWN)).toBeNull();
    expect(suggestPath('/', KNOWN)).toBeNull();
  });
});
