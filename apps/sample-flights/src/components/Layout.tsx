import { Link, Outlet } from 'react-router';

export function Layout() {
  return (
    <div className="app">
      <header className="topbar">
        <Link to="/" className="brand">
          ✈ SkyBook
        </Link>
        <nav>
          <span className="muted">Fares in USD · Prices include taxes</span>
        </nav>
      </header>
      <main className="content">
        <Outlet />
      </main>
      <footer className="footer muted">SkyBook is a demo app. No real flights are booked and no payments are taken.</footer>
    </div>
  );
}
