import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { renderAt } from '@/test/render';
import type { Layout, Rack } from './model';
import { ReservePanel } from './reserve-panel';
import { SiteBar } from './site-bar';

vi.mock('@/api/client', async (orig) => ({ ...(await orig<typeof import('@/api/client')>()), api: fakeApiClient }));

const item = { id: 'i1', name_he: 'שקית 50', sku: 'BAG-50', barcode: null, is_active: true, display_uom_code: 'unit', stat: { available: '0', available_display: '0' } };

beforeEach(() => {
  setFixtures({ items: [item], shape: { profile: 'basic', capabilities: [], terminology: {}, rules: {} }, locations: [], categories: [], uoms: [], reasons: [], customers: [], suppliers: [], documents: [], moves: [], audit: [] });
  window.matchMedia = vi.fn((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false, onchange: null })) as unknown as typeof window.matchMedia;
});

const rack: Rack = { id: 'r1', code: 'A-01', zoneId: 'a', kind: 'rack', x: 5, z: 5, rot: 0, bays: 2, levels: 2 };
const layout: Layout = { width: 20, depth: 20, slotCapacity: 10, assign: {}, zones: [{ id: 'a', name: 'א', color: '#0F6E56', x: 0, z: 0, w: 20, d: 20 }], racks: [rack], docks: [] };

describe('ReservePanel', () => {
  it('shows the whole rack by default, with the levels of the rack to choose from', () => {
    renderAt('/warehouse', <ReservePanel layout={layout} rack={rack} apply={() => true} />);
    const group = screen.getByRole('group', { name: 'שמירת מקום למוצר' });
    expect(within(group).getByRole('button', { name: 'שמור את כל המדף A-01' })).toBeDisabled();
    const scope = within(group).getByRole('combobox', { name: 'היקף השמירה' });
    expect(within(scope).getAllByRole('option')).toHaveLength(3);
  });

  it('saves the chosen product on the chosen level and reports the result', async () => {
    const apply = vi.fn((_r: unknown) => true);
    const user = userEvent.setup();
    renderAt('/warehouse', <ReservePanel layout={layout} rack={rack} apply={apply} />);
    await user.click(screen.getByRole('button', { name: /מוצר לשמירה/ }));
    await user.type(await screen.findByPlaceholderText(/שם, מק״ט/), 'שקית');
    await user.click(await screen.findByRole('option', { name: (n) => n.includes('שקית') }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'היקף השמירה' }), '2');
    await user.click(screen.getByRole('checkbox', { name: /תאים ששמורים/ }));
    await user.click(screen.getByRole('button', { name: 'שמור את קומה 2 במדף A-01' }));
    expect(apply).toHaveBeenCalledTimes(1);
    const result = apply.mock.calls[0]![0] as { ok: boolean; layout: Layout };
    expect(result.ok).toBe(true);
    expect(Object.values(result.layout.assign).every((v) => v === 'i1')).toBe(true);
  });

  it('clearing with a product clears only that product on the scope; without one it clears the rack', async () => {
    const apply = vi.fn(() => true);
    const user = userEvent.setup();
    renderAt('/warehouse', <ReservePanel layout={layout} rack={rack} apply={apply} />);
    await user.click(screen.getByRole('button', { name: /נקה שיבוצים כאן/ }));
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ ok: false }));
    await user.click(screen.getByRole('button', { name: /מוצר לשמירה/ }));
    await user.type(await screen.findByPlaceholderText(/שם, מק״ט/), 'שקית');
    await user.click(await screen.findByRole('option', { name: (n) => n.includes('שקית') }));
    await user.click(screen.getByRole('button', { name: 'נקה את השמירה למוצר הזה' }));
    expect(apply).toHaveBeenCalledTimes(2);
  });
});

