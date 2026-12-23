import { useEffect } from 'react';
import { SITE_URL } from '@/config/site';

/** Points the canonical link at `path` while mounted; `null` leaves the one in index.html. */
export function useCanonical(path: string | null) {
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!link || path === null) return;
    const before = link.href;
    link.href = SITE_URL + path;
    return () => {
      link.href = before;
    };
  }, [path]);
}
