import { useEffect, useState } from 'react';
import type { FeedEntry } from '../../shared/contracts';
import { nextExpiry } from './mascot-state';

/** Re-derives "now" whenever events arrive and when a reaction (success, failure, ...) is due to expire. */
export function useClock(feed: FeedEntry[]): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const soon = setTimeout(() => setNow(Date.now()), 0);
    const expiry = nextExpiry(feed, Date.now());
    const later = expiry === null ? undefined : setTimeout(() => setNow(Date.now()), expiry + 50);
    return () => { clearTimeout(soon); if (later) clearTimeout(later); };
  }, [feed]);
  return now;
}
