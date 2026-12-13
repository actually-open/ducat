import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { FullscreenSpinner } from './Auth';
import { ErrorState } from '../ui/primitives';

/**
 * ducat.tax/go/<slug>: a short link from a text. Looks up the address it stands for and goes on to it.
 * In production the server answers /go itself (so a phone gets the preview); this is the same hop for a
 * host that hands /go to the app instead.
 */
export function ShortLink() {
  const { slug = '' } = useParams();
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/go/${encodeURIComponent(slug)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error('not found');
        const { url } = (await res.json()) as { url: string };
        // only ever a Ducat address; replace, so Back does not land on this hop again
        if (!cancelled) window.location.replace(url);
      })
      .catch(() => {
        if (!cancelled) setMissing(true);
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  if (missing) return <ErrorState title="This link does not exist" error={new Error("It may have been mistyped. Ask Ducat for a new one.")} />;
  return <FullscreenSpinner />;
}
