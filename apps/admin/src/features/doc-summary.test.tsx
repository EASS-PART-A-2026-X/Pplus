import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';

const m = vi.hoisted(() => ({
  customers: [] as unknown[],
  suppliers: [] as unknown[],
}));
vi.mock('@/api/hooks', () => ({
  useCustomers: () => ({ data: m.customers }),
  useSuppliers: () => ({ data: m.suppliers }),
}));

import { crossing, DocSummary, round } from './doc-summary';

const item = { id: 'i1', name_he: 'שקית 75×90, 28 מיקרון' } as never;
const eff = (over: Partial<{ negative: boolean; itemId: string; before: number; after: number; reorder: number; unit: string }> = {}) => ({
  negative: false,
  itemId: 'i1',
  before: 100,
  after: 80,
  reorder: 50,
  unit: 'unit',
  ...over,
});

describe('crossing (reorder-point rule shared with the post dialog)', () => {
  it('a negative balance outranks everything', () => {
    expect(crossing(eff({ negative: true }))).toBe('negative');
  });
  it('falling below the reorder point, and climbing back above it', () => {
    expect(crossing(eff({ before: 60, after: 40, reorder: 50 }))).toBe('down');
    expect(crossing(eff({ before: 40, after: 60, reorder: 50 }))).toBe('up');
  });
  it('a level exactly at the reorder point counts as still in stock', () => {
    expect(crossing(eff({ before: 60, after: 50, reorder: 50 }))).toBeNull();
    expect(crossing(eff({ before: 60, after: 49.5, reorder: 50 }))).toBe('down');
    expect(crossing(eff({ before: 50, after: 50, reorder: 50 }))).toBeNull();
  });
  it('no reorder point means no crossing', () => {
    expect(crossing(eff({ before: 60, after: 0, reorder: 0 }))).toBeNull();
  });
  it('rounds to one decimal for display', () => {
    expect(round(2.36)).toBe(2.4);
    expect(round(-1.04)).toBe(-1);
  });
});

describe('DocSummary', () => {
  const lines = [
    { key: 'a', item_id: 'i1', qty: '10', uom_code: 'carton', sign: 1 as const },
    { key: 'b', item_id: 'i1', qty: '2', uom_code: 'roll', sign: -1 as const },
    { key: 'empty', item_id: null, qty: '0', uom_code: 'unit', sign: 1 as const },
  ];

  function renderSummary(props: Partial<React.ComponentProps<typeof DocSummary>> = {}) {
    return render(
      <MemoryRouter>
        <DocSummary
          kind="receipt"
          editable
          partnerId=""
          reason={null}
          lines={lines}
          effects={{}}
          allItems={[item]}
          checks={[['ספק נבחר', false], ['שורה אחת לפחות', true]]}
          {...props}
        />
      </MemoryRouter>,
    );
  }

  it('shows the totals per unit, counting only lines with a quantity', () => {
    renderSummary();
    const totals = screen.getByText('סה״כ').parentElement!;
    expect(totals).toHaveTextContent('קרטונים');
    expect(totals).toHaveTextContent('10');
    expect(totals).toHaveTextContent('2');
  });

  it('a shipment shows totals with a sign', () => {
    renderSummary({ kind: 'shipment', lines: [{ key: 'a', item_id: 'i1', qty: '4', uom_code: 'unit', sign: 1 }] });
    // A shipment's totals are shown as outgoing, so the figure is negative.
    expect(screen.getByText(/-4/)).toBeInTheDocument();
  });

  it('with no quantities the totals say so', () => {
    renderSummary({ lines: [] });
    expect(screen.getByText('עוד אין שורות עם כמות.')).toBeInTheDocument();
  });

  it('before posting, it lists what is still missing with done and missing marks', () => {
    renderSummary();
    expect(screen.getByText('לפני הרישום')).toBeInTheDocument();
    expect(screen.getByLabelText('חסר')).toBeInTheDocument();
    expect(screen.getByLabelText('בוצע')).toBeInTheDocument();
  });

  it('when every check passes the summary says it is ready', () => {
    renderSummary({ checks: [['הכול', true]] });
    expect(screen.getByText('מוכן לרישום')).toBeInTheDocument();
  });

  it('shows the stock effect of each line with its warning', () => {
    renderSummary({
      effects: {
        a: eff({ before: 60, after: 40, reorder: 50, unit: 'carton' }),
        b: eff({ negative: true, before: 1, after: -2, unit: 'roll' }),
      },
    });
    expect(screen.getByText('מה יקרה למלאי')).toBeInTheDocument();
    expect(screen.getByText(/יירד מתחת לנקודת ההזמנה/)).toBeInTheDocument();
    expect(screen.getByText('יתרה שלילית')).toBeInTheDocument();
  });

  it('a level climbing back over the reorder point is noted', () => {
    renderSummary({ effects: { a: eff({ before: 20, after: 90, reorder: 50 }) } });
    expect(screen.getByText('יחזור מעל נקודת ההזמנה')).toBeInTheDocument();
  });

  it('the stock effects are hidden when the document is posted', () => {
    renderSummary({ editable: false, doc: { id: 'd', posted_at: '2026-11-05T10:00:00Z', source: 'seed', lines: [] } as never, effects: { a: eff() } });
    expect(screen.queryByText('מה יקרה למלאי')).toBeNull();
  });

  it('a posted record shows when, its movement count and its source', () => {
    renderSummary({
      editable: false,
      doc: {
        id: 'd9',
        posted_at: '2026-11-05T10:00:00Z',
        source: 'reversal',
        lines: [{ moves: [{}, {}] }, { moves: [{}] }],
      } as never,
    });
    const block = screen.getByText('רישום').parentElement!;
    expect(within(block).getByText('תנועות')).toBeInTheDocument();
    expect(within(block).getByText('3')).toBeInTheDocument();
    expect(within(block).getByText('תנועה הפוכה')).toBeInTheDocument();
    expect(within(block).getByRole('link', { name: 'התנועות בספר התנועות' })).toHaveAttribute('href', '/moves?document=d9');
  });

  it('a seed or manual record names its source accordingly', () => {
    renderSummary({ editable: false, doc: { id: 'd', source: 'seed', lines: [] } as never });
    expect(screen.getByText('הקמה')).toBeInTheDocument();
  });

  it('shows the customer with her payment terms and first phone', () => {
    m.customers = [{ id: 'c1', name: 'עיריית ראשון', kind: 'municipality', payment_terms: 'net_30', contacts: [{ phone: '03-5555555' }] }];
    renderSummary({ kind: 'shipment', partnerId: 'c1', reason: null });
    expect(screen.getByRole('link', { name: 'עיריית ראשון' })).toHaveAttribute('href', '/customers/c1');
    expect(screen.getByRole('link', { name: '03-5555555' })).toHaveAttribute('href', 'tel:03-5555555');
    m.customers = [];
  });

  it('shows the supplier with its lead time', () => {
    m.suppliers = [{ id: 's1', name: 'פלסטופק', lead_time_days: 14 }];
    renderSummary({ kind: 'receipt', partnerId: 's1' });
    expect(screen.getByRole('link', { name: 'פלסטופק' })).toHaveAttribute('href', '/suppliers/s1');
    expect(screen.getByText('זמן אספקה 14 ימים')).toBeInTheDocument();
    m.suppliers = [];
  });

  it('an adjustment shows its reason', () => {
    renderSummary({ kind: 'adjustment', reason: 'פגם ביצור' });
    expect(screen.getByText('סיבה')).toBeInTheDocument();
    expect(screen.getByText('פגם ביצור')).toBeInTheDocument();
  });
});
