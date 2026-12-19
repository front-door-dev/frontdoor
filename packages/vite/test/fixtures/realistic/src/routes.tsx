import { lazy, Suspense, type ReactNode } from 'react';
import type { RouteObject } from 'react-router';
import { Layout } from './Layout';
import { RequireAuth } from './RequireAuth';
import SearchPage from './pages/SearchPage';

const CheckoutPage = lazy(() => import('./pages/CheckoutPage'));
const TripsPage = lazy(() => import('./pages/TripsPage'));
const TripDetailPage = lazy(() => import('./pages/TripDetailPage'));

const page = (el: ReactNode) => <Suspense fallback={null}>{el}</Suspense>;

export const routes: RouteObject[] = [
  {
    path: '/',
    element: <Layout />,
    children: [
      { index: true, element: <SearchPage /> },
      { path: 'checkout/:offerId', element: page(<CheckoutPage />) },
      { path: 'trips', element: <RequireAuth>{page(<TripsPage />)}</RequireAuth> },
      { path: 'trips/:ref', element: <RequireAuth>{page(<TripDetailPage />)}</RequireAuth> },
    ],
  },
];
