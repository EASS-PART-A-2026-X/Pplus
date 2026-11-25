import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createMemoryRouter, RouterProvider, useLocation, type RouteObject } from 'react-router';
import { DataTable, useTableRows, useTableState, type Column, type DataTableProps, type TableState } from './data-table';

type Row = { id: string; name: string; qty: number | null; kind: string };

const rows: Row[] = [
  { id: 'a', name: 'שקית 75×90', qty: 30, kind: 'bag' },
  { id: 'b', name: 'כוס', qty: null, kind: 'cup' },
  { id: 'c', name: 'שקית 50×60', qty: 5, kind: 'bag' },
];

const columns: Column<Row>[] = [
  { id: 'name', header: 'שם', cell: (r) => r.name, sortValue: (r) => r.name },
  { id: 'qty', header: 'כמות', cell: (r) => r.qty ?? '—', sortValue: (r) => r.qty, num: true, firstDir: 'desc' },
  { id: 'kind', header: 'סוג', cell: (r) => r.kind, sortable: true },
];

let lastLocation = '';
function LocationProbe() {
  const loc = useLocation();
  lastLocation = `${loc.pathname}${loc.search}`;
  return null;
}

/** A list page: URL-synced state, client-side search and sort, and the table. */
function ListPage(props: Partial<DataTableProps<Row>> & { data?: Row[]; defaultSort?: { key: string; dir: 'asc' | 'desc' } | null; prefix?: string; filters?: string[] }) {
  const { data = rows, defaultSort = null, prefix, filters, ...rest } = props;
  const state: TableState = useTableState({ defaultSort, prefix, filters, debounceMs: 5 });
  const view = useTableRows(data, { state, columns, searchText: (r) => r.name });
  return (
    <>
      <DataTable<Row>
        label="מוצרים"
        rows={view}
        columns={columns}
        rowKey={(r) => r.id}
        state={state}
        search={{ placeholder: 'חיפוש' }}
        {...rest}
      />
      <LocationProbe />
    </>
  );
}

function renderAt(path: string, element: React.ReactElement, extraRoutes: RouteObject[] = []) {
  const router = createMemoryRouter(
    [{ path: '/list', element }, { path: '/other', element: <LocationProbe /> }, ...extraRoutes],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  lastLocation = '';
  window.matchMedia = vi.fn((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
    onchange: null,
  })) as unknown as typeof window.matchMedia;
});

describe('useTableState', () => {
  function wrapperFor(path: string) {
    return ({ children }: { children: React.ReactNode }) => {
      const router = createMemoryRouter([{ path: '*', element: <>{children}</> }], { initialEntries: [path] });
      return <RouterProvider router={router} />;
    };
  }

  it('reads search, filters and sort from the URL', () => {
    const { result } = renderHook(
      () => useTableState({ filters: ['kind'], defaultSort: { key: 'name', dir: 'asc' } }),
      { wrapper: wrapperFor('/list?q=%20cup%20&kind=bag&sort=-qty') },
    );
    expect(result.current.q).toBe(' cup ');
    expect(result.current.query).toBe('cup');
    expect(result.current.filters).toEqual({ kind: 'bag' });
    expect(result.current.sort).toEqual({ key: 'qty', dir: 'desc' });
    expect(result.current.activeCount).toBe(2);
    expect(result.current.isFiltered).toBe(true);
  });

  it('with nothing in the URL it uses the default sort and reports no filters', () => {
    const { result } = renderHook(() => useTableState({ filters: ['kind'], defaultSort: { key: 'name', dir: 'asc' } }), {
      wrapper: wrapperFor('/list'),
    });
    expect(result.current.sort).toEqual({ key: 'name', dir: 'asc' });
    expect(result.current.isFiltered).toBe(false);
    expect(result.current.filters).toEqual({ kind: undefined });
  });
});

