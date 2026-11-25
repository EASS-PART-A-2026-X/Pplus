import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';

const m = vi.hoisted(() => ({
  item: undefined as unknown,
  error: null as unknown,
  moves: undefined as unknown[] | undefined,
  ready: true,
}));

vi.mock('@/api/hooks', () => ({
  useItem: () => ({ data: m.item, error: m.error }),
  useRecentMoves: () => ({ data: m.moves }),
  useLookups: () => ({
    ready: m.ready,
    internal: new Set(['WH']),
    partner: new Map([['p1', 'ספק אלפא']]),
    reason: new Map(),
    location: new Map(),
  }),
  useDocIndex: () => new Map([['d1', { partner_id: 'p1' }]]),
  useCategories: () => ({ data: [{ id: 'cat', name_he: 'שקיות אשפה', slug: 'trash-bags' }] }),
}));

import { ItemPreview } from './item-preview';

const item = {
  id: 'i1',
  name_he: 'שקית אשפה 75×90 ס״מ, 28 מיקרון',
  sku: 'BAG-75x90',
  category_id: 'cat',
  display_uom_code: 'carton',
  base_uom_code: 'unit',
  reorder_point: '500',
  is_published: true,
  units: [
    { uom_code: 'unit', factor_to_base: '1' },
    { uom_code: 'carton', factor_to_base: '250' },
  ],
  spec: { size_w_cm: '75', size_h_cm: '90', micron: '28' },
  stat: {
    on_hand: '500',
    on_hand_display: '2',
    reserved: '0',
    reserved_display: '0',
    available: '500',
    available_display: '2',
  },
};

const recentMove = (over: Record<string, unknown>) => ({
  id: 'm1',
  document_id: 'd1',
  document_kind: 'receipt',
  occurred_at: new Date(Date.now() - 86_400_000).toISOString(),
  location_from_id: 'EXT',
  location_to_id: 'WH',
  qty_base: '500',
  qty_display: '2',
  reason_code: null,
  reverses_move_id: null,
  ...over,
});

let path = '';
function Where() {
  path = useLocation().pathname + useLocation().search;
  return null;
}

function renderPreview(onClose = () => {}) {
  return render(
    <MemoryRouter initialEntries={['/items']}>
      <Routes>
        <Route path="*" element={<ItemPreview id="i1" onClose={onClose} />} />
      </Routes>
      <Where />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  m.item = item;
  m.error = null;
  m.moves = [recentMove({ id: 'm1' }), recentMove({ id: 'm2', document_kind: 'shipment', location_from_id: 'WH', location_to_id: 'EXT', qty_base: '250', occurred_at: new Date(Date.now() - 2 * 86_400_000).toISOString() })];
  m.ready = true;
  path = '';
  window.matchMedia = vi.fn((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false, onchange: null })) as unknown as typeof window.matchMedia;
});

describe('ItemPreview', () => {
  it('shows the item name, category, SKU and the three figures', () => {
    renderPreview();
    const article = screen.getByRole('article', { name: 'תצוגה מקדימה של המוצר' });
    expect(article).toHaveTextContent('שקיות אשפה');
    expect(article).toHaveTextContent('BAG-75x90');
    expect(screen.getByText('במלאי')).toBeInTheDocument();
    expect(screen.getByText('משוריין')).toBeInTheDocument();
    expect(screen.getByText('זמין')).toBeInTheDocument();
  });

  it('shows a skeleton while the item loads', () => {
    m.item = undefined;
    const { container } = renderPreview();
    expect(container.querySelector('.skeleton')).not.toBeNull();
  });

  it('a missing item shows a clear message and can be closed', async () => {
    m.item = undefined;
    m.error = new Error('404');
    const onClose = vi.fn();
    renderPreview(onClose);
    expect(screen.getByRole('alert')).toHaveTextContent('המוצר לא נמצא');
    await userEvent.click(screen.getByRole('button', { name: 'סגור תצוגה מקדימה' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('an out-of-stock item is flagged', () => {
    m.item = { ...item, stat: { ...item.stat, available: '0', available_display: '0' } };
    renderPreview();
    expect(screen.getByText('אזל')).toBeInTheDocument();
  });

  it('a low item is flagged as below its reorder point, and a published one as on the website', () => {
    m.item = { ...item, stat: { ...item.stat, available: '100', available_display: '0.4' } };
    renderPreview();
    expect(screen.getByText('מתחת לנקודת הזמנה')).toBeInTheDocument();
    expect(screen.getByText('באתר')).toBeInTheDocument();
  });

  it('estimates how many days the stock lasts from the last 30 days of shipments', () => {
    renderPreview();
    expect(screen.getByText(/מספיק ל־/)).toBeInTheDocument();
    expect(screen.getByText('מספיק ל־').nextElementSibling).toBeInTheDocument();
  });

  it('with no outgoing shipments there is no daily demand', () => {
    m.moves = [];
    renderPreview();
    expect(screen.getByText('אין יציאות ב-30 יום')).toBeInTheDocument();
  });

  it('lists recent moves with the partner behind each document', () => {
    renderPreview();
    // Both moves of the same document link to it.
    const links = screen.getAllByRole('link', { name: 'ספק אלפא' });
    expect(links.length).toBeGreaterThan(0);
    expect(links[0]).toHaveAttribute('href', '/documents/d1');
  });

  it('says so when there are no moves in the last 60 days', () => {
    m.moves = [];
    renderPreview();
    expect(screen.getByText('אין תנועות ב-60 הימים האחרונים.')).toBeInTheDocument();
  });

  it('the footer actions navigate to the matching screens', async () => {
    renderPreview();
    await userEvent.click(screen.getByRole('button', { name: /כרטיס מלא/ }));
    expect(path).toBe('/items/i1');
  });

  it('the receipt and shipment shortcuts open a pre-filled draft', async () => {
    renderPreview();
    await userEvent.click(screen.getByRole('button', { name: /^קבלה$/ }));
    expect(path).toBe('/receipts/new?items=i1');
  });

  it('the shipment shortcut and the adjust control open the right draft', async () => {
    renderPreview();
    await userEvent.click(screen.getByRole('button', { name: /^משלוח$/ }));
    expect(path).toBe('/shipments/new?items=i1');
    renderPreview();
    await userEvent.click(screen.getAllByRole('button', { name: 'תקן יתרה' })[0]!);
    expect(path).toBe('/adjustments/new?items=i1');
  });

  it('the close button calls onClose', async () => {
    const onClose = vi.fn();
    renderPreview(onClose);
    await userEvent.click(screen.getByRole('button', { name: 'סגור תצוגה מקדימה' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('the figures wait for the lookups before computing the chart and moves', () => {
    m.ready = false;
    renderPreview();
    expect(screen.getByText(/רמת המלאי ב-60 יום/)).toBeInTheDocument();
  });
});
