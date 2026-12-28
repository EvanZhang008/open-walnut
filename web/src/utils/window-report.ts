/**
 * This window tells the server whether it is hidden and how long ago it found a newer build than its
 * own, so /api/version lists each open window still on old code (src/web/ws/handler.ts webWindowList).
 * 2026-12-28: an agent said a fix was live, and the person's one window had run an older build all day.
 *
 * Told on each connect (the server keeps it with the socket, so a restarted server knows nothing), when
 * the page is shown or hidden, and when a newer build is found or gone. Nothing about what the window
 * shows is in it. A server older than the method refuses it: nothing is lost, it is told again later.
 */
import { getBehindSince, subscribeBehind } from './stale-assets';

export interface WindowState { hidden: boolean; behindMs: number | null }

export interface WindowReportDeps {
  hidden: () => boolean;
  behindSince: () => number | null;
  now: () => number;
  /** The socket is open: told only then, so a report never opens one or waits in its queue. */
  connected: () => boolean;
  send: (state: WindowState) => Promise<unknown>;
  /** Each calls back at its change; returns the unsubscribe. */
  onChange: Array<(cb: () => void) => () => void>;
}

function browserDeps(): WindowReportDeps {
  let client: typeof import('@/api/ws').wsClient | null = null;
  const socket = import('@/api/ws').then((m) => (client = m.wsClient));
  return {
    hidden: () => document.visibilityState === 'hidden',
    behindSince: getBehindSince,
    now: Date.now,
    connected: () => client?.state === 'connected',
    send: async (state) => (await socket).sendRpc('window-state', state),
    onChange: [
      subscribeBehind,
      (cb) => { document.addEventListener('visibilitychange', cb); return () => document.removeEventListener('visibilitychange', cb); },
      (cb) => {
        let off: (() => void) | null = null;
        let stopped = false;
        void socket.then((c) => {
          if (stopped) return;
          c.onConnectionChange(cb);
          off = () => c.offConnectionChange(cb);
          cb(); // it may have opened before this was wired
        });
        return () => { stopped = true; off?.(); };
      },
    ],
  };
}

export function initWindowReport(deps: WindowReportDeps = browserDeps()): () => void {
  const tell = (): void => {
    if (!deps.connected()) return;
    const since = deps.behindSince();
    void deps.send({ hidden: deps.hidden(), behindMs: since === null ? null : Math.max(0, deps.now() - since) }).catch(() => undefined);
  };
  const offs = deps.onChange.map((on) => on(tell));
  tell();
  return () => { for (const off of offs) off(); };
}
