import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router';
import { Toaster } from 'sonner';
import { ApiError } from './api/client';
import { Shell } from './components/shell';
import { ExplainProvider } from './features/explain';
import { GuideProvider } from './features/guide/guide';
import './index.css';
import { useTheme } from './lib/theme';
import { AdjustmentsPage, DocumentPage, NewDocumentPage, ReceiptsPage, ShipmentsPage } from './pages/documents';
import { ItemPage } from './pages/item';
import { ItemsPage, NewItemPage } from './pages/items';
import { MovesPage } from './pages/moves';
import { NotFound } from './pages/not-found';
import { CustomerPage, CustomersPage, SupplierPage, SuppliersPage } from './pages/partners';
import { RouteError } from './pages/route-error';
import { SettingsPage } from './pages/settings';
import { TodayPage } from './pages/today';
// three.js is heavy: the map loads only when it is opened, keeping the main chunk in budget (00 §9).
const WarehousePage = lazy(() => import('./pages/warehouse').then((m) => ({ default: m.WarehousePage })));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 20_000,
      refetchOnWindowFocus: true,
      retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
    },
    // A mutation is retried by the person, never silently: each attempt carries a fresh Idempotency-Key.
    mutations: { retry: 0 },
  },
  mutationCache: new MutationCache(),
});

const router = createBrowserRouter([
  {
    element: (
      <ExplainProvider>
        <GuideProvider>
          <Shell />
        </GuideProvider>
      </ExplainProvider>
    ),
    // A crash in the shell itself still gets a readable page, not the framework's default one.
    errorElement: <RouteError />,
    children: [
      {
        // A crash inside one screen keeps the shell (menu, search) and shows the error in its place.
        errorElement: <RouteError />,
        children: [
          // The warehouse map is the front door: people orient by place before they drill into lists.
          { index: true, element: <Navigate to="/warehouse" replace /> },
          { path: 'today', element: <TodayPage /> },
          { path: 'items', element: <ItemsPage /> },
          { path: 'items/new', element: <NewItemPage /> },
          { path: 'items/:id', element: <ItemPage /> },
          { path: 'receipts', element: <ReceiptsPage /> },
          { path: 'receipts/new', element: <NewDocumentPage kind="receipt" /> },
          { path: 'shipments', element: <ShipmentsPage /> },
          { path: 'shipments/new', element: <NewDocumentPage kind="shipment" /> },
          { path: 'adjustments', element: <AdjustmentsPage /> },
          { path: 'adjustments/new', element: <NewDocumentPage kind="adjustment" /> },
          { path: 'documents/:id', element: <DocumentPage /> },
          { path: 'warehouse', element: <Suspense fallback={null}><WarehousePage /></Suspense> },
          { path: 'moves', element: <MovesPage /> },
          { path: 'customers', element: <CustomersPage /> },
          { path: 'customers/:id', element: <CustomerPage /> },
          { path: 'suppliers', element: <SuppliersPage /> },
          { path: 'suppliers/:id', element: <SupplierPage /> },
          { path: 'settings', element: <SettingsPage /> },
          { path: 'settings/:tab', element: <SettingsPage /> },
          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <Toasts />
    </QueryClientProvider>
  </StrictMode>,
);

function Toasts() {
  const { theme } = useTheme();
  return (
    <Toaster
      dir="rtl"
      position="bottom-right"
      theme={theme}
      toastOptions={{
        classNames: {
          toast: '!rounded-m !border-line !shadow-float !font-sans !text-[14px] !text-ink',
          error: '!border-danger/40 !bg-danger-tint !text-danger',
          actionButton: '!bg-ink !text-paper !rounded-s',
        },
      }}
    />
  );
}
