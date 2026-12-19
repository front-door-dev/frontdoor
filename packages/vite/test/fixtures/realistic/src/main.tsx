import { createBrowserRouter, RouterProvider } from 'react-router';
import { createRoot } from 'react-dom/client';
import { routes } from './routes';

createRoot(document.getElementById('root')!).render(<RouterProvider router={createBrowserRouter(routes)} />);
