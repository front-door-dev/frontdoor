import type { RouteObject } from 'react-router';
import { Layout } from './components/Layout';
import { SearchPage } from './pages/SearchPage';
import { ResultsPage } from './pages/ResultsPage';
import { CheckoutPage } from './pages/CheckoutPage';
import { ConfirmationPage } from './pages/ConfirmationPage';
import { NotFoundPage } from './pages/NotFoundPage';

export const routes: RouteObject[] = [
  {
    path: '/',
    element: <Layout />,
    children: [
      { index: true, element: <SearchPage /> },
      { path: 'results', element: <ResultsPage /> },
      { path: 'checkout/:flightId', element: <CheckoutPage /> },
      { path: 'confirmation/:bookingId', element: <ConfirmationPage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];
