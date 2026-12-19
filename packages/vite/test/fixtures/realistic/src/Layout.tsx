import { Link, NavLink, Outlet } from 'react-router';

function UserMenu({ open }: { open: boolean }) {
  if (!open) return null;
  return (
    <div role="menu">
      <Link role="menuitem" to="/trips">
        My trips
      </Link>
    </div>
  );
}

export function Layout() {
  return (
    <div>
      <header>
        <Link to="/">Realistic</Link>
        <nav>
          <NavLink to="/" end>
            Home
          </NavLink>
          <NavLink to="/trips">My trips</NavLink>
          <a href="/help">Help</a>
          <a href="https://example.com/blog">Blog</a>
        </nav>
        <UserMenu open={false} />
      </header>
      <Outlet />
    </div>
  );
}
