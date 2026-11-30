import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ItemFull } from '@/api/client';
import { fakeApiClient } from '@/test/fakeApi';
import { makeClient } from '@/test/render';
import { UnitFactorsButton } from './unit-factors';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const item = {
  id: 'i1',
  version: 3,
  base_uom_code: 'unit',
  display_uom_code: 'carton',
  units: [
    { uom_code: 'unit', parent_uom_code: null, factor_to_parent: null, factor_to_base: '1', rounding: 0 },
    { uom_code: 'carton', parent_uom_code: 'unit', factor_to_parent: '100', factor_to_base: '100', rounding: 0 },
    { uom_code: 'pallet', parent_uom_code: 'carton', factor_to_parent: '80', factor_to_base: '8000', rounding: 0 },
  ],
} as unknown as ItemFull;

const mount = (it = item) => render(<QueryClientProvider client={makeClient()}><UnitFactorsButton item={it} n={1} /></QueryClientProvider>);

describe('UnitFactorsButton (receipt line)', () => {
  it('changes cartons per pallet and sends the whole chain with the item version', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('button', { name: 'ערוך פריסת מוצר בשורה 1' }));
    const save = screen.getByRole('button', { name: 'שמור' });
    expect(save).toBeDisabled();
    const field = screen.getByRole('textbox', { name: /כמה .* במשטח/ });
    await user.clear(field);
    await user.type(field, '60');
    await user.click(save);
    await waitFor(() => expect(fakeApiClient.PUT).toHaveBeenCalledWith('/api/v1/items/{item_id}/units', expect.objectContaining({ body: expect.objectContaining({ version: 3 }) })));
    const body = (fakeApiClient.PUT as ReturnType<typeof vi.fn>).mock.calls.at(-1)![1].body;
    expect(body.units.find((u: { uom_code: string }) => u.uom_code === 'pallet').factor_to_parent).toBe('60');
    expect(body.units.find((u: { uom_code: string }) => u.uom_code === 'carton').factor_to_parent).toBe('100');
  });

  it('refuses a zero factor and offers nothing for an item with a single unit', async () => {
    const user = userEvent.setup();
    const { unmount } = mount();
    await user.click(screen.getByRole('button', { name: 'ערוך פריסת מוצר בשורה 1' }));
    const field = screen.getByRole('textbox', { name: /כמה .* במשטח/ });
    await user.clear(field);
    await user.type(field, '0');
    expect(screen.getByRole('button', { name: 'שמור' })).toBeDisabled();
    unmount();
    mount({ ...item, units: [item.units[0]!] } as ItemFull);
    expect(screen.queryByRole('button', { name: /פריסת מוצר/ })).toBeNull();
  });
});
