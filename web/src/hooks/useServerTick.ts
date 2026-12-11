/**
 * A server-clock re-render while `on`: countdowns and elapsed timers on host
 * rows read serverNow(), so the skew correction applies. A settled row keeps
 * no timer alive (pass `on = false`). Each second is the page's one second
 * clock (utils/working-clock.ts); a slower beat keeps its own interval.
 */
import { useEffect, useState } from 'react';
import { serverNow } from '@/hooks/useHostStatus';
import { useSecondNow } from '@/utils/working-clock';

export function useServerTick(on: boolean, everyMs = 1000): number {
  const second = useSecondNow(on && everyMs === 1000, serverNow);
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    if (!on || everyMs === 1000) return;
    setNow(serverNow());
    const t = setInterval(() => setNow(serverNow()), everyMs);
    return () => clearInterval(t);
  }, [on, everyMs]);
  if (!on) return serverNow();
  return everyMs === 1000 ? second : now;
}
