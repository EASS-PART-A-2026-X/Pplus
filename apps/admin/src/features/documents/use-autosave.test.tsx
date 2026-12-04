import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { newLine } from './lines';
import { EMPTY_PAYLOAD, payloadOf, useDocumentAutosave, type Head } from './use-autosave';

const head = (over: Partial<Head> = {}): Head => ({ partner: 'c1', external_ref: ' PO-1 ', date: '2026-01-02', notes: ' hi ', reason: '', from: '', to: '', ...over });
const line = (over = {}) => newLine({ item_id: 'i1', uom_code: 'unit', qty: '5', ...over });

describe('payloadOf', () => {
  it('keeps only complete lines, trims text and sends the date only when it changed', () => {
    const p = payloadOf('shipment', head(), [line(), newLine({}), line({ qty: '0' })], '2026-01-02');
    expect(p.lines).toHaveLength(1);
    expect(p).toMatchObject({ partner: 'c1', external_ref: 'PO-1', notes: 'hi', date: null });
    expect(payloadOf('shipment', head(), [line()], '2026-01-01').date).toBe('2026-01-02');
  });

  it('negates an adjustment line that removes stock and drops the partner', () => {
    const p = payloadOf('adjustment', head({ reason: 'damaged' }), [line({ sign: -1 })], '2026-01-02');
    expect(p.lines[0]!.qty).toBe('-5');
    expect(p).toMatchObject({ partner: '', reason: 'damaged' });
  });
});

describe('useDocumentAutosave', () => {
  const base = { kind: 'shipment' as const, head: head(), baseDate: '2026-01-02', headReady: true, enabled: true };

  it('is creatable only with a ready header and at least one complete line', () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const a = renderHook(() => useDocumentAutosave({ ...base, lines: [line()], isSaved: true, save }));
    expect(a.result.current.creatable).toBe(true);
    const b = renderHook(() => useDocumentAutosave({ ...base, lines: [newLine({})], isSaved: true, save }));
    expect(b.result.current.creatable).toBe(false);
    const c = renderHook(() => useDocumentAutosave({ ...base, headReady: false, lines: [line()], isSaved: true, save }));
    expect(c.result.current.creatable).toBe(false);
  });

  it('a new document counts its first value as unsaved and saves it', async () => {
    vi.useFakeTimers();
    const save = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useDocumentAutosave({ ...base, lines: [line()], isSaved: false, save }));
    expect(result.current.auto.dirty).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0]).toEqual(result.current.payload);
    vi.useRealTimers();
  });

  it('a saved document starts clean and saves nothing until it changes', async () => {
    vi.useFakeTimers();
    const save = vi.fn().mockResolvedValue(undefined);
    const { result, rerender } = renderHook(({ qty }) => useDocumentAutosave({ ...base, lines: [line({ qty })], isSaved: true, save }), { initialProps: { qty: '5' } });
    expect(result.current.auto.dirty).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(save).not.toHaveBeenCalled();
    rerender({ qty: '6' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(save).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('EMPTY_PAYLOAD never equals a real payload', () => {
    expect(EMPTY_PAYLOAD).not.toEqual(payloadOf('shipment', head({ partner: '' }), [], '2026-01-02'));
  });
});
