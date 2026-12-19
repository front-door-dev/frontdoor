import type { RouteObject } from 'react-router';
import { Shell } from './components/Shell';
import { HomePage } from './pages/HomePage';
import { ListPage } from './pages/ListPage';
import { PayPage } from './pages/PayPage';

export const routes: RouteObject[] = [
  {
    path: '/',
    element: <Shell />,
    children: [
      { index: true, element: <HomePage />, handle: { title: 'Find a product' } },
      { path: 'products', element: <ListPage /> },
      { path: 'pay/:orderId', element: <PayPage /> },
      { path: 'about', lazy: () => import('./pages/AboutPage') },
    ],
  },
];