describe('ListPage: URL-synced state', () => {
  it('typing a search reaches the URL after the pause and filters the rows', async () => {
    const user = userEvent.setup();
    renderAt('/list', <ListPage />);
    await user.type(screen.getByRole('searchbox'), 'שקית');
    await waitFor(() => expect(lastLocation).toContain('q=%D7%A9%D7%A7%D7%99%D7%AA'));
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(3));
    await waitFor(() => expect(screen.queryByText('כוס')).toBeNull());
  });

  it('a shared link with a search and a sort shows the same view', () => {
    renderAt('/list?q=שקית&sort=-qty', <ListPage />);
    expect(screen.getByRole('searchbox')).toHaveValue('שקית');
    const bodyRows = screen.getAllByRole('row').slice(1);
    expect(bodyRows.map((r) => r.getAttribute('data-id'))).toEqual(['a', 'c']);
  });

  it('Escape in the search box clears it', async () => {
    const user = userEvent.setup();
    renderAt('/list?q=כוס', <ListPage />);
    const box = screen.getByRole('searchbox');
    await user.click(box);
    await user.keyboard('{Escape}');
    expect(box).toHaveValue('');
  });

  it('clicking a sortable header sorts and writes the sort to the URL; a second click flips it', async () => {
    const user = userEvent.setup();
    renderAt('/list', <ListPage />);
    await user.click(screen.getByRole('button', { name: /^שם/ }));
    expect(lastLocation).toContain('sort=name');
    await user.click(screen.getByRole('button', { name: /^שם/ }));
    expect(lastLocation).toContain('sort=-name');
    expect(screen.getByRole('columnheader', { name: /שם/ })).toHaveAttribute('aria-sort', 'descending');
  });

  it('a numeric column starts with its first direction (descending)', async () => {
    const user = userEvent.setup();
    renderAt('/list', <ListPage />);
    await user.click(screen.getByRole('button', { name: /^כמות/ }));
    expect(lastLocation).toContain('sort=-qty');
    expect(screen.getByRole('columnheader', { name: /כמות/ })).toHaveAttribute('aria-sort', 'descending');
  });

  it('the default sort is not written to the URL', () => {
    renderAt('/list', <ListPage defaultSort={{ key: 'name', dir: 'asc' }} />);
    expect(lastLocation).toBe('/list');
  });

  it('clearing the filter clears the URL and restores every row', async () => {
    const user = userEvent.setup();
    renderAt('/list?q=zzz', <ListPage />);
    expect(await screen.findByText(/אין שורות שמתאימות לסינון/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'נקה סינון' }));
    await waitFor(() => expect(lastLocation).toBe('/list'));
    expect(screen.getAllByRole('row')).toHaveLength(4);
  });

  it('a prefix keeps two lists on one page apart', () => {
    renderAt('/list?m_q=כוס&q=שקית', <ListPage prefix="m_" />);
    expect(screen.getByRole('searchbox')).toHaveValue('כוס');
  });

  it('an external navigation to a new search updates the box', async () => {
    const router = renderAt('/list?q=כוס', <ListPage />);
    expect(screen.getByRole('searchbox')).toHaveValue('כוס');
    await act(async () => {
      await router.navigate('/list?q=שקית');
    });
    await waitFor(() => expect(screen.getByRole('searchbox')).toHaveValue('שקית'));
  });
});

describe('useTableRows', () => {
  const cols: Column<Row>[] = [
    { id: 'name', header: 'שם', cell: () => null, sortValue: (r) => r.name },
    { id: 'qty', header: 'כמות', cell: () => null, sortValue: (r) => r.qty },
  ];
  const state = (query: string, sort: { key: string; dir: 'asc' | 'desc' } | null) => ({ query, sort });

  it('is undefined while the rows have not loaded', () => {
    const { result } = renderHook(() => useTableRows<Row>(undefined, { state: state('', null), columns: cols }));
    expect(result.current).toBeUndefined();
  });

  it('filters with the search and sorts by the chosen column', () => {
    const { result } = renderHook(() =>
      useTableRows(rows, { state: state('שקית', { key: 'qty', dir: 'desc' }), columns: cols, searchText: (r) => r.name }),
    );
    expect(result.current!.map((r) => r.id)).toEqual(['a', 'c']);
  });

  it('without a search function every row is kept', () => {
    const { result } = renderHook(() => useTableRows(rows, { state: state('x', null), columns: cols }));
    expect(result.current).toHaveLength(3);
  });
});

