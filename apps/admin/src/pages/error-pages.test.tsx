import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { fakeApiClient, setFixtures } from '@/test/fakeApi';
import { makeClient, renderAt } from '@/test/render';
import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { RouteError } from './route-error';
import { NotFound, EntityNotFound, entityOfPath } from './not-found';
import { ReceiptsPage, ShipmentsPage, AdjustmentsPage } from './documents';
import { pushRecent, readRecent } from '@/lib/recent';

vi.mock('@/api/client', async (orig) => ({
  ...(await orig<typeof import('@/api/client')>()),
  api: fakeApiClient,
}));

beforeEach(() => {
  setFixtures({ items: [], customers: [], suppliers: [], documents: [] });
  localStorage.clear();
});

function at(path: string, el: React.ReactElement, errorElement?: React.ReactElement) {
  const router = createMemoryRouter(
    [
      { path: '/today', element: <p>היום</p> },
      { path: '/receipts', element: <p>קבלות</p> },
      { path: '/items', element: <p>מוצרים</p> },
      { path: '*', element: el, errorElement },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={makeClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe('entityOfPath', () => {
  it('names the kind of record a dead link pointed at', () => {
    expect(entityOfPath('/items/abc')).toBe('item');
    expect(entityOfPath('/documents/abc')).toBe('document');
    expect(entityOfPath('/receipts/new')).toBe('document');
    expect(entityOfPath('/shipments/abc/x')).toBe('document');
    expect(entityOfPath('/customers/c1')).toBe('customer');
    expect(entityOfPath('/suppliers/s1/edit')).toBe('supplier');
    expect(entityOfPath('/nowhere')).toBeNull();
  });
});

describe('NotFound', () => {
  it('a dead item address explains the item is gone and offers the list', () => {
    at('/items/gone', <NotFound />);
    expect(screen.getByRole('heading', { name: 'המוצר לא נמצא' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'לכל המוצרים' })).toHaveAttribute('href', '/items');
    expect(screen.getByText('/items/gone')).toBeInTheDocument();
  });

  it('an unknown address is a plain not-found with a way home', () => {
    at('/zzz/unknown', <NotFound />);
    expect(screen.getByRole('heading', { name: 'הדף לא נמצא' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'חזרה להיום' })).toHaveAttribute('href', '/today');
  });

  it('EntityNotFound renders the entity text for a record a page could not load', () => {
    at('/suppliers/s9', <EntityNotFound entity="supplier" />);
    expect(screen.getByRole('heading', { name: 'הספק לא נמצא' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'לכל הספקים' })).toHaveAttribute('href', '/suppliers');
  });

  it('a dead address is removed from the recent pages', () => {
    pushRecent('/zzz/unknown');
    expect(readRecent().map((r) => r.path)).toContain('/zzz/unknown');
    at('/zzz/unknown', <NotFound />);
    expect(readRecent().map((r) => r.path)).not.toContain('/zzz/unknown');
  });

  it('offers recent pages, the main screens and a search that opens the shell palette', async () => {
    // The search button is for wide screens (the phone layout has the top bar's search instead).
    const realMatchMedia = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...realMatchMedia(q), matches: q.includes('min-width: 640px') })) as typeof window.matchMedia;
    pushRecent('/items');
    const user = userEvent.setup();
    const keys: KeyboardEvent[] = [];
    const onKey = (e: KeyboardEvent) => keys.push(e);
    window.addEventListener('keydown', onKey);
    at('/zzz/unknown', <NotFound />);
    expect(screen.getByRole('region', { name: 'עמודים אחרונים' })).toHaveTextContent('מוצרים');
    const tiles = screen.getByRole('region', { name: 'מסכים עיקריים' });
    expect(within(tiles).getByRole('link', { name: 'מפת המחסן' })).toHaveAttribute('href', '/warehouse');
    expect(within(tiles).getByRole('link', { name: 'תנועות מלאי' })).toHaveAttribute('href', '/moves');
    // One search in the app: the 404 opens the shell's palette instead of a second search box.
    expect(screen.queryByRole('searchbox')).toBeNull();
    await user.click(screen.getByRole('button', { name: /חיפוש/ }));
    expect(keys.some((e) => e.ctrlKey && e.code === 'KeyK')).toBe(true);
    window.removeEventListener('keydown', onKey);
    window.matchMedia = realMatchMedia;
  });

  it('shows the dead address as an isolated LTR token, so /nope never reads as nope/', () => {
    at('/nope', <NotFound />);
    const token = screen.getByText('/nope');
    expect(token.tagName).toBe('BDI');
    expect(token).toHaveAttribute('dir', 'ltr');
  });

  it('a typo makes the suggestion the main way out: going home is then a secondary action', () => {
    at('/reciepts', <NotFound />);
    expect(screen.getByRole('link', { name: /התכוונת למסך קבלות/ })).toHaveAttribute('href', '/receipts');
    expect(screen.getByRole('link', { name: 'חזרה להיום' }).className).not.toMatch(/bg-bag(?![\w-])/);
  });

  it('going home is the primary action (solid bag) when there is nothing better to suggest', () => {
    at('/zz-nothing-like-this', <NotFound />);
    // the control for the `not.toMatch(/bg-bag/)` above: the same pattern does match here
    expect(screen.getByRole('link', { name: 'חזרה להיום' }).className).toMatch(/bg-bag(?![\w-])/);
  });

  it('a mistyped screen address suggests the screen it most likely meant, keeping the rest of the path', () => {
    at('/reciepts/abc', <NotFound />);
    expect(screen.getByRole('link', { name: /התכוונת ל/ })).toHaveAttribute('href', '/receipts/abc');
  });

  it('an address far from any screen gets no suggestion', () => {
    at('/zzz/unknown', <NotFound />);
    expect(screen.queryByRole('link', { name: /התכוונת ל/ })).toBeNull();
  });
});

describe('RouteError', () => {
  it('a crash inside the screen says so, offers reload, and shows the technical detail', async () => {
    const Boom = () => {
      throw new Error('שגיאה בלתי צפויה');
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    at('/items/x', <Boom />, <RouteError />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('המסך לא הצליח להיטען');
    expect(alert).toHaveTextContent('שגיאה בלתי צפויה');
    expect(screen.getByRole('button', { name: 'רענון הדף' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'חזרה להיום' })).toHaveAttribute('href', '/today');
    spy.mockRestore();
  });

  it('a stale module from an old release is explained as a stale tab', async () => {
    const Stale = () => {
      throw new TypeError('Failed to fetch dynamically imported module: /assets/x.js');
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    at('/items/x', <Stale />, <RouteError />);
    expect(await screen.findByText(/העמוד פתוח מגרסה ישנה/)).toBeInTheDocument();
    spy.mockRestore();
  });

  it('a route error response shows its status', async () => {
    // The shape react-router recognises as a route error response.
    const Thrower = () => {
      throw {
        status: 418,
        statusText: 'teapot',
        data: 'nope',
        internal: false,
      };
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    at('/items/x', <Thrower />, <RouteError />);
    expect(await screen.findByText(/418 teapot/)).toBeInTheDocument();
    spy.mockRestore();
  });

  it('reload is wired to the browser reload', async () => {
    const reload = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...original, reload, pathname: '/x' },
    });
    const Boom = () => {
      throw new Error('x');
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    at('/items/x', <Boom />, <RouteError />);
    await userEvent.click(await screen.findByRole('button', { name: 'רענון הדף' }));
    expect(reload).toHaveBeenCalled();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: original,
    });
    spy.mockRestore();
  });

  it('copies the path and the error to the clipboard for a support message', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const Boom = () => {
      throw new Error('נפל');
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    at('/items/x', <Boom />, <RouteError />);
    fireEvent.click(await screen.findByRole('button', { name: 'העתק פרטים לתמיכה' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0]![0]).toMatch(/^ERR-[0-9A-Z]{1,6}-[0-9A-Z]{4}\n\/items\/x\nנפל\n/);
    // The same reference code is on the screen, so a phone call can quote it.
    expect(screen.getByText(/^ERR-/).textContent).toBe((writeText.mock.calls[0]![0] as string).split('\n')[0]);
    spy.mockRestore();
  });

  it('offers to go back when there is a previous screen', async () => {
    Object.defineProperty(window.history, 'length', {
      configurable: true,
      get: () => 2,
    });
    const Boom = () => {
      throw new Error('x');
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    at('/items/x', <Boom />, <RouteError />);
    expect(await screen.findByRole('button', { name: 'חזרה למסך הקודם' })).toBeInTheDocument();
    // Drop the own property so the prototype's real length shows through again.
    delete (window.history as { length?: number }).length;
    spy.mockRestore();
  });
});

describe('document list routes', () => {
  it('receipts, shipments and adjustments each render their list', async () => {
    setFixtures({
      items: [],
      customers: [],
      suppliers: [],
      documents: [
        {
          id: 'd1',
          kind: 'receipt',
          status: 'draft',
          display_number: 'RCT-000001',
          occurred_at: '2026-11-05T10:00:00Z',
          partner_id: null,
          lines: [],
        },
      ],
    });
    const { unmount } = renderAt('/receipts', <ReceiptsPage />);
    expect((await screen.findAllByText(/RCT-000001/)).length).toBeGreaterThan(0);
    unmount();
    const s = renderAt('/shipments', <ShipmentsPage />);
    expect(await s.findAllByText(/משלוח/)).not.toHaveLength(0);
    s.unmount();
    const a = renderAt('/adjustments', <AdjustmentsPage />);
    await waitFor(() => expect(fakeApiClient.GET).toHaveBeenCalledWith('/api/v1/documents', expect.anything()));
    a.unmount();
  });
});
