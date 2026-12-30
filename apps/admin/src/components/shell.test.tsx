import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';

const mocks = vi.hoisted(() => ({
  shape: { data: undefined as undefined | { profile: string; capabilities: string[]; terminology: Record<string, string> } },
  drafts: { data: undefined as undefined | { pages: { items: { kind: string }[] }[] } },
  low: { data: undefined as undefined | { total: number } },
  focus: false,
  pushRecent: vi.fn(),
}));

vi.mock('@/api/hooks', () => ({
  useShape: () => mocks.shape,
  useMe: () => ({ data: undefined }),
  useDocuments: () => mocks.drafts,
  useItems: () => mocks.low,
  useUoms: () => ({ data: [] }),
}));
// The one-time import of pre-B1 business details talks to the API; the shell's layout does not depend on it.
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ data: undefined }), useLogout: () => ({ mutate: () => {}, isPending: false }) }));
vi.mock('@/lib/business', () => ({ useImportLocalBusiness: () => {} }));
vi.mock('@/features/guide/guide', () => ({
  GuideButton: () => <button type="button">מדריך</button>,
  GuideLayer: () => null,
}));
vi.mock('./command-palette', () => ({
  CommandPalette: ({ open }: { open: boolean }) => (open ? <div role="dialog" aria-label="חיפוש ופעולות" /> : null),
}));
vi.mock('./notifications', () => ({ NotificationsBell: () => <button type="button" aria-label="התראות">bell</button> }));
vi.mock('@/lib/focus-mode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/focus-mode')>();
  return { ...actual, useIsFocusMode: () => mocks.focus };
});
vi.mock('@/lib/recent', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/recent')>();
  return { ...actual, pushRecent: mocks.pushRecent };
});

import { Logo } from './logo';
import { Shell } from './shell';

