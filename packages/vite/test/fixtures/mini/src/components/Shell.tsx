import { Link, Outlet } from 'react-router';

export function Shell() {
  return (
    <div>
      <Link to="/">Home</Link>
      <Outlet />
      <button type="button" data-frontdoor-ignore onClick={() => console.log('debug')}>
        Debug panel
      </button>
    </div>
  );
}
