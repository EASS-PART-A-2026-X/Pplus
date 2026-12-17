import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, Outlet, RouterProvider } from 'react-router';
import { Toaster } from 'sonner';
import { ApiError } from './api/client';
import { Shell } from './components/shell';
import { AuthGate } from './lib/auth';
import { ExplainProvider } from './features/explain';
import { GuideProvider } from './features/guide/guide';
import './index.css';
import { useTheme } from './lib/theme';
import { RequireCapability } from './lib/capability-gate';
import { NotFound } from './pages/not-found';
import { RouteError } from './pages/route-error';
// Every screen is its own chunk, so the shell paints before a screen's code (and, for the map,
// three.js) arrives; the main chunk stays in budget (00 §9).
const LoginPage = lazy(() => import('./pages/login').then((m) => ({ default: m.LoginPage })));
const InvitePage = lazy(() => import('./pages/account-links').then((m) => ({ default: m.InvitePage })));
const ResetPage = lazy(() => import('./pages/account-links').then((m) => ({ default: m.ResetPage })));
const WarehousePage = lazy(() => import('./pages/warehouse').then((m) => ({ default: m.WarehousePage })));
const TodayPage = lazy(() => import('./pages/today').then((m) => ({ default: m.TodayPage })));
const ItemsPage = lazy(() => import('./pages/items').then((m) => ({ default: m.ItemsPage })));
const NewItemPage = lazy(() => import('./pages/items').then((m) => ({ default: m.NewItemPage })));
const ItemPage = lazy(() => import('./pages/item').then((m) => ({ default: m.ItemPage })));
const MovesPage = lazy(() => import('./pages/moves').then((m) => ({ default: m.MovesPage })));
const SettingsPage = lazy(() => import('./pages/settings').then((m) => ({ default: m.SettingsPage })));
const AdjustmentsPage = lazy(() => import('./pages/documents').then((m) => ({ default: m.AdjustmentsPage })));
const DocumentPage = lazy(() => import('./pages/documents').then((m) => ({ default: m.DocumentPage })));
const NewDocumentPage = lazy(() => import('./pages/documents').then((m) => ({ default: m.NewDocumentPage })));
const ReceiptsPage = lazy(() => import('./pages/documents').then((m) => ({ default: m.ReceiptsPage })));
const ShipmentsPage = lazy(() => import('./pages/documents').then((m) => ({ default: m.ShipmentsPage })));
const TransfersPage = lazy(() => import('./pages/documents').then((m) => ({ default: m.TransfersPage })));
const CustomerPage = lazy(() => import('./pages/partners').then((m) => ({ default: m.CustomerPage })));
const CustomersPage = lazy(() => import('./pages/partners').then((m) => ({ default: m.CustomersPage })));
const SupplierPage = lazy(() => import('./pages/partners').then((m) => ({ default: m.SupplierPage })));
const SuppliersPage = lazy(() => import('./pages/partners').then((m) => ({ default: m.SuppliersPage })));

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
    // Outside the shell and the auth gate: this is where a signed-out visitor lands.
    path: '/login',
    errorElement: <RouteError />,
    element: (
      <Suspense fallback={null}>
        <LoginPage />
      </Suspense>
    ),
  },
  {
    // One-time links from an admin: no session yet, so also outside the shell and the gate.
    path: '/invite/:token',
    errorElement: <RouteError />,
    element: (
      <Suspense fallback={null}>
        <InvitePage />
      </Suspense>
    ),
  },
  {
    path: '/reset/:token',
    errorElement: <RouteError />,
    element: (
      <Suspense fallback={null}>
        <ResetPage />
      </Suspense>
    ),
  },
  {
    element: (
      <AuthGate>
        <ExplainProvider>
          <GuideProvider>
            <Shell />
          </GuideProvider>
        </ExplainProvider>
      </AuthGate>
    ),
    // A crash in the shell itself still gets a readable page, not the framework's default one.
    errorElement: <RouteError />,
    children: [
      {
        // A crash inside one screen keeps the shell (menu, search) and shows the error in its place.
        errorElement: <RouteError />,
        element: (
          <Suspense fallback={null}>
            <Outlet />
          </Suspense>
        ),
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
          { path: 'transfers', element: <RequireCapability cap="locations"><TransfersPage /></RequireCapability> },
          { path: 'transfers/new', element: <RequireCapability cap="locations"><NewDocumentPage kind="transfer" /></RequireCapability> },
          { path: 'documents/:id', element: <DocumentPage /> },
          { path: 'warehouse', element: <WarehousePage /> },
          { path: 'moves', element: <MovesPage /> },
          { path: 'customers', element: <CustomersPage /> },
          { path: 'customers/:id', element: <CustomerPage /> },
          { path: 'suppliers', element: <RequireCapability cap="suppliers"><SuppliersPage /></RequireCapability> },
          { path: 'suppliers/:id', element: <RequireCapability cap="suppliers"><SupplierPage /></RequireCapability> },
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
      position="top-center"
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
