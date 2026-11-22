import { expect, test } from '@playwright/test';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { DataTable, useTableState, type Column } from '@/components/data-table';
import { Delta, UnitQty, UnitToggle } from '@/components/numbers';
import { PageHeader } from '@/components/ui';
import { convertQty, fmtDelta, fmtQtyIn, nextUnit, pctChange, unitLadder } from '@/lib/format';

const html = (el: ReactElement, url = '/') => renderToStaticMarkup(<MemoryRouter initialEntries={[url]}>{el}</MemoryRouter>);

/* ── G-7 pure helpers ─────────────────────────────────────────────────── */

test.describe('delta vs the previous period', () => {
  test('percent change; no base → null', () => {
    expect(pctChange(112, 100)).toBeCloseTo(12);
    expect(pctChange(50, 100)).toBe(-50);
    expect(pctChange(5, 0)).toBeNull();
  });
  test('▲ / ▼ with a percent, one decimal under 10%', () => {
    expect(fmtDelta(112, 100)).toEqual({ dir: 'up', pct: expect.closeTo(12, 5), text: '▲12%' });
    expect(fmtDelta(92, 100).text).toBe('▼8%');
    expect(fmtDelta(102.5, 100).text).toBe('▲2.5%');
    expect(fmtDelta(300, 100).text).toBe('▲200%');
  });
  test('flat, new and both zero', () => {
    expect(fmtDelta(100, 100)).toMatchObject({ dir: 'flat', text: 'ללא שינוי' });
    expect(fmtDelta(100.01, 100)).toMatchObject({ dir: 'flat', text: 'ללא שינוי' });
    expect(fmtDelta(0, 0)).toMatchObject({ dir: 'flat', text: 'ללא שינוי' });
    expect(fmtDelta(4, 0)).toMatchObject({ dir: 'up', pct: null, text: 'חדש' });
  });
});

const units = [
  { uom_code: 'carton', factor_to_base: '250' },
  { uom_code: 'unit', factor_to_base: '1' },
  { uom_code: 'roll', factor_to_base: '25' },
];

test.describe('units', () => {
  test('ladder is smallest first, drops broken factors and duplicates', () => {
    expect(unitLadder([...units, { uom_code: 'roll', factor_to_base: '25' }, { uom_code: 'x', factor_to_base: '0' }]).map((u) => u.uom_code)).toEqual([
      'unit',
      'roll',
      'carton',
    ]);
  });
  test('cycles יח׳ → גליל → קרטון → יח׳', () => {
    expect(nextUnit(units, 'unit')).toBe('roll');
    expect(nextUnit(units, 'roll')).toBe('carton');
    expect(nextUnit(units, 'carton')).toBe('unit');
    expect(nextUnit(units, 'pallet')).toBe('unit');
    expect(nextUnit([], 'unit')).toBe('unit');
  });
  test('converts a base quantity', () => {
    expect(convertQty(500, '25')).toBe(20);
    expect(convertQty(500, '0')).toBe(500);
    expect(fmtQtyIn(500, units, 'carton')).toBe('2 קרטונים');
    expect(fmtQtyIn(250, units, 'carton')).toBe('1 קרטון');
    expect(fmtQtyIn(100, units, 'carton')).toBe('0.4 קרטונים');
    expect(fmtQtyIn(500, units, 'roll', true)).toBe('20 גל׳');
  });
});

test.describe('G-7 components', () => {
  test('Delta colours by which way is good, and speaks the change', () => {
    const up = renderToStaticMarkup(<Delta current={112} previous={100} vs="מול 30 יום קודמים" />);
    expect(up).toContain('data-delta="up"');
    expect(up).toContain('text-bag');
    expect(up).toContain('▲12%');
    expect(up).toContain('עלייה של 12%');
    expect(up).toContain('מול 30 יום קודמים');
    expect(renderToStaticMarkup(<Delta current={112} previous={100} good="down" />)).toContain('text-danger');
    expect(renderToStaticMarkup(<Delta current={112} previous={100} good="none" />)).toContain('text-ink-2');
  });
  test('UnitToggle names the next unit and hides for one unit', () => {
    const out = renderToStaticMarkup(<UnitToggle units={units} value="roll" onChange={() => {}} />);
    expect(out).toContain('aria-label="גלילים: מוצג ביחידה הזו. החלף לקרטונים"');
    expect(renderToStaticMarkup(<UnitToggle units={[units[1]!]} value="unit" onChange={() => {}} />)).toBe('');
  });
  test('UnitQty shows the base quantity in the chosen unit', () => {
    const out = renderToStaticMarkup(<UnitQty qtyBase={750} units={units} defaultUnit="carton" />);
    expect(out).toContain('>3<');
    expect(out).toContain('קר׳');
    expect(out).toContain('החלף ליח׳');
  });
});

/* ── G-1 / G-2 render checks (server render; interaction is covered on real pages) ── */

