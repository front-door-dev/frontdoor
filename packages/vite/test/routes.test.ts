import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { Project } from '../src/ast/project';
import { collectSourceFiles } from '../src/files';
import { extractRoutes } from '../src/extract/routes';
import { MINI } from './helpers';

const SAMPLE = fileURLToPath(new URL('../../../apps/sample-flights', import.meta.url)).replaceAll('\\', '/');

async function load(root: string) {
  const p = new Project(root);
  await p.load(await collectSourceFiles(root, {}));
  return p;
}

const summary = (rs: Awaited<ReturnType<typeof extractRoutes>>) =>
  rs.map((r) => ({ path: r.route.path, components: r.components.map((c) => c.name) }));

describe('extractRoutes', () => {
  it('extracts object routes passed to createBrowserRouter from another file', async () => {
    const routes = extractRoutes(await load(MINI));
    expect(summary(routes)).toEqual([
      { path: '/', components: ['Shell', 'HomePage'] },
      { path: '/products', components: ['Shell', 'ListPage'] },
      { path: '/pay/:orderId', components: ['Shell', 'PayPage'] },
      { path: '/about', components: ['Shell', 'Component'] },
    ]);
    const [home, , pay, about] = routes.map((r) => r.route);
    expect(home).toMatchObject({ id: 'route:/', title: 'Find a product', params: [] });
    expect(pay).toMatchObject({ id: 'route:/pay/:orderId', params: ['orderId'], title: 'Pay' });
    expect(about).toMatchObject({ lazy: true, title: 'About' });
    expect(routes[3]!.components[1]!.file.endsWith('pages/AboutPage.tsx')).toBe(true);
    expect(home!.source?.file.endsWith('src/routes.tsx')).toBe(true);
    expect(home!.source?.line).toBeGreaterThan(0);
  });

  it('extracts the sample flights app', async () => {
    const routes = extractRoutes(await load(SAMPLE));
    expect(routes.map((r) => r.route.path)).toEqual(['/', '/results', '/checkout/:flightId', '/confirmation/:bookingId', '/*']);
    expect(routes.map((r) => r.route.title)).toEqual(['Search', 'Results', 'Checkout', 'Confirmation', 'Not Found']);
  });

  it('extracts JSX <Routes>/<Route> trees, including createRoutesFromElements', () => {
    const p = new Project('/app');
    p.addSource('/app/src/pages.tsx', 'export const Layout = () => null; export const Home = () => null; export function UserPage() { return null }');
    p.addSource(
      '/app/src/App.tsx',
      `import { BrowserRouter, Routes, Route } from 'react-router-dom';
       import { Layout, Home, UserPage } from './pages';
       export function App() {
         return <BrowserRouter><Routes>
           <Route path="/" element={<Layout />}>
             <Route index element={<Home />} />
             <Route path="users/:userId/posts/:postId" Component={UserPage} handle={{ title: 'A post' }} />
           </Route>
         </Routes></BrowserRouter>;
       }`,
    );
    p.addSource(
      '/app/src/data.tsx',
      `import { createBrowserRouter, createRoutesFromElements, Route } from 'react-router';
       import { Home } from './pages';
       export const router = createBrowserRouter(createRoutesFromElements(<Route path="/settings" element={<Home />} />));`,
    );
    expect(summary(extractRoutes(p))).toEqual([
      { path: '/', components: ['Layout', 'Home'] },
      { path: '/users/:userId/posts/:postId', components: ['Layout', 'UserPage'] },
      { path: '/settings', components: ['Home'] },
    ]);
    const post = extractRoutes(p)[1]!.route;
    expect(post).toMatchObject({ params: ['userId', 'postId'], title: 'A post' });
  });

  it('dedupes a route tree reached from several routers', () => {
    const p = new Project('/app');
    p.addSource('/app/src/r.tsx', `const Home = () => null; export const routes = [{ path: '/', element: <Home /> }];`);
    p.addSource('/app/src/a.tsx', `import { createBrowserRouter } from 'react-router'; import { routes } from './r'; createBrowserRouter(routes);`);
    p.addSource('/app/src/b.tsx', `import { createMemoryRouter } from 'react-router'; import { routes } from './r'; createMemoryRouter(routes);`);
    expect(extractRoutes(p).map((r) => r.route.id)).toEqual(['route:/']);
  });
});