describe('SiteBar', () => {
  const sites = [
    { id: 's1', name: 'מחסן צפון' },
    { id: 's2', name: 'מחסן דרום' },
  ];
  const handlers = () => ({
    onSwitch: vi.fn(),
    onAll: vi.fn(),
    onAdd: vi.fn(),
    onRename: vi.fn(() => true),
    onRemove: vi.fn(),
  });

  it('one tab per warehouse, the active one selected, and the combined view when there are several', async () => {
    const h = handlers();
    const user = userEvent.setup();
    render2(<SiteBar sites={sites} active="s1" all={false} locked={false} {...h} />);
    expect(screen.getByRole('tab', { name: 'מחסן צפון' })).toHaveAttribute('aria-selected', 'true');
    await user.click(screen.getByRole('tab', { name: 'מחסן דרום' }));
    expect(h.onSwitch).toHaveBeenCalledWith('s2');
    await user.click(screen.getByRole('tab', { name: 'כל המחסנים' }));
    expect(h.onAll).toHaveBeenCalled();
  });

  it('a single warehouse has no combined tab', () => {
    render2(<SiteBar sites={[sites[0]!]} active="s1" all={false} locked={false} {...handlers()} />);
    expect(screen.queryByRole('tab', { name: 'כל המחסנים' })).toBeNull();
  });

  it('while editing the other warehouses and the combined view are locked', () => {
    render2(<SiteBar sites={sites} active="s1" all={false} locked {...handlers()} />);
    expect(screen.getByRole('tab', { name: 'מחסן דרום' })).toBeDisabled();
    expect(screen.getByRole('tab', { name: 'כל המחסנים' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /מחסן חדש/ })).toBeDisabled();
  });

  it('adding a warehouse offers a sample, an empty floor, or a copy of this one', async () => {
    const h = handlers();
    const user = userEvent.setup();
    render2(<SiteBar sites={sites} active="s1" all={false} locked={false} {...h} />);
    await user.click(screen.getByRole('button', { name: /מחסן חדש/ }));
    await user.click(await screen.findByRole('menuitem', { name: /מרצפה לדוגמה/ }));
    expect(h.onAdd).toHaveBeenLastCalledWith('template');
    await user.click(screen.getByRole('button', { name: /מחסן חדש/ }));
    await user.click(await screen.findByRole('menuitem', { name: /רצפה ריקה/ }));
    expect(h.onAdd).toHaveBeenLastCalledWith('empty');
    await user.click(screen.getByRole('button', { name: /מחסן חדש/ }));
    await user.click(await screen.findByRole('menuitem', { name: /העתק של מחסן צפון/ }));
    expect(h.onAdd).toHaveBeenLastCalledWith('copy');
  });

  it('renaming goes through a dialog that reports the new name', async () => {
    const h = handlers();
    const user = userEvent.setup();
    render2(<SiteBar sites={sites} active="s1" all={false} locked={false} {...h} />);
    await user.click(screen.getByRole('button', { name: 'פעולות על מחסן צפון' }));
    await user.click(await screen.findByRole('menuitem', { name: /שנה שם/ }));
    const input = await screen.findByRole('textbox', { name: /שם/ });
    expect(input).toHaveValue('מחסן צפון');
    await user.clear(input);
    await user.type(input, 'מחסן חדש');
    await user.click(screen.getByRole('button', { name: 'שמור שם' }));
    expect(h.onRename).toHaveBeenCalledWith('מחסן חדש');
  });

  it('a rename the page refuses keeps the dialog open', async () => {
    const h = handlers();
    h.onRename = vi.fn(() => false);
    const user = userEvent.setup();
    render2(<SiteBar sites={sites} active="s1" all={false} locked={false} {...h} />);
    await user.click(screen.getByRole('button', { name: 'פעולות על מחסן צפון' }));
    await user.click(await screen.findByRole('menuitem', { name: /שנה שם/ }));
    await user.click(screen.getByRole('button', { name: 'שמור שם' }));
    expect(h.onRename).toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: /שם/ })).toBeInTheDocument();
  });

  it('removing asks first, then removes; the last warehouse cannot be removed', async () => {
    const h = handlers();
    const user = userEvent.setup();
    render2(<SiteBar sites={sites} active="s1" all={false} locked={false} {...h} />);
    await user.click(screen.getByRole('button', { name: 'פעולות על מחסן צפון' }));
    await user.click(await screen.findByRole('menuitem', { name: /מחק את המחסן/ }));
    await user.click(await screen.findByRole('button', { name: 'מחק מחסן' }));
    await waitFor(() => expect(h.onRemove).toHaveBeenCalled());
  });

  it('with one warehouse the removal entry is disabled', async () => {
    const user = userEvent.setup();
    render2(<SiteBar sites={[sites[0]!]} active="s1" all={false} locked={false} {...handlers()} />);
    await user.click(screen.getByRole('button', { name: 'פעולות על מחסן צפון' }));
    expect(await screen.findByRole('menuitem', { name: /מחק את המחסן/ })).toHaveAttribute('data-disabled');
  });

  it('in the combined view there is no per-warehouse menu and copying is off', async () => {
    const user = userEvent.setup();
    render2(<SiteBar sites={sites} active="s1" all {...handlers()} locked={false} />);
    expect(screen.queryByRole('button', { name: /פעולות על/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: /מחסן חדש/ }));
    expect(await screen.findByRole('menuitem', { name: /העתק של/ })).toHaveAttribute('data-disabled');
  });
});

import { render } from '@testing-library/react';
function render2(el: React.ReactElement) {
  return render(el);
}