type Row = { id: string; name: string; qty: number };
const cols: Column<Row>[] = [
  { id: 'name', header: 'מוצר', cell: (r) => r.name, sortValue: (r) => r.name },
  { id: 'qty', header: 'כמות', num: true, cell: (r) => r.qty, sortValue: (r) => r.qty, firstDir: 'desc' },
  { id: 'note', header: 'הערה', cell: () => '—', className: 'hidden @min-[760px]:table-cell' },
];
const rows: Row[] = [
  { id: 'a', name: 'שקית', qty: 3 },
  { id: 'b', name: 'גליל', qty: 9 },
];

function Harness(p: { rows?: Row[]; loading?: boolean; bulk?: boolean }) {
  const t = useTableState({ filters: ['status'], defaultSort: { key: 'name', dir: 'asc' } });
  return (
    <DataTable
      label="מוצרים"
      rows={p.rows}
      loading={p.loading}
      columns={cols}
      rowKey={(r) => r.id}
      state={t}
      search={{ placeholder: 'חיפוש' }}
      quickFilters={[
        { param: 'status', value: null, label: 'הכול' },
        { param: 'status', value: 'low', label: 'נמוך', count: 2 },
      ]}
      activeFilters={t.filters.status ? [{ param: 'status', label: 'מצב: נמוך' }] : []}
      onRowClick={() => {}}
      bulkActions={p.bulk ? () => null : undefined}
      empty="עוד אין מוצרים."
    />
  );
}

test.describe('DataTable', () => {
  test('headers: sortable ones carry aria-sort; the default sort is ascending', () => {
    const out = html(<Harness rows={rows} />);
    expect(out).toContain('aria-sort="ascending"');
    expect(out).toContain('aria-sort="none"');
    expect(out).toMatch(/<th scope="col" class="hidden @min-\[760px\]:table-cell">הערה<\/th>/);
    expect(out).toContain('class="dt"');
    expect(out).toContain('aria-label="מוצרים"');
    expect(out).toContain('md:[&amp;_thead_th]:top-16');
  });
  test('sort, search and filter come from the URL', () => {
    const out = html(<Harness rows={rows} />, '/?sort=-qty&q=abc&status=low');
    expect(out).toMatch(/aria-sort="descending"[^>]*>|<th[^>]*aria-sort="descending"/);
    expect(out).toContain('value="abc"');
    expect(out).toMatch(/aria-pressed="true"[^>]*>נמוך/);
    expect(out).toContain('מצב: נמוך');
    expect(out).toContain('נקה הכול');
  });
  test('rows are focusable for J/K and Enter; footer counts them', () => {
    const out = html(<Harness rows={rows} />);
    expect(out.match(/<tr data-row=/g)?.length).toBe(2);
    expect(out).toContain('tabindex="0"');
    expect(out).toContain('2 שורות');
    expect(out).toContain('data-page-filter="true"');
  });
  test('loading renders skeleton rows under the real header', () => {
    const out = html(<Harness loading />);
    expect(out).toContain('aria-busy="true"');
    expect(out.match(/class="skeleton/g)?.length).toBe(8 * cols.length);
  });
  test('empty vs no results', () => {
    expect(html(<Harness rows={[]} />)).toContain('עוד אין מוצרים.');
    const filtered = html(<Harness rows={[]} />, '/?status=low');
    expect(filtered).toContain('אין שורות שמתאימות לסינון.');
    expect(filtered).toContain('נקה סינון');
  });
  test('selection adds a checkbox column with a select-all', () => {
    const out = html(<Harness rows={rows} bulk />);
    expect(out).toContain('aria-label="בחר הכול"');
    expect(out.match(/type="checkbox"/g)?.length).toBe(3);
  });
  test('show more: only the first page renders', () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ id: String(i), name: `n${i}`, qty: i }));
    function Long() {
      const t = useTableState();
      return <DataTable label="x" rows={many} columns={cols} rowKey={(r) => r.id} state={t} />;
    }
    const out = html(<Long />);
    expect(out.match(/<tr data-row=/g)?.length).toBe(50);
    expect(out).toContain('מוצגות 50 מתוך 120');
    expect(out).toContain('הצג עוד 50');
  });
});

test.describe('PageHeader', () => {
  test('desktop: overflow menu and one primary button; legacy actions still render', () => {
    const out = html(
      <PageHeader
        title="מוצרים"
        meta="12 מוצרים"
        primary={{ label: 'מוצר חדש', to: '/items/new' }}
        overflow={[{ label: 'ייצוא CSV', onSelect: () => {} }]}
        actions={<span>legacy</span>}
      />,
    );
    expect(out).toContain('<h1');
    expect(out).toContain('מוצר חדש');
    expect(out).toContain('aria-label="פעולות נוספות"');
    expect(out).toContain('legacy');
  });
});
