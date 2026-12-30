import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fake, fakeApiClient, setFixtures } from '@/test/fakeApi';
import { Providers } from '@/test/render';
import { NOTES_KEY, usePartnerNotes } from './notes';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

/*
 * Notes live on the server since phase B1 (`/customers|suppliers/{id}/notes`). Notes a browser kept
 * locally before that are sent to the API once and then removed from the browser.
 */

const wrapper = Providers;
const hook = (kind: 'customer' | 'supplier', id: string | undefined) => renderHook(() => usePartnerNotes(kind, id), { wrapper });

beforeEach(() => {
  localStorage.clear();
  setFixtures({});
});

describe('usePartnerNotes', () => {
  it('lists a partner\'s notes newest first, with author and time', async () => {
    const { result } = hook('customer', 'c1');
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.notes).toEqual([]);
    await act(async () => {
      await result.current.add('  ראשונה  ');
    });
    await act(async () => {
      await result.current.add('שנייה');
    });
    await waitFor(() => expect(result.current.notes.map((n) => n.text)).toEqual(['שנייה', 'ראשונה']));
    expect(result.current.notes[0]).toMatchObject({ author: 'מנהל' });
    // The text is sent trimmed.
    expect(fake.calls.find((c) => c.method === 'POST')?.body).toEqual({ body: 'ראשונה' });
  });

  it('a blank note, or one without a partner, is not sent', async () => {
    const { result } = hook('customer', 'c1');
    let returned: unknown = 'unset';
    await act(async () => {
      returned = await result.current.add('   ');
    });
    expect(returned).toBeNull();
    const none = hook('customer', undefined);
    await act(async () => {
      returned = await none.result.current.add('x');
    });
    expect(returned).toBeNull();
    expect(fake.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('removes a note, and restoring it writes it again', async () => {
    const { result } = hook('supplier', 's1');
    await act(async () => {
      await result.current.add('a');
    });
    await waitFor(() => expect(result.current.notes).toHaveLength(1));
    const note = result.current.notes[0]!;
    let ok = false;
    await act(async () => {
      ok = await result.current.remove(note.id);
    });
    expect(ok).toBe(true);
    await waitFor(() => expect(result.current.notes).toEqual([]));
    await act(async () => {
      await result.current.restore(note);
    });
    await waitFor(() => expect(result.current.notes.map((n) => n.text)).toEqual(['a']));
  });

  it('a failed save says so and returns null', async () => {
    const { toast } = await import('sonner');
    const { result } = hook('customer', 'c1');
    fake.failures.set('POST /api/v1/customers/{customer_id}/notes', { status: 500, body: { code: 'internal', message_he: 'שגיאה', title: 'Error' } });
    let returned: unknown = 'unset';
    await act(async () => {
      returned = await result.current.add('x');
    });
    expect(returned).toBeNull();
    expect(toast.error).toHaveBeenCalled();
  });

  it('notes of different partners and kinds are kept apart', async () => {
    const a = hook('customer', 'same');
    const b = hook('supplier', 'same');
    await act(async () => {
      await a.result.current.add('לקוח');
      await b.result.current.add('ספק');
    });
    await waitFor(() => expect(a.result.current.notes.map((n) => n.text)).toEqual(['לקוח']));
    await waitFor(() => expect(b.result.current.notes.map((n) => n.text)).toEqual(['ספק']));
  });

  it('sends the notes this browser kept before B1 to the API once, oldest first, and clears them here', async () => {
    localStorage.setItem(
      NOTES_KEY,
      JSON.stringify({
        'customer:c1': [
          { id: 'l2', text: 'newer', at: '2025-02-01T00:00:00Z' },
          { id: 'l1', text: 'older', at: '2025-01-01T00:00:00Z' },
        ],
        'customer:c2': [{ id: 'x', text: 'other partner', at: '2025-01-01T00:00:00Z' }],
      }),
    );
    const { result } = hook('customer', 'c1');
    await waitFor(() => expect(result.current.notes).toHaveLength(2));
    expect(fake.calls.filter((c) => c.method === 'POST').map((c) => (c.body as { body: string }).body)).toEqual(['older', 'newer']);
    // Only this partner's notes left the browser.
    expect(Object.keys(JSON.parse(localStorage.getItem(NOTES_KEY)!))).toEqual(['customer:c2']);
  });

  it('shows the imported note when the first list, asked for before the import, answers after it', async () => {
    localStorage.setItem(NOTES_KEY, JSON.stringify({ 'customer:c1': [{ id: 'l1', text: 'kept locally', at: '2025-01-01T00:00:00Z' }] }));
    const get = fakeApiClient.GET.bind(fakeApiClient) as unknown as (...a: unknown[]) => Promise<unknown>;
    let answer = () => {};
    const held = new Promise<void>((r) => (answer = r));
    // The first list is read (empty) at once, but its answer is slow to arrive.
    const spy = vi.spyOn(fakeApiClient, 'GET').mockImplementationOnce((async (...a: unknown[]) => {
      const early = await get(...a);
      await held;
      return early;
    }) as never);
    const { toast } = await import('sonner');
    vi.mocked(toast.success).mockClear();
    const { result } = hook('customer', 'c1');
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    await act(async () => answer());
    await waitFor(() => expect(result.current.notes.map((n) => n.text)).toEqual(['kept locally']));
    spy.mockRestore();
  });

  it('a corrupt local store is ignored', async () => {
    localStorage.setItem(NOTES_KEY, '{broken');
    const { result } = hook('customer', 'c1');
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.notes).toEqual([]);
    expect(fake.calls.some((c) => c.method === 'POST')).toBe(false);
  });
});