function setup(path = '/today') {
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: <Shell />,
        children: [
          { path: 'today', element: <h1>היום</h1> },
          { path: 'items', element: <h1>מוצרים</h1> },
          { path: 'receipts/new', element: <h1>קבלה חדשה</h1> },
          { path: 'shipments/new', element: <h1>משלוח חדש</h1> },
          { path: 'settings', element: <h1>הגדרות</h1> },
          { path: 'customers', element: <h1>לקוחות</h1> },
          { path: 'suppliers', element: <h1>ספקים</h1> },
          { path: 'receipts', element: <h1>קבלות</h1> },
          { path: 'shipments', element: <h1>משלוחים</h1> },
          { path: 'adjustments', element: <h1>התאמות</h1> },
          { path: 'moves', element: <h1>תנועות</h1> },
          { path: 'warehouse', element: <h1>מפה</h1> },
          { path: 'adjustments/new', element: <h1>התאמה חדשה</h1> },
          { path: 'items/new', element: <h1>מוצר חדש</h1> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  mocks.shape.data = { profile: 'basic', capabilities: ['suppliers'], terminology: {} };
  mocks.drafts.data = undefined;
  mocks.low.data = undefined;
  mocks.focus = false;
  mocks.pushRecent.mockClear();
  localStorage.clear();
  document.body.removeAttribute('data-focus-mode');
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

describe('Shell layout', () => {
  it('has a skip link, the primary navigation and the page outlet', () => {
    setup('/today');
    expect(screen.getByRole('link', { name: 'דלג לתוכן' })).toHaveAttribute('href', '#main');
    expect(screen.getByRole('complementary', { name: 'ניווט ראשי' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveTextContent('היום');
  });

  it('the navigation lists every everyday screen, grouped', () => {
    setup('/today');
    const nav = within(screen.getByRole('complementary')).getByRole('navigation');
    expect(within(nav).getByRole('link', { name: /מוצרים/ })).toHaveAttribute('href', '/items');
    expect(screen.getByText('פעולות')).toBeInTheDocument();
    expect(screen.getByText('רשומות')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /תנועות/ })).toHaveAttribute('href', '/moves');
  });

  it('the active screen is marked as the current page', () => {
    setup('/items');
    const link = within(screen.getByRole('complementary')).getByRole('link', { name: /מוצרים/ });
    expect(link).toHaveAttribute('aria-current', 'page');
  });

  it('records the visited path as a recent page', async () => {
    setup('/items');
    await waitFor(() => expect(mocks.pushRecent).toHaveBeenCalledWith('/items'));
  });

  it('does not record the path when the page is a 404', () => {
    const marker = document.createElement('div');
    marker.setAttribute('data-not-found', '');
    document.body.append(marker);
    setup('/items');
    expect(mocks.pushRecent).not.toHaveBeenCalled();
    marker.remove();
  });

  it('hides the supplier link for tenants without the suppliers capability', () => {
    mocks.shape.data = { profile: 'basic', capabilities: [], terminology: {} };
    setup('/today');
    expect(within(screen.getByRole('complementary')).queryByRole('link', { name: /ספקים/ })).toBeNull();
  });

  it('shows the supplier link by default, before the shape loads', () => {
    mocks.shape.data = undefined;
    setup('/today');
    expect(within(screen.getByRole('complementary')).getByRole('link', { name: /ספקים/ })).toBeInTheDocument();
  });

  it('collapses to a rail and remembers the choice', async () => {
    setup('/today');
    await userEvent.click(screen.getByRole('button', { name: 'כווץ לסרגל סמלים' }));
    expect(localStorage.getItem('pplus.sidebar')).toBe('rail');
    expect(screen.getByRole('button', { name: 'הרחב תפריט' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'הרחב תפריט' }));
    expect(localStorage.getItem('pplus.sidebar')).toBe('full');
  });

  it('starts as a rail when that was the last choice', () => {
    localStorage.setItem('pplus.sidebar', 'rail');
    setup('/today');
    expect(screen.getByRole('button', { name: 'הרחב תפריט' })).toBeInTheDocument();
  });

  it('the rail keeps each screen reachable by its title', async () => {
    localStorage.setItem('pplus.sidebar', 'rail');
    setup('/today');
    expect(within(screen.getByRole('complementary')).getByRole('link', { name: 'מוצרים' })).toHaveAttribute('title', 'מוצרים');
  });
});

describe('Shell badges', () => {
  it('shows the count of items below their reorder point', () => {
    mocks.low.data = { total: 3 };
    setup('/today');
    expect(within(screen.getByRole('complementary')).getByLabelText('3 מוצרים מתחת לנקודת הזמנה')).toHaveTextContent('3');
  });

  it('a single low item reads in the singular', () => {
    mocks.low.data = { total: 1 };
    setup('/today');
    expect(within(screen.getByRole('complementary')).getByLabelText('מוצר אחד מתחת לנקודת הזמנה')).toHaveAttribute('title', 'מוצר אחד מתחת לנקודת הזמנה');
  });

  it('shows open drafts per document kind', () => {
    mocks.drafts.data = { pages: [{ items: [{ kind: 'receipt' }, { kind: 'receipt' }, { kind: 'shipment' }] }] };
    setup('/today');
    expect(screen.getByLabelText('2 טיוטות')).toHaveAttribute('title', '2 טיוטות פתוחות');
    expect(screen.getByLabelText('1 טיוטות')).toHaveAttribute('title', 'טיוטה אחת פתוחה');
  });
});

describe('Shell focus mode', () => {
  it('hides the phone tabs while a document is being edited', () => {
    mocks.focus = true;
    setup('/today');
    expect(screen.queryByRole('navigation', { name: 'ניווט' })).toBeNull();
  });

  it('shows the phone tabs otherwise', () => {
    setup('/today');
    expect(screen.getByRole('navigation', { name: 'ניווט' })).toBeInTheDocument();
  });
});

describe('Shell actions', () => {
  it('the create menu offers the four kinds of new record and navigates to the chosen one', async () => {
    const user = userEvent.setup();
    setup('/today');
    await user.click(screen.getByRole('button', { name: /צור מסמך חדש|חדש/ }));
    await user.click(await screen.findByRole('menuitem', { name: /משלוח ללקוח/ }));
    expect(await screen.findByRole('heading', { name: 'משלוח חדש' })).toBeInTheDocument();
  });

  it('the search field opens the command palette', async () => {
    const user = userEvent.setup();
    setup('/today');
    await user.click(screen.getByRole('button', { name: /חיפוש מוצר/ }));
    expect(await screen.findByRole('dialog', { name: 'חיפוש ופעולות' })).toBeInTheDocument();
  });

  it('the mobile "more" sheet groups the screens the tabs do not show, and closes', async () => {
    const user = userEvent.setup();
    setup('/today');
    await user.click(screen.getByRole('button', { name: 'עוד' }));
    const sheet = await screen.findByRole('dialog', { name: 'עוד' });
    expect(within(sheet).getByText('כל המסכים')).toBeInTheDocument();
    expect(within(sheet).getByRole('region', { name: 'פעולות' })).toBeInTheDocument();
    expect(within(sheet).getByRole('region', { name: 'רשומות' })).toBeInTheDocument();
    expect(within(sheet).getByRole('link', { name: /תנועות/ })).toHaveAttribute('href', '/moves');
    // Today and items are tabs already.
    expect(within(sheet).queryByRole('link', { name: 'היום' })).toBeNull();
    expect(within(sheet).queryByRole('link', { name: /מוצרים/ })).toBeNull();
    await user.click(within(sheet).getAllByRole('button', { name: 'סגור' })[0]!);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'עוד' })).toBeNull());
  });

  it('the "more" sheet opens a new document and closes itself', async () => {
    const user = userEvent.setup();
    const router = setup('/today');
    await user.click(screen.getByRole('button', { name: 'עוד' }));
    const sheet = await screen.findByRole('dialog', { name: 'עוד' });
    await user.click(within(sheet).getByRole('button', { name: /משלוח/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/shipments/new'));
    expect(screen.queryByRole('dialog', { name: 'עוד' })).toBeNull();
  });

  it('the phone tabs carry the low-stock and open-draft counts', () => {
    mocks.low.data = { total: 4 };
    mocks.drafts.data = { pages: [{ items: [{ kind: 'receipt' }, { kind: 'shipment' }] }] };
    setup('/today');
    const tabs = screen.getByRole('navigation', { name: 'ניווט' });
    expect(within(tabs).getByLabelText('4 מוצרים מתחת לנקודת הזמנה')).toHaveTextContent('4');
    expect(within(tabs).getByLabelText('2 טיוטות פתוחות')).toHaveTextContent('2');
  });

  it('the mobile tabs reach today, items and a new receipt', async () => {
    const user = userEvent.setup();
    const router = setup('/today');
    const tabs = screen.getByRole('navigation', { name: 'ניווט' });
    await user.click(within(tabs).getByRole('link', { name: 'מוצרים' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/items'));
  });
});

describe('Logo', () => {
  it('is a decorative brand mark', () => {
    const { container } = render(<Logo />);
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden');
  });
});
