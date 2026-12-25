import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { FrontdoorProvider as BaseFrontdoorProvider, useFrontdoor, type FrontdoorProviderProps } from '@front-door/react';

export { useFrontdoor, type FrontdoorProviderProps };

const LOCATION_EVENT = 'frontdoor:locationchange';

function NextPathnameWatcher() {
  const pathname = usePathname();
  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(LOCATION_EVENT));
    }
  }, [pathname]);
  return null;
}

/**
 * Client-boundary Frontdoor provider for Next.js App Router (`app/layout.tsx`) and Pages Router (`pages/_app.tsx`).
 * Automatically loads `/.well-known/frontdoor/manifest.json` when no `manifest` prop is passed
 * and notifies the Frontdoor lifecycle & settle engine when Next.js transitions commit a new pathname.
 */
export function NextFrontdoorProvider({ children, ...props }: FrontdoorProviderProps) {
  return (
    <BaseFrontdoorProvider {...props}>
      <NextPathnameWatcher />
      {children}
    </BaseFrontdoorProvider>
  );
}

export { NextFrontdoorProvider as FrontdoorProvider };
