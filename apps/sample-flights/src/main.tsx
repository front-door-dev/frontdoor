import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import manifest, { subscribe } from 'virtual:frontdoor/manifest';
import { FrontdoorProvider } from '@front-door/react';
import { routes } from './routes';
import './styles.css';

async function start() {
  // Demo app: the API is mocked in the browser by MSW in every build.
  const { worker } = await import('./api/browser');
  await worker.start({ onUnhandledRequest: 'bypass', quiet: true });

  const router = createBrowserRouter(routes);
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <FrontdoorProvider manifest={manifest} subscribe={subscribe}>
        <RouterProvider router={router} />
      </FrontdoorProvider>
    </StrictMode>,
  );
}

void start();
