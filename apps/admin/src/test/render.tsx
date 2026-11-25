import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';

/** A fresh query client with retries off, so a failing request fails the test at once. */
export function makeClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });
}

/**
 * Renders a screen at `path`, under a router whose only routes are `routes` (the screen plus the
 * destinations a test can land on). Returns the router so a test can read where it navigated.
 */
export function renderAt(path: string, element: ReactElement, extra: RouteObject[] = [], client = makeClient(), pattern = '*') {
  const router = createMemoryRouter(
    [
      { path: pattern, element: <>{element}</>, children: [] },
      ...extra,
    ],
    { initialEntries: [path] },
  );
  const ui = (
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
  const utils = render(ui);
  return { ...utils, router, client };
}

/** Wraps children in a query client only (for hooks and components without routes). */
export function Providers({ children, client = makeClient() }: { children: ReactNode; client?: QueryClient }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
