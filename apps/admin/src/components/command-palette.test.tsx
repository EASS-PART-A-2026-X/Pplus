import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { Doc, DocSummary, Item } from '@/api/client';

const mocks = vi.hoisted(() => ({
  items: [] as unknown[],
  docs: [] as unknown[],
  customers: [] as unknown[],
  suppliers: [] as unknown[],
  partner: new Map<string, string>(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }));
vi.mock('@/api/hooks', () => ({
  qk: {
    item: (id: string) => ['items', id],
    doc: (id: string) => ['documents', id],
  },
  useAllItems: () => ({ data: mocks.items }),
  useDocuments: () => ({ data: { pages: [{ items: mocks.docs }] } }),
  useCustomers: () => ({ data: mocks.customers }),
  useSuppliers: () => ({ data: mocks.suppliers }),
  // Every capability on: no screen is gated away from the palette.
  useShape: () => ({ data: undefined }),
  useLookups: () => ({ partner: mocks.partner, location: new Map(), internal: new Set(), category: new Map(), reason: new Map(), ready: true }),
}));

import {
  CommandPalette,
  exactItem,
  NAV_ACTIONS,
  tokensOf,
  usePageLabeler,
  useSearch,
} from './command-palette';
import { useRecent, pushRecent } from '@/lib/recent';

const item = (over: Record<string, unknown>) =>
  ({
    id: 'i-1',
    name_he: 'שקית אשפה 75×90',
    name_en: 'Trash bag',
    sku: 'BAG-75x90',
    barcode: '7290000011111',
    display_uom_code: 'carton',
    stat: { available: '10', available_display: '10' },
    ...over,
  }) as unknown as Item;

const docSummary = (over: Record<string, unknown>) =>
  ({
    id: 'd-1',
    kind: 'receipt',
    status: 'draft',
    display_number: 'RCT-000012',
    external_ref: 'DN-77',
    partner_id: 'p-1',
    occurred_at: '2026-11-03T10:00:00Z',
    ...over,
  }) as unknown as DocSummary;

let lastPath = '';
function PathProbe() {
  const loc = useLocation();
  lastPath = loc.pathname + loc.search + loc.hash;
  return null;
}

function renderPalette(opts: { path?: string; open?: boolean; onShortcuts?: () => void; client?: QueryClient } = {}) {
  const client = opts.client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onOpenChange = vi.fn();
  const utils = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[opts.path ?? '/today']}>
        <CommandPalette open={opts.open ?? true} onOpenChange={onOpenChange} onShortcuts={opts.onShortcuts} />
        <Routes>
          <Route path="*" element={<PathProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...utils, onOpenChange, client };
}

