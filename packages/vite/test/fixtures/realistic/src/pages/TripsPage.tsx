import { Button } from '../ui/Button';

const TRIPS = [{ ref: 'ABC123' }];

export default function TripsPage({ cancel, signOut }: { cancel: (ref: string) => void; signOut: () => void }) {
  return (
    <div>
      {TRIPS.map((t) => (
        <Button key={t.ref} variant="danger" onClick={() => cancel(t.ref)}>
          Cancel trip
        </Button>
      ))}
      <Button onClick={signOut}>Sign out</Button>
      <Button onClick={() => cancel('x')} data-frontdoor-confirm="false">
        Delete draft
      </Button>
    </div>
  );
}