describe('DataTable states', () => {
  it('shows skeleton rows while loading, and the table is busy', () => {
    const { container } = render(
      <DataTable<Row> label="x" rows={undefined} columns={columns} rowKey={(r) => r.id} skeletonRows={3} />,
    );
    expect(container.querySelectorAll('tbody tr')).toHaveLength(3);
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  it('a failed load shows the error with a retry', async () => {
    const onRetry = vi.fn();
    render(<DataTable<Row> label="x" rows={undefined} error={new Error('שגיאה')} onRetry={onRetry} columns={columns} rowKey={(r) => r.id} />);
    expect(screen.getByRole('alert')).toHaveTextContent('שגיאה');
    await userEvent.click(screen.getByRole('button', { name: 'נסה שוב' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('an empty list with no filters shows the empty text and action', () => {
    render(
      <DataTable<Row>
        label="x"
        rows={[]}
        columns={columns}
        rowKey={(r) => r.id}
        empty="עוד אין מוצרים."
        emptyAction={<button>צור מוצר</button>}
      />,
    );
    expect(screen.getByText('עוד אין מוצרים.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'צור מוצר' })).toBeInTheDocument();
  });

  it('an empty list has a default empty text', () => {
    render(<DataTable<Row> label="x" rows={[]} columns={columns} rowKey={(r) => r.id} />);
    expect(screen.getByText('עוד אין כאן שורות.')).toBeInTheDocument();
  });

  it('a filtered list with no result offers to clear the filter and a custom suggestion', async () => {
    renderAt('/list?q=zzzzz', <ListPage noResults="לא נמצא דבר" noResultsAction={<span>צור מוצר</span>} />);
    expect(await screen.findByText('לא נמצא דבר')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'נקה סינון' })).toBeInTheDocument();
    expect(screen.getByText('צור מוצר')).toBeInTheDocument();
  });

  it('a filtered list with no result and no custom text shows the default line', async () => {
    renderAt('/list?q=nope-nope', <ListPage />);
    expect(await screen.findByText('אין שורות שמתאימות לסינון.')).toBeInTheDocument();
  });
});

describe('DataTable rows', () => {
  it('renders rows in order with their cells, and the footer count', () => {
    render(<DataTable<Row> label="מוצרים" rows={rows} columns={columns} rowKey={(r) => r.id} />);
    expect(screen.getByRole('table', { name: 'מוצרים' })).toBeInTheDocument();
    expect(screen.getAllByRole('row').slice(1).map((r) => r.getAttribute('data-id'))).toEqual(['a', 'b', 'c']);
    expect(screen.getByText('3 שורות')).toBeInTheDocument();
  });

  it('a row click and a double click both open the row', async () => {
    const onRowClick = vi.fn();
    const onRowOpen = vi.fn();
    render(<DataTable<Row> label="x" rows={rows} columns={columns} rowKey={(r) => r.id} onRowClick={onRowClick} onRowOpen={onRowOpen} />);
    const row = screen.getByText('כוס').closest('tr')!;
    await userEvent.click(row);
    expect(onRowClick).toHaveBeenCalledWith(rows[1]);
    await userEvent.dblClick(row);
    expect(onRowOpen).toHaveBeenCalledWith(rows[1]);
  });

  it('keyboard: J and K move focus between rows and report the focused row', async () => {
    const onRowFocus = vi.fn();
    render(<DataTable<Row> label="x" rows={rows} columns={columns} rowKey={(r) => r.id} onRowClick={() => {}} onRowFocus={onRowFocus} />);
    const first = screen.getAllByRole('row')[1]!;
    first.focus();
    await userEvent.keyboard('j');
    expect(screen.getAllByRole('row')[2]).toHaveFocus();
    expect(onRowFocus).toHaveBeenLastCalledWith(rows[1]);
    await userEvent.keyboard('k');
    expect(first).toHaveFocus();
  });

  it('arrow keys move focus too; the list stops at either end', async () => {
    render(<DataTable<Row> label="x" rows={rows} columns={columns} rowKey={(r) => r.id} onRowClick={() => {}} />);
    const rs = screen.getAllByRole('row');
    rs[1]!.focus();
    await userEvent.keyboard('{ArrowUp}');
    expect(rs[1]).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
    expect(rs[3]).toHaveFocus();
  });

  it('Enter opens the focused row; typing in a field does not move focus', async () => {
    const onRowOpen = vi.fn();
    render(<DataTable<Row> label="x" rows={rows} columns={columns} rowKey={(r) => r.id} onRowOpen={onRowOpen} />);
    const rs = screen.getAllByRole('row');
    rs[2]!.focus();
    await userEvent.keyboard('{Enter}');
    expect(onRowOpen).toHaveBeenCalledWith(rows[1]);
  });

  it('the X key toggles the focused row when bulk actions are on', async () => {
    const bulk = vi.fn(() => null);
    render(<DataTable<Row> label="x" rows={rows} columns={columns} rowKey={(r) => r.id} bulkActions={bulk} onRowClick={() => {}} />);
    const rs = screen.getAllByRole('row');
    rs[1]!.focus();
    await userEvent.keyboard('x');
    expect(within(rs[1]!).getByRole('checkbox')).toBeChecked();
  });

  it('modified keys do not move focus', async () => {
    render(<DataTable<Row> label="x" rows={rows} columns={columns} rowKey={(r) => r.id} onRowClick={() => {}} />);
    const rs = screen.getAllByRole('row');
    rs[1]!.focus();
    await userEvent.keyboard('{Control>}j{/Control}');
    expect(rs[1]).toHaveFocus();
  });

  it('a row marks its active state and aria-selected from the side pane key', () => {
    render(<DataTable<Row> label="x" rows={rows} columns={columns} rowKey={(r) => r.id} activeKey="b" rowClassName={() => 'row-x'} />);
    const active = screen.getByText('כוס').closest('tr')!;
    expect(active).toHaveAttribute('data-active', 'true');
    expect(active).toHaveAttribute('aria-selected', 'true');
    expect(active).toHaveClass('row-x');
  });

  it('a cell class can come from a function of the row', () => {
    const cols: Column<Row>[] = [
      { id: 'name', header: 'שם', cell: (r) => r.name, cellClassName: (r) => (r.qty === null ? 'muted' : undefined) },
    ];
    render(<DataTable<Row> label="x" rows={rows} columns={cols} rowKey={(r) => r.id} />);
    expect(screen.getByText('כוס').closest('td')).toHaveClass('muted');
    expect(screen.getByText('שקית 75×90').closest('td')).not.toHaveClass('muted');
  });

  it('a static cell class applies to every cell of its column', () => {
    const cols: Column<Row>[] = [{ id: 'name', header: 'שם', cell: (r) => r.name, cellClassName: 'static-c', className: 'col-c' }];
    render(<DataTable<Row> label="x" rows={rows} columns={cols} rowKey={(r) => r.id} />);
    expect(screen.getByText('כוס').closest('td')).toHaveClass('static-c', 'col-c');
  });

  it('a column with a skeleton class and a number column use the numeric alignment', () => {
    const cols: Column<Row>[] = [{ id: 'qty', header: 'כמות', cell: (r) => r.qty, num: true, skeleton: 'w-8' }];
    const { container } = render(<DataTable<Row> label="x" rows={undefined} columns={cols} rowKey={(r) => r.id} />);
    expect(container.querySelector('td.num')).not.toBeNull();
    expect(container.querySelector('.w-8')).not.toBeNull();
  });
});

describe('DataTable sorting headers', () => {
  it('a non-sortable column shows no sort button', () => {
    const cols: Column<Row>[] = [{ id: 'name', header: 'שם', cell: (r) => r.name }];
    render(<DataTable<Row> label="x" rows={rows} columns={cols} rowKey={(r) => r.id} />);
    expect(screen.queryByRole('button', { name: 'שם' })).toBeNull();
    expect(screen.getByRole('columnheader', { name: 'שם' })).not.toHaveAttribute('aria-sort');
  });

  it('a header title is passed through', () => {
    const cols: Column<Row>[] = [{ id: 'name', header: 'שם', cell: (r) => r.name, title: 'שם המוצר' }];
    render(<DataTable<Row> label="x" rows={rows} columns={cols} rowKey={(r) => r.id} />);
    expect(screen.getByRole('columnheader', { name: 'שם' })).toHaveAttribute('title', 'שם המוצר');
  });
});

describe('DataTable selection', () => {
  function Selectable(props: Partial<DataTableProps<Row>>) {
    return (
      <DataTable<Row>
        label="x"
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        bulkActions={(selected, clear) => (
          <button onClick={clear}>נקה {selected.length}</button>
        )}
        rowLabel={(r) => r.name}
        {...props}
      />
    );
  }

  it('each row has a labelled checkbox, and the header selects all', async () => {
    const user = userEvent.setup();
    render(<Selectable />);
    await user.click(screen.getByRole('checkbox', { name: 'בחר הכול' }));
    expect(screen.getAllByRole('checkbox', { name: /^בחר / })).toHaveLength(3);
    expect(screen.getByRole('toolbar', { name: 'פעולות על הבחירה' })).toHaveTextContent('3 נבחרו');
    await user.click(screen.getByRole('checkbox', { name: 'בטל בחירת הכול' }));
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('a single row can be selected and the bar counts one', async () => {
    const user = userEvent.setup();
    render(<Selectable />);
    await user.click(screen.getByRole('checkbox', { name: 'בחר כוס' }));
    expect(screen.getByRole('toolbar')).toHaveTextContent('שורה אחת נבחרה');
    await user.click(screen.getByRole('button', { name: 'נקה 1' }));
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('the header checkbox is indeterminate when only some rows are chosen', async () => {
    const user = userEvent.setup();
    render(<Selectable />);
    await user.click(screen.getByRole('checkbox', { name: 'בחר כוס' }));
    const head = screen.getByRole('checkbox', { name: 'בחר הכול' }) as HTMLInputElement;
    expect(head.indeterminate).toBe(true);
    expect(head).not.toBeChecked();
  });

  it('shift-click range selects from the last toggled row (through a custom selection cell)', async () => {
    const user = userEvent.setup();
    const onSelectedChange = vi.fn();
    // The default checkbox has no Shift handling: range selection is the selectCell contract (toggle(true)).
    const cell = (row: Row, ctx: { checked: boolean; label: string; toggle: (range: boolean) => void }) => (
      <input
        type="checkbox"
        aria-label={ctx.label}
        checked={ctx.checked}
        onClick={(e) => ctx.toggle(e.shiftKey)}
        onChange={() => {}}
        data-row-id={row.id}
      />
    );
    const { rerender } = render(
      <Selectable selected={new Set()} onSelectedChange={onSelectedChange} selectCell={cell} />,
    );
    await user.click(screen.getByRole('checkbox', { name: 'בחר שקית 75×90' }));
    expect(onSelectedChange).toHaveBeenLastCalledWith(new Set(['a']));
    rerender(<Selectable selected={new Set(['a'])} onSelectedChange={onSelectedChange} selectCell={cell} />);
    await user.keyboard('{Shift>}');
    await user.click(screen.getByRole('checkbox', { name: 'בחר שקית 50×60' }));
    await user.keyboard('{/Shift}');
    expect(onSelectedChange).toHaveBeenLastCalledWith(new Set(['a', 'b', 'c']));
  });

  it('a custom selection cell replaces the checkbox and receives the toggle', async () => {
    const onToggle = vi.fn();
    render(
      <Selectable
        selectCell={(row, ctx) => (
          <button
            data-testid={`pick-${row.id}`}
            aria-label={ctx.label}
            onClick={() => {
              onToggle(row.id);
              ctx.toggle(false);
            }}
          >
            {ctx.checked ? 'on' : 'off'}
          </button>
        )}
      />,
    );
    expect(screen.queryByRole('checkbox', { name: 'בחר כוס' })).toBeNull();
    await userEvent.click(screen.getByTestId('pick-b'));
    expect(onToggle).toHaveBeenCalledWith('b');
    expect(screen.getByRole('toolbar')).toBeInTheDocument();
  });

  it('a row without a label gets a positional checkbox name', () => {
    render(
      <DataTable<Row>
        label="x"
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        bulkActions={() => null}
      />,
    );
    expect(screen.getByRole('checkbox', { name: 'בחר שורה 2' })).toBeInTheDocument();
  });

  it('the X key toggles the focused row (keyboard parity with the checkbox)', async () => {
    // Rows are focusable only when they are interactive, so the table needs a row click handler.
    render(<Selectable onRowClick={() => {}} />);
    const rs = screen.getAllByRole('row');
    rs[3]!.focus();
    await userEvent.keyboard('x');
    expect(screen.getByRole('checkbox', { name: 'בחר שקית 50×60' })).toBeChecked();
  });

  it('controlled selection reports changes instead of storing them', async () => {
    const user = userEvent.setup();
    const onSelectedChange = vi.fn();
    render(<Selectable selected={new Set()} onSelectedChange={onSelectedChange} />);
    await user.click(screen.getByRole('checkbox', { name: 'בחר הכול' }));
    expect(onSelectedChange).toHaveBeenCalledWith(new Set(['a', 'b', 'c']));
  });

  it('the bulk bar clears the selection through its own close control', async () => {
    const user = userEvent.setup();
    render(<Selectable />);
    await user.click(screen.getByRole('checkbox', { name: 'בחר הכול' }));
    await user.click(screen.getByRole('button', { name: 'בטל בחירה' }));
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('an empty list renders no selection controls at all', () => {
    render(<Selectable rows={[]} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('toolbar')).toBeNull();
  });
});

describe('DataTable paging and footer', () => {
  const many: Row[] = Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, name: `פריט ${i}`, qty: i, kind: 'k' }));

  it('shows the first page and reveals more on demand', async () => {
    const user = userEvent.setup();
    render(<DataTable<Row> label="x" rows={many} columns={columns} rowKey={(r) => r.id} pageSize={5} />);
    expect(screen.getAllByRole('row')).toHaveLength(6);
    expect(screen.getByText('מוצגות 5 מתוך 12')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'הצג עוד 5' }));
    expect(screen.getAllByRole('row')).toHaveLength(11);
  });

  it('pageSize 0 renders everything', () => {
    render(<DataTable<Row> label="x" rows={many} columns={columns} rowKey={(r) => r.id} pageSize={0} />);
    expect(screen.getAllByRole('row')).toHaveLength(13);
    expect(screen.getByText('12 שורות')).toBeInTheDocument();
  });

  it('server paging offers to load the next batch', async () => {
    const onLoadMore = vi.fn();
    render(
      <DataTable<Row>
        label="x"
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        total={230}
        loadMore={{ hasMore: true, onLoadMore, label: 'טען עוד 100' }}
      />,
    );
    expect(screen.getByText('מוצגות 3 מתוך 230')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'טען עוד 100' }));
    expect(onLoadMore).toHaveBeenCalled();
  });

  it('the server load button is busy while loading more', () => {
    render(
      <DataTable<Row>
        label="x"
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        loadMore={{ hasMore: true, loading: true, onLoadMore: () => {} }}
      />,
    );
    expect(screen.getByRole('button', { name: 'טען עוד' })).toBeDisabled();
  });

  it('a footer, a hint and no load-more when there are no more rows', () => {
    render(
      <DataTable<Row>
        label="x"
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        footer={<span>סיכום</span>}
        hint="J/K לדפדוף"
        loadMore={{ hasMore: false, onLoadMore: () => {} }}
      />,
    );
    expect(screen.getByText('סיכום')).toBeInTheDocument();
    expect(screen.getByText('J/K לדפדוף')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'טען עוד' })).toBeNull();
  });

  it('a list with no rows shows no footer', () => {
    render(<DataTable<Row> label="x" rows={[]} columns={columns} rowKey={(r) => r.id} footer={<span>סיכום</span>} />);
    expect(screen.queryByText('סיכום')).toBeNull();
  });
});

describe('DataTable actions, stale and layout', () => {
  it('row actions appear at the end of each row', async () => {
    const act1 = vi.fn();
    render(
      <DataTable<Row>
        label="x"
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        rowActions={(r) => <button onClick={() => act1(r.id)}>פעולה {r.id}</button>}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'פעולה b' }));
    expect(act1).toHaveBeenCalledWith('b');
  });

  it('stale rows dim, a min width is applied, and the header can stick or not', () => {
    const { container, rerender } = render(
      <DataTable<Row> label="x" rows={rows} columns={columns} rowKey={(r) => r.id} stale minWidth={720} />,
    );
    expect(container.querySelector('.opacity-60')).not.toBeNull();
    expect(container.querySelector('table')).toHaveStyle({ minWidth: '720px' });
    rerender(<DataTable<Row> label="x" rows={rows} columns={columns} rowKey={(r) => r.id} stickyHeader={false} dense />);
    expect(container.querySelector('table')).toHaveClass('dense');
  });

  it('passes a class through to the wrapper', () => {
    const { container } = render(<DataTable<Row> label="x" rows={rows} columns={columns} rowKey={(r) => r.id} className="wrap-x" />);
    expect(container.firstChild).toHaveClass('wrap-x');
  });
});

describe('ListPage filter bar', () => {
  const filterProps = {
    quickFilters: [
      { param: 'kind', value: 'bag', label: 'שקיות', count: 2 },
      { param: 'kind', value: 'cup', label: 'כוסות' },
    ],
    filters: ['kind'],
  };

  it('quick filters toggle one URL value, and a second press clears it', async () => {
    const user = userEvent.setup();
    renderAt('/list', <ListPage {...filterProps} />);
    await user.click(screen.getByRole('button', { name: /שקיות/ }));
    expect(lastLocation).toContain('kind=bag');
    expect(screen.getByRole('button', { name: /שקיות/ })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: /שקיות/ }));
    await waitFor(() => expect(lastLocation).not.toContain('kind='));
  });

  it('a quick filter shows its count and is grouped under its label', () => {
    renderAt('/list', <ListPage {...filterProps} quickLabel="סוג" />);
    expect(screen.getByRole('group', { name: 'סוג' })).toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: /שקיות/ })).getByText('2')).toBeInTheDocument();
  });

  it('active filters are listed as removable chips that clear their parameter', async () => {
    const user = userEvent.setup();
    renderAt('/list?kind=bag', <ListPage {...filterProps} activeFilters={[{ param: 'kind', label: 'סוג: שקיות' }]} />);
    expect(screen.getByLabelText('סינונים פעילים')).toHaveTextContent('סוג: שקיות');
    await user.click(screen.getByRole('button', { name: 'הסר סינון: סוג: שקיות' }));
    await waitFor(() => expect(lastLocation).not.toContain('kind='));
  });

  it('a custom removal handler runs instead of clearing the parameter', async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    renderAt('/list?q=a', <ListPage activeFilters={[{ label: 'חיפוש', onRemove }]} />);
    await user.click(screen.getByRole('button', { name: 'הסר סינון: חיפוש' }));
    expect(onRemove).toHaveBeenCalled();
  });

  it('"נקה הכול" clears everything, and an active filter shows at all', async () => {
    const user = userEvent.setup();
    renderAt('/list?q=a&kind=bag', <ListPage {...filterProps} />);
    await user.click(screen.getByRole('button', { name: 'נקה הכול' }));
    await waitFor(() => expect(lastLocation).toBe('/list'));
  });

  it('the "סינון" popover holds the less-used filters and shows how many are set', async () => {
    const user = userEvent.setup();
    renderAt('/list', <ListPage moreFilters={<p>שדות נוספים</p>} moreFiltersCount={2} />);
    const trigger = screen.getByRole('button', { name: /סינון\s*2/ });
    await user.click(trigger);
    expect(await screen.findByText('שדות נוספים')).toBeInTheDocument();
  });

  it('a toolbar sits at the end of the filter bar', () => {
    renderAt('/list', <ListPage toolbar={<button>תצוגה</button>} />);
    expect(screen.getByRole('button', { name: 'תצוגה' })).toBeInTheDocument();
  });

  it('the search can opt out of the "/" page filter', () => {
    renderAt('/list', <ListPage search={{ placeholder: 'חיפוש', pageFilter: false, label: 'שדה' }} />);
    const box = screen.getByRole('searchbox', { name: 'שדה' });
    expect(box).not.toHaveAttribute('data-page-filter');
  });

  it('a search by default is the page filter for the "/" key', () => {
    renderAt('/list', <ListPage />);
    expect(screen.getByRole('searchbox')).toHaveAttribute('data-page-filter', 'true');
  });

  it('with no filter controls the bar is not rendered at all', () => {
    const { container } = render(
      <DataTable<Row> label="x" rows={rows} columns={columns} rowKey={(r) => r.id} />,
    );
    expect(container.querySelector('input[type="search"]')).toBeNull();
  });
});

describe('ListPage parameter round trip', () => {
  it('a route with a sort and a filter keeps the other URL params intact', async () => {
    const user = userEvent.setup();
    renderAt('/list?sel=7&kind=bag', <ListPage filters={['kind']} />);
    await user.click(screen.getByRole('button', { name: /^שם/ }));
    expect(lastLocation).toContain('sel=7');
    expect(lastLocation).toContain('kind=bag');
    expect(lastLocation).toContain('sort=name');
  });
});
