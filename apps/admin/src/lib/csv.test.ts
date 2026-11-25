import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadCsv } from './csv';

describe('downloadCsv', () => {
  let blobs: Blob[];
  let clicked: HTMLAnchorElement[];

  beforeEach(() => {
    blobs = [];
    clicked = [];
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-05T12:00:00Z'));
    vi.stubGlobal('URL', Object.assign(URL, {
      createObjectURL: vi.fn((b: Blob) => {
        blobs.push(b);
        return 'blob:fake';
      }),
      revokeObjectURL: vi.fn(),
    }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes a UTF-8 BOM, CRLF rows, and escapes quotes, commas and newlines', async () => {
    downloadCsv('stock', ['שם', 'הערה'], [
      ['כוס', 'a,b'],
      ['x"y', 'line\nbreak'],
      [null, undefined],
      [3, 4.5],
    ]);
    expect(blobs).toHaveLength(1);
    const bytes = new Uint8Array(await blobs[0]!.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    expect(text.slice(1)).toBe('שם,הערה\r\nכוס,"a,b"\r\n"x""y","line\nbreak"\r\n,\r\n3,4.5');
    expect(blobs[0]!.type).toBe('text/csv;charset=utf-8');
  });

  it('names the file with the date, clicks the link, removes it, then revokes the URL', () => {
    downloadCsv('moves', ['a'], []);
    expect(clicked).toHaveLength(1);
    expect(clicked[0]!.download).toBe('pplus-moves-2026-11-05.csv');
    expect(clicked[0]!.href).toBe('blob:fake');
    expect(document.body.contains(clicked[0]!)).toBe(false);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fake');
  });
});
