import { afterEach, describe, expect, it, vi } from 'vitest';
import { postStream } from '../features/assistant/stream';
import { scanReceiptImage } from '../features/documents/receipt-scan';
import { setCsrfToken } from './client';

afterEach(() => {
  setCsrfToken(null);
  vi.unstubAllGlobals();
});

/** The calls that bypass the API client must carry the session's CSRF token themselves. */
describe('CSRF token on raw fetch calls', () => {
  const calls = {
    'assistant stream': async () => {
      for await (const _ of postStream('/p', {}, 'k'));
    },
    'receipt scan': () => scanReceiptImage(new Blob(['x'], { type: 'image/jpeg' })),
  };

  for (const [name, call] of Object.entries(calls)) {
    it(`${name} sends X-CSRF-Token with a session`, async () => {
      setCsrfToken('tok');
      const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
      vi.stubGlobal('fetch', fetchMock);
      await call();
      expect(fetchMock.mock.calls[0]![1].headers['X-CSRF-Token']).toBe('tok');
    });

    it(`${name} sends no token without a session`, async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
      vi.stubGlobal('fetch', fetchMock);
      await call();
      expect(fetchMock.mock.calls[0]![1].headers).not.toHaveProperty('X-CSRF-Token');
    });
  }
});
