import { useEffect, useState } from 'react';
import { initials } from '../lib/format';

/**
 * A person: their profile picture when they have one, their initials otherwise, and the initials again if the
 * picture will not load. `className` is the circle's own style (user-avatar, person-avatar).
 */
export function Avatar({ name, url, className, size }: { name: string; url?: string | null; className: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  // a new picture gets its own chance to load
  useEffect(() => setFailed(false), [url]);
  const style = size ? { width: size, height: size, fontSize: Math.round(size * 0.38) } : undefined;
  if (url && !failed) {
    return (
      <span className={`${className} has-photo`} style={style} aria-hidden="true">
        <img src={url} alt="" onError={() => setFailed(true)} />
      </span>
    );
  }
  return (
    <span className={className} style={style} aria-hidden="true">
      {initials(name)}
    </span>
  );
}