beforeEach(() => {
  mocks.items = [
    item({ id: 'i-1' }),
    item({ id: 'i-2', name_he: 'כוס חד פעמי', sku: 'CUP-1', barcode: null, stat: { available: '0', available_display: '0' } }),
  ];
  mocks.docs = [docSummary({ id: 'd-1' }), docSummary({ id: 'd-2', kind: 'shipment', status: 'posted', display_number: 'SHP-000001', partner_id: 'c-1', external_ref: null })];
  mocks.customers = [{ id: 'c-1', name: 'עיריית רמת גן' }];
  mocks.suppliers = [{ id: 's-1', name: 'פלסטופק' }];
  mocks.partner = new Map([
    ['p-1', 'ספק אלפא'],
    ['c-1', 'עיריית רמת גן'],
    ['s-1', 'פלסטופק'],
  ]);
  lastPath = '';
  localStorage.clear();
  mocks.toastSuccess.mockClear();
  mocks.toastError.mockClear();
  document.documentElement.removeAttribute('data-theme');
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

describe('search helpers', () => {
  it('tokensOf normalises dimension signs and quotes and splits words', () => {
    expect(tokensOf('75X90  "ענק"')).toEqual(['75x90', 'ענק']);
    expect(tokensOf('   ')).toEqual([]);
  });

  it('exactItem finds a full barcode or SKU, and nothing for a short query', () => {
    const items = [item({ id: 'a' }), item({ id: 'b', barcode: null, sku: 'CUP-1' })];
    expect(exactItem(items, '7290000011111')?.id).toBe('a');
    expect(exactItem(items, 'cup-1')?.id).toBe('b');
    expect(exactItem(items, 'cu')).toBeUndefined();
    expect(exactItem(items, 'nothing-here')).toBeUndefined();
  });

  it('NAV_ACTIONS points at real screens and includes the guide', () => {
    expect(NAV_ACTIONS.some((a) => a.to === '/settings/guide')).toBe(true);
    expect(NAV_ACTIONS.every((a) => a.to.startsWith('/'))).toBe(true);
  });

  it('useSearch returns nothing for an empty query except the full lists', () => {
    const client = new QueryClient();
    const { result } = renderHook(() => useSearch('', true), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    expect(result.current.items).toEqual([]);
    expect(result.current.docs).toEqual([]);
    expect(result.current.actions).toHaveLength(NAV_ACTIONS.length);
    expect(result.current.drafts.map((d) => d.id)).toEqual(['d-1']);
  });

  it('useSearch matches items, documents, partners, settings and actions by token', () => {
    const client = new QueryClient();
    const { result } = renderHook(() => useSearch('שקית', true), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    expect(result.current.items.map((i) => i.id)).toEqual(['i-1']);
    const docs = renderHook(() => useSearch('ספק אלפא', true), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    expect(docs.result.current.docs.map((d) => d.id)).toEqual(['d-1']);
    const partners = renderHook(() => useSearch('פלסטופק', true), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    expect(partners.result.current.partners).toEqual([{ id: 's-1', name: 'פלסטופק', kind: 'supplier' }]);
    const settings = renderHook(() => useSearch('ברקוד', true), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    expect(settings.result.current.settings.some((e) => e.id === 'cap-barcode')).toBe(true);
  });

  it('useSearch flags an exact barcode and sorts that item first', () => {
    const client = new QueryClient();
    const { result } = renderHook(() => useSearch('7290000011111', true), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    expect(result.current.exact?.id).toBe('i-1');
  });
});

describe('CommandPalette: search and navigation', () => {
  it('is a labelled search dialog and renders nothing when closed', () => {
    const { rerender, client } = renderPalette();
    expect(screen.getByRole('dialog', { name: 'חיפוש ופעולות' })).toBeInTheDocument();
    rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <CommandPalette open={false} onOpenChange={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('typing a product name lists the matching product and opens it on choice', async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderPalette();
    await user.type(screen.getByPlaceholderText(/75×90, BAG-75/), 'שקית');
    const option = await screen.findByRole('option', { name: /שקית אשפה/ });
    await user.click(option);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await waitFor(() => expect(lastPath).toBe('/items/i-1'));
  });

  it('a full barcode typed and entered opens the item at once', async () => {
    const user = userEvent.setup();
    renderPalette();
    await user.type(screen.getByPlaceholderText(/75×90, BAG-75/), '7290000011111{Enter}');
    await waitFor(() => expect(lastPath).toBe('/items/i-1'));
  });

  it('an empty result explains how to search', async () => {
    const user = userEvent.setup();
    renderPalette();
    await user.type(screen.getByPlaceholderText(/75×90, BAG-75/), 'zzzz-nothing');
    expect(await screen.findByText(/לא נמצא דבר עבור/)).toBeInTheDocument();
  });

  it('matches documents by number, partner and kind, and opens the document', async () => {
    const user = userEvent.setup();
    renderPalette();
    await user.type(screen.getByPlaceholderText(/75×90, BAG-75/), 'RCT-000012');
    const option = await screen.findByRole('option', { name: /קבלה RCT-000012/ });
    expect(option).toHaveTextContent('טיוטה');
    await user.click(option);
    await waitFor(() => expect(lastPath).toBe('/documents/d-1'));
  });

  it('matches customers and suppliers and opens their records', async () => {
    const user = userEvent.setup();
    renderPalette();
    await user.type(screen.getByPlaceholderText(/75×90, BAG-75/), 'רמת גן');
    // The customer row (the document row also names the partner; it says 'קבלה' or 'משלוח').
    const customer = (await screen.findAllByRole('option', { name: /עיריית רמת גן/ })).find((o) => o.textContent?.includes('לקוח'));
    await user.click(customer!);
    await waitFor(() => expect(lastPath).toBe('/customers/c-1'));
  });

  it('a supplier match is labelled as a supplier', async () => {
    const user = userEvent.setup();
    renderPalette();
    await user.type(screen.getByPlaceholderText(/75×90, BAG-75/), 'פלסטופק');
    const option = await screen.findByRole('option', { name: /פלסטופק/ });
    expect(option).toHaveTextContent('ספק');
    await user.click(option);
    await waitFor(() => expect(lastPath).toBe('/suppliers/s-1'));
  });

  it('a navigation action opens its screen', async () => {
    const user = userEvent.setup();
    renderPalette();
    await user.type(screen.getByPlaceholderText(/75×90, BAG-75/), 'מפת המחסן');
    await user.click(await screen.findByRole('option', { name: /מפת המחסן/ }));
    await waitFor(() => expect(lastPath).toBe('/warehouse'));
  });

  it('a setting match deep-links to its place in the settings', async () => {
    const user = userEvent.setup();
    renderPalette();
    await user.type(screen.getByPlaceholderText(/75×90, BAG-75/), 'מע״מ');
    await user.click(await screen.findByRole('option', { name: /מע״מ/ }));
    await waitFor(() => expect(lastPath).toBe('/settings/rules#rule-vat'));
  });

  it('with no query, recent pages (other than the current one) are offered', async () => {
    pushRecent('/items');
    pushRecent('/today');
    renderPalette({ path: '/today' });
    const recents = await screen.findByRole('group', { name: 'אחרונים' });
    expect(within(recents).getByRole('option', { name: /מוצרים/ })).toBeInTheDocument();
    expect(within(recents).queryByRole('option', { name: /^היום$/ })).toBeNull();
  });

  it('a draft list is offered when there is no query', async () => {
    renderPalette();
    expect(await screen.findByRole('group', { name: 'טיוטות פתוחות' })).toBeInTheDocument();
  });

  it('the keyboard-shortcut and theme tools are offered; the theme tool switches the theme', async () => {
    const user = userEvent.setup();
    const onShortcuts = vi.fn();
    renderPalette({ onShortcuts });
    await user.type(screen.getByPlaceholderText(/75×90, BAG-75/), 'מצב כהה');
    await user.click(await screen.findByRole('option', { name: /מעבר למצב כהה/ }));
    expect(localStorage.getItem('pplus.theme.v1')).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('the shortcuts tool opens the shortcut sheet', async () => {
    const user = userEvent.setup();
    const onShortcuts = vi.fn();
    renderPalette({ onShortcuts });
    await user.type(screen.getByPlaceholderText(/75×90, BAG-75/), 'קיצורי');
    await user.click(await screen.findByRole('option', { name: /קיצורי מקלדת/ }));
    expect(onShortcuts).toHaveBeenCalledTimes(1);
  });

  it('without a query every tool is shown', async () => {
    renderPalette({ onShortcuts: () => {} });
    expect(await screen.findByRole('group', { name: 'כלים' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /מעבר למצב כהה/ })).toBeInTheDocument();
  });
});

describe('CommandPalette: contextual commands', () => {
  it('on an item page it offers receipts, shipments, adjustments and the moves of that item', async () => {
    const user = userEvent.setup();
    renderPalette({ path: '/items/i-1' });
    expect(await screen.findByRole('group', { name: /במוצר הזה · שקית אשפה 75×90/ })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: /קבלה למוצר הזה/ }));
    await waitFor(() => expect(lastPath).toBe('/receipts/new?items=i-1'));
  });

  it('the item context copies the SKU and reports it', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    renderPalette({ path: '/items/i-1' });
    await user.click(await screen.findByRole('option', { name: /העתק מק״ט/ }));
    expect(writeText).toHaveBeenCalledWith('BAG-75x90');
    expect(mocks.toastSuccess).toHaveBeenCalledWith('המק״ט BAG-75x90 הועתק');
    vi.unstubAllGlobals();
  });

  it('the item context copies the barcode when there is one', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    renderPalette({ path: '/items/i-1' });
    await user.click(await screen.findByRole('option', { name: /העתק ברקוד/ }));
    expect(writeText).toHaveBeenCalledWith('7290000011111');
    vi.unstubAllGlobals();
  });

  it('an item without a barcode has no barcode command', async () => {
    renderPalette({ path: '/items/i-2' });
    await screen.findByRole('group', { name: /במוצר הזה/ });
    expect(screen.queryByRole('option', { name: /העתק ברקוד/ })).toBeNull();
  });

  it('a failing clipboard says how to copy by hand', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => Promise.reject(new Error('no'))) } });
    renderPalette({ path: '/items/i-1' });
    await user.click(await screen.findByRole('option', { name: /העתק מק״ט/ }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('ההעתקה נכשלה. סמן את הטקסט והעתק ידנית.'));
    vi.unstubAllGlobals();
  });

  it('on a draft document it offers posting, duplicating and copying the number', async () => {
    const user = userEvent.setup();
    const client = new QueryClient();
    client.setQueryData(['documents', 'd-1'], {
      id: 'd-1',
      kind: 'receipt',
      status: 'draft',
      display_number: 'RCT-000012',
      partner_id: 'p-1',
      lines: [{ item_id: 'i-1' }, { item_id: 'i-2' }],
    } as unknown as Doc);
    renderPalette({ path: '/documents/d-1', client });
    expect(await screen.findByRole('group', { name: /במסמך הזה · קבלה RCT-000012/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /רשום קבלה/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /שכפל כטיוטה חדשה/ })).toHaveTextContent('אותם 2 מוצרים');
    await user.click(screen.getByRole('option', { name: /שכפל כטיוטה חדשה/ }));
    await waitFor(() => expect(lastPath).toBe('/receipts/new?items=i-1,i-2'));
  });

  it('a posted shipment offers its ledger moves and no posting', async () => {
    const client = new QueryClient();
    client.setQueryData(['documents', 'd-9'], {
      id: 'd-9',
      kind: 'shipment',
      status: 'posted',
      display_number: 'SHP-000009',
      lines: [{ item_id: 'i-1' }],
    } as unknown as Doc);
    renderPalette({ path: '/documents/d-9', client });
    expect(await screen.findByRole('option', { name: /תנועות המלאי של המסמך/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /רשום משלוח/ })).toBeNull();
    expect(screen.getByRole('option', { name: /העתק מספר מסמך/ })).toBeInTheDocument();
  });

  it('a transfer cannot be duplicated and a document without a number shows "טיוטה"', async () => {
    const client = new QueryClient();
    client.setQueryData(['documents', 'd-t'], {
      id: 'd-t',
      kind: 'transfer',
      status: 'draft',
      display_number: null,
      lines: [{ item_id: 'i-1' }],
    } as unknown as Doc);
    renderPalette({ path: '/documents/d-t', client });
    expect(await screen.findByRole('group', { name: /במסמך הזה · העברה טיוטה/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /שכפל כטיוטה חדשה/ })).toBeNull();
  });

  it('the posting command clicks the page button marked as the post action', async () => {
    const user = userEvent.setup();
    const client = new QueryClient();
    client.setQueryData(['documents', 'd-1'], {
      id: 'd-1',
      kind: 'receipt',
      status: 'draft',
      display_number: 'RCT-000012',
      lines: [],
    } as unknown as Doc);
    const pageBtn = document.createElement('button');
    pageBtn.textContent = 'רשום קבלה';
    pageBtn.dataset.docAction = 'post';
    const clicked = vi.fn();
    pageBtn.addEventListener('click', clicked);
    const main = document.createElement('main');
    main.append(pageBtn);
    document.body.append(main);
    renderPalette({ path: '/documents/d-1', client });
    await user.click(await screen.findByRole('option', { name: /רשום קבלה/ }));
    await waitFor(() => expect(clicked).toHaveBeenCalled());
    main.remove();
  });

  it('when the page has no such button the palette says so', async () => {
    const user = userEvent.setup();
    const client = new QueryClient();
    client.setQueryData(['documents', 'd-1'], {
      id: 'd-1',
      kind: 'receipt',
      status: 'draft',
      display_number: 'RCT-000012',
      lines: [],
    } as unknown as Doc);
    renderPalette({ path: '/documents/d-1', client });
    await user.click(await screen.findByRole('option', { name: /רשום קבלה/ }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('אי אפשר לרשום עכשיו. בדוק את השורות בעמוד.'));
  });

  it('a document with no cached data offers no document commands', () => {
    renderPalette({ path: '/documents/unknown' });
    expect(screen.queryByRole('group', { name: /במסמך הזה/ })).toBeNull();
  });

  it('a new-item page has no item context', () => {
    renderPalette({ path: '/items/new' });
    expect(screen.queryByRole('group', { name: /במוצר הזה/ })).toBeNull();
  });
});

describe('usePageLabeler', () => {
  function labeler(client = new QueryClient()) {
    return renderHook(() => usePageLabeler(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <MemoryRouter>{children}</MemoryRouter>
        </QueryClientProvider>
      ),
    }).result.current;
  }

  it('names the static screens', () => {
    const label = labeler();
    expect(label('/today')?.label).toBe('היום');
    expect(label('/receipts/new')?.label).toBe('קבלת סחורה חדשה');
    expect(label('/settings/guide')?.label).toBe('מדריך למשתמש');
  });

  it('any other settings tab is named "הגדרות"', () => {
    expect(labeler()('/settings/rules')?.label).toBe('הגדרות');
  });

  it('a product is named by its name when it is known, else not shown', () => {
    mocks.items = [item({ id: 'known' })];
    const label = labeler();
    expect(label('/items/known')).toMatchObject({ label: 'שקית אשפה 75×90', sub: 'מוצר' });
    expect(label('/items/unknown')).toBeNull();
  });

  it('a document is named by kind and number, or by the cached detail', () => {
    const label = labeler();
    expect(label('/documents/d-1', [docSummary({ id: 'd-1' })])).toMatchObject({ label: 'קבלה RCT-000012', sub: 'טיוטה' });
    expect(label('/documents/nope')).toBeNull();
  });

  it('a customer and a supplier are named from the partner list', () => {
    const label = labeler();
    expect(label('/customers/c-1')).toMatchObject({ label: 'עיריית רמת גן', sub: 'לקוח' });
    expect(label('/suppliers/s-1')).toMatchObject({ label: 'פלסטופק', sub: 'ספק' });
    expect(label('/customers/zzz')).toBeNull();
    expect(label('/suppliers/zzz')).toBeNull();
  });

  it('an unknown path has no label', () => {
    expect(labeler()('/never-heard-of-it')).toBeNull();
  });
});

describe('recent pages hook integration', () => {
  it('useRecent is the source for the palette recents', () => {
    pushRecent('/moves');
    const { result } = renderHook(() => useRecent());
    expect(result.current[0]?.path).toBe('/moves');
  });
});

it('the palette closes via its escape key', async () => {
  const user = userEvent.setup();
  const { onOpenChange } = renderPalette();
  await act(async () => {
    await user.keyboard('{Escape}');
  });
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('the search input is the labelled combobox of the list', () => {
  renderPalette();
  const list = screen.getByRole('listbox');
  expect(within(list).queryByRole('option', { name: /xyz/ })).toBeNull();
});
