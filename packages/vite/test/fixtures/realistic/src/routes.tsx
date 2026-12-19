import { lazy, Suspense, type ReactNode } from 'react';
import { Outlet, type RouteObject } from 'react-router';
import { RequireAuth } from './RequireAuth';
import SearchPage from './pages/SearchPage';

const CheckoutPage = lazy(() => import('./pages/CheckoutPage'));
const TripsPage = lazy(() => import('./pages/TripsPage'));

const page = (el: ReactNode) => <Suspense fallback={null}>{el}</Suspense>;

export const routes: RouteObject[] = [
  {
    path: '/',
    element: <Outlet />,
    children: [
      { index: true, element: <SearchPage /> },
      { path: 'checkout/:offerId', element: page(<CheckoutPage />) },
      { path: 'trips', element: <RequireAuth>{page(<TripsPage />)}</RequireAuth> },
    ],
  },
];
