import { useEffect, useState } from 'react';

/** Re-render once a deadline passes (small helper for "after 5 s" copy). */
export function useAfter(ms: number, active: boolean): boolean {
  const [passed, setPassed] = useState(false);
  useEffect(() => {
    setPassed(false);
    if (!active) return undefined;
    const t = setTimeout(() => setPassed(true), ms);
    return () => clearTimeout(t);
  }, [ms, active]);
  return passed && active;
}
