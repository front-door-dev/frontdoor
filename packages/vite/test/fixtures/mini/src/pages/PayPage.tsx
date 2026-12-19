import { useState } from 'react';

export function PayPage() {
  const [busy, setBusy] = useState(false);
  return (
    <div>
      <button type="button" data-frontdoor-confirm="Charge the card?" onClick={() => setBusy(true)}>
        {busy ? 'Paying…' : 'Pay now'}
      </button>
      <button type="button" aria-label="Cancel order" onClick={() => history.back()}>
        ✕
      </button>
    </div>
  );
}
