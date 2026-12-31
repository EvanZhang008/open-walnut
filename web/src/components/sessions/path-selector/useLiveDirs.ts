/**
 * useLiveDirs — live directory listing with multi-host fan-out.
 *
 * All-tab: parallel listDirs to local + every configured host, PROGRESSIVE
 * rendering (each host's result lands independently; local is fastest and
 * shows first). A host that errors/times out shows status:'error' — the UI
 * renders it as a visible "could not connect" row with the cause and a next
 * step, never a modal.
 *
 * A remote host that is still CONNECTING (first connect installs the session
 * daemon, which can take a minute) answers `pending` with the connect phase;
 * the hook keeps that host in status:'loading' with the phase label and polls
 * until dirs arrive or the connect fails. Polling is bounded so a host that
 * never answers ends in status:'error' rather than spinning forever.
 *
 * The connect is a property of the HOST, not of the prefix being typed: the
 * phase label and the poll clock live in a per-host ref that survives the
 * effect re-running on every keystroke. Otherwise each character replaced the
 * "Installing the daemon…" row with the generic spinner for a round trip, and
 * the give-up clock restarted, so a wedged host was polled for as long as the
 * user kept typing.
 *
 * Epoch guard: every debounce fire bumps an epoch; responses from stale
 * epochs are discarded so a slow SSH reply can't clobber newer input.
 *
 * Live status: the connect phase now also arrives as a `host:status` WS push
 * (useHostStatus). The push is what the UI reacts to — a host that reaches
 * `connected` gets ONE immediate re-list instead of waiting out a poll gap, and a
 * host that fails shows the failure card the moment the server knows. The poll
 * survives as the fallback for a dead socket, at a lazier cadence while the socket
 * is healthy (see decidePollDelay). A frame the hook could not act on (it landed
 * while the host's first read was in flight, or in a new prefix's debounce) is acted
 * on when that read answers `pending` (waitReaction): otherwise the poll held a
 * connected host for its whole gap.
 */

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { listDirsCached, type ConfiguredHost, type DirListingHostError, type DirListingIncomplete, type DirListingPending } from '@/api/sessions';
import { wsClient } from '@/api/ws';
import { getHostStatus, hasSeenHostStatusPush, onHostFrame, serverNow, subscribeHostStatus, useAllHostStatus } from '@/hooks/useHostStatus';
import {
  connectGaveUp, decidePollDelay, GIVE_UP_HINT, isRetriedFailure, mergeHostStateWithStatus, mergeHostStatesWithStore,
  waitReaction, waitStartOf, type WaitStart,
} from './host-status-merge';

export interface HostLiveState {
  status: 'loading' | 'done' | 'error';
  parent: string;
  exists: boolean;
  dirs: string[];
  /** Transport-level failure text (the request itself failed). */
  error?: string;
  /** Connect progress while status is 'loading' (remote hosts only). */
  pending?: DirListingPending;
  /** Structured connect failure while status is 'error' (remote hosts only). */
  hostError?: DirListingHostError;
  /** Listed ('done'), but some entries did not answer: `dirs` may be missing some. */
  incomplete?: DirListingIncomplete;
  /** status 'error': the connect ran past the give-up line (not a failure the server reported). */
  giveUp?: boolean;
}

export interface LiveDirsResult {
  /** Keyed by host alias ('__local__' for local). Empty when no live listing active. */
  byHost: Map<string, HostLiveState>;
  anyLoading: boolean;
  /**
   * Re-list ONE host now (after the user's Retry cleared the server's failure cache). `heldAt`:
   * the `at` of the failure on screen when the person pressed Retry, read before the connect
   * request; without it, the failure the store holds now is taken as the one retried.
   */
  retryHost: (hostKey: string, opts?: { heldAt: number | undefined }) => void;
}

const DEBOUNCE_MS = 150;
/** Gap between polls while a host answers `pending` and no WS push is available.
 *  With a healthy socket the gap is decidePollDelay's longer one. */
export const PENDING_POLL_MS = 1500;
/** Server-side wait on a follow-up poll. The first request waits the server
 *  default (3s) so a warm host answers with dirs in one round trip; once the
 *  host is known to be connecting, a long wait would only pin one of the
 *  browser's 6 connections per pending host for most of each poll cycle. */
export const PENDING_POLL_WAIT_MS = 500;
/** Give up polling a host that keeps answering `pending` after this long. */
export const PENDING_POLL_MAX_MS = 5 * 60_000;
const EMPTY_HOSTS = new Map<string, HostLiveState>();

/** Per-host connect bookkeeping that outlives one effect run. */
interface ConnectTrack {
  startedAt: number;
  pending?: DirListingPending;
  /** The status the store held when the read that began this wait was sent: only a later one is acted on. */
  since?: WaitStart;
}

const LOADING: HostLiveState = { status: 'loading', parent: '', exists: true, dirs: [] };

/** Per errored host: has a frame said "not connected" since the failure? */
export interface ErrorWatch { sawDown: boolean }

/** A listing state that says the host could not be REACHED (not: this folder did not list). */
export function isConnectFailureState(state: HostLiveState): boolean {
  if (state.status !== 'error') return false;
  if (state.giveUp) return true;
  const kind = state.hostError?.kind;
  return !!kind && kind !== 'listing' && kind !== 'ephemeral';
}

/** The watch starts from the frame at failure time: a host the store already calls down counts as seen down. */
export function watchFrom(status: { connected?: boolean } | undefined): ErrorWatch {
  return { sawDown: !status?.connected };
}

/**
 * Re-list an errored host on this frame? Only on the way from not connected to
 * connected. A frame that says down arms the watch (mutated in place); a
 * connected frame re-lists only once armed.
 */
export function shouldRelistAfterError(watch: ErrorWatch, status: { connected?: boolean } | undefined): boolean {
  if (!status?.connected) { watch.sawDown = true; return false; }
  return watch.sawDown;
}

export function useLiveDirs(
  activePath: string,
  hostFilter: string,
  configuredHosts: ConfiguredHost[],
): LiveDirsResult {
  const [snapshot, setSnapshot] = useState<{ key: string; byHost: Map<string, HostLiveState> }>({ key: '', byHost: EMPTY_HOSTS });
  const epochRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const connectingRef = useRef<Map<string, ConnectTrack>>(new Map());
  // The current batch's fetcher, so retryHost can re-list one host without
  // re-running the whole effect (which would reseed every host to loading).
  const batchRef = useRef<{
    epoch: number;
    targets: (string | null)[];
    fetchHost: (target: string | null) => void;
    markLoading: (key: string) => void;
    update: (key: string, state: HostLiveState) => void;
  } | null>(null);
  // Last phase acted on per host, so a repeated push for the same phase doesn't
  // re-fire the immediate re-list (the server pushes on every field change).
  const actedPhaseRef = useRef<Map<string, string>>(new Map());
  // Per host: the `at` of the failure the user already answered with Retry.
  const retrySuppressRef = useRef<Map<string, number>>(new Map());
  // Moves when a newer frame lifts a retried failure. That frame can say the same failure again:
  // the store then keeps the entry (only its clock moves) and draws no reader, so the card would
  // stay hidden until the listing answered.
  const [liftedRetries, setLiftedRetries] = useState(0);
  // Hosts whose CONNECT failed or gave up, each with whether a not-connected
  // frame has been seen since: a later `connected` frame re-lists them (no
  // give-up card left under a green dot), once, on the transition. A folder that
  // did not list (EACCES) or a request that failed is not here: its host is up,
  // and re-listing on every frame of a connected host flickered the note and
  // sent one list-dirs per frame.
  const erroredRef = useRef<Map<string, ErrorWatch>>(new Map());

  // Stable key for configuredHosts (avoid refiring on referentially-new but equal arrays)
  const hostsKey = configuredHosts.map(h => h.alias).join(',');
  // A test server's remote hosts are off by design: never listed (nothing to dial).
  const allStatuses = useAllHostStatus();
  const offKey = allStatuses.filter(s => s.phase === 'off').map(s => s.host).sort().join(',');
  const requestKey = JSON.stringify([activePath, hostFilter, hostsKey, offKey]);
  const byHost = snapshot.key === requestKey ? snapshot.byHost : EMPTY_HOSTS;

  const clearPollTimers = () => {
    for (const t of pollTimersRef.current) clearTimeout(t);
    pollTimersRef.current.clear();
  };

  // The store's view of a host, minus a failure the user already retried away.
  const statusFor = useCallback((host: string) => {
    const status = getHostStatus(host);
    return isRetriedFailure(status, retrySuppressRef.current.get(host)) ? undefined : status;
  }, []);

  useEffect(() => {
    // Invalidate any in-flight batch immediately — even before deciding to fetch.
    const epoch = ++epochRef.current;
    clearPollTimers();
    batchRef.current = null;

    // '' = browse mode (nothing path-like typed). A bare '/' IS a path: it
    // must list the root — the old `length < 2` guard made "/" list nothing.
    if (!activePath) {
      connectingRef.current.clear();
      setSnapshot({ key: requestKey, byHost: EMPTY_HOSTS });
      return;
    }

    const off = new Set(offKey ? offKey.split(',') : []);
    const targets: (string | null)[] = (hostFilter === 'all'
      ? [null, ...configuredHosts.map(h => h.alias)]
      : [hostFilter === '__local__' ? null : hostFilter]).filter(t => t === null || !off.has(t));
    erroredRef.current.clear();
    if (targets.length === 0) {
      connectingRef.current.clear();
      setSnapshot({ key: requestKey, byHost: EMPTY_HOSTS });
      return;
    }
    const targetKeys = new Set(targets.map(t => t ?? '__local__'));
    // A host that left the target set is no longer being watched.
    for (const key of connectingRef.current.keys()) {
      if (!targetKeys.has(key)) connectingRef.current.delete(key);
    }

    // Seed all targets as loading NOW (not after the debounce), keeping a known
    // connect phase visible: an empty snapshot for even 150ms swaps the host's
    // "Installing the daemon…" row for the generic spinner on every keystroke.
    setSnapshot(() => {
      const next = new Map<string, HostLiveState>();
      for (const key of targetKeys) {
        const track = connectingRef.current.get(key);
        next.set(key, track?.pending ? { ...LOADING, pending: track.pending } : LOADING);
      }
      return { key: requestKey, byHost: next };
    });

    // A listing the typed path left behind is cancelled, not only dropped: the page sends one
    // read of a URL at a time (api/same-read-turn.ts), so typing back to a path would wait
    // behind its own abandoned read until that timed out.
    const abandon = new AbortController();
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      if (epoch !== epochRef.current) return;

      const update = (key: string, state: HostLiveState) => {
        if (isConnectFailureState(state)) {
          if (!erroredRef.current.has(key)) erroredRef.current.set(key, watchFrom(getHostStatus(key)));
        } else erroredRef.current.delete(key);
        setSnapshot(prev => {
          const next = new Map(prev.key === requestKey ? prev.byHost : EMPTY_HOSTS);
          next.set(key, state);
          return { key: requestKey, byHost: next };
        });
      };

      const fetchHost = (target: string | null) => {
        const key = target ?? '__local__';
        const track = connectingRef.current.get(key);
        // Follow-up polls ask the server for a short wait; see PENDING_POLL_WAIT_MS.
        const waitMs = track ? PENDING_POLL_WAIT_MS : undefined;
        // The store's status when this read leaves: a later one landed while the read was in flight.
        const heldAtSend = target ? waitStartOf(getHostStatus(key)) : undefined;
        listDirsCached(activePath, target, { waitMs, signal: abandon.signal })
          .then(listing => {
            if (epoch !== epochRef.current) return; // stale response — drop
            if (listing.hostError) {
              connectingRef.current.delete(key);
              update(key, { status: 'error', parent: '', exists: true, dirs: [], hostError: listing.hostError });
              return;
            }
            if (listing.pending) {
              const startedAt = connectingRef.current.get(key)?.startedAt ?? Date.now();
              // Give up by the SERVER's attempt clock when the host reports one (a laptop
              // that slept, or a skewed clock, must not give up at once); the browser's
              // own clock only for a server that sends no status.
              const status = target ? getHostStatus(target) : undefined;
              const gaveUp = status?.attemptStartedAt !== undefined || status?.reconnectSince !== undefined
                ? connectGaveUp(status, serverNow())
                : Date.now() - startedAt > PENDING_POLL_MAX_MS;
              if (gaveUp) {
                connectingRef.current.delete(key);
                update(key, {
                  status: 'error', parent: '', exists: true, dirs: [], giveUp: true,
                  hostError: { message: 'Still connecting after several minutes', kind: 'timeout', hint: GIVE_UP_HINT },
                });
                return;
              }
              const prev = connectingRef.current.get(key);
              // The wait begins at the read that opened it: a status from before is the one the
              // server just answered past, and the poll stays the judge of it.
              const since = prev ? prev.since : heldAtSend;
              connectingRef.current.set(key, { startedAt, pending: listing.pending, since });
              // A new wait: a phase acted on in an earlier wait is not this one's.
              if (!prev) actedPhaseRef.current.delete(key);
              // A frame the picker could not act on is acted on now: one that landed while this
              // read was in flight (there was no wait yet), or in a new prefix's debounce (no batch).
              const stored = target ? statusFor(key) : undefined;
              const reaction = waitReaction(actedPhaseRef.current, key, stored, since);
              if (reaction === 'failed') {
                connectingRef.current.delete(key);
                update(key, mergeHostStateWithStatus(LOADING, stored));
                return;
              }
              update(key, { ...LOADING, pending: listing.pending });
              if (reaction === 'relist') { fetchHost(target); return; }
              const t = setTimeout(() => {
                pollTimersRef.current.delete(t);
                if (epoch !== epochRef.current) return;
                // The push already resolved this host (connected → re-listed,
                // failed → card shown) and dropped its track: no poll needed.
                if (!connectingRef.current.has(key)) return;
                fetchHost(target);
              }, decidePollDelay(wsClient.state === 'connected', hasSeenHostStatusPush() && !!statusFor(key)));
              pollTimersRef.current.add(t);
              return;
            }
            connectingRef.current.delete(key);
            update(key, {
              status: 'done', parent: listing.parent, exists: listing.exists, dirs: listing.dirs,
              ...(listing.incomplete ? { incomplete: listing.incomplete } : {}),
            });
          })
          .catch(err => {
            if (epoch !== epochRef.current || abandon.signal.aborted) return;
            connectingRef.current.delete(key);
            update(key, {
              status: 'error', parent: '', exists: true, dirs: [],
              error: err instanceof Error ? err.message : String(err),
            });
          });
      };

      batchRef.current = { epoch, targets, fetchHost, markLoading: (key) => update(key, LOADING), update };
      for (const target of targets) fetchHost(target);
    }, DEBOUNCE_MS);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      clearPollTimers();
      abandon.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath, hostFilter, hostsKey, offKey]);

  // React to the pushed host status. Two transitions matter, and both are things
  // the poll could only discover a gap later:
  //   connected → list this host NOW (waiting for the next poll would leave the
  //     spinner up for another 1.5s after the connect finished, or 5s with the
  //     lazy WS cadence);
  //   failed → show the failure card immediately and stop polling a dead host.
  useEffect(() => {
    const onStore = () => {
      // A host shown as failed or given up that has since come back (not connected,
      // then connected): list it again, so the card goes away and the folders
      // appear without a click. Once per transition, never per frame.
      for (const [key, watch] of Array.from(erroredRef.current)) {
        const status = statusFor(key);
        const batch = batchRef.current;
        const target = key === '__local__' ? null : key;
        if (!batch || batch.epoch !== epochRef.current || !batch.targets.includes(target)) continue;
        // (Asked first: a missing frame is a down frame, and arms the watch.)
        if (!shouldRelistAfterError(watch, status) || !status) continue;
        erroredRef.current.delete(key);
        actedPhaseRef.current.set(key, status.phase);
        batch.markLoading(key);
        batch.fetchHost(target);
      }
      for (const key of Array.from(connectingRef.current.keys())) {
        const batch = batchRef.current;
        const target = key === '__local__' ? null : key;
        // No batch to act through (a new prefix's debounce): the frame stays unacted, and the new
        // read's `pending` answer acts on it.
        if (!batch || batch.epoch !== epochRef.current || !batch.targets.includes(target)) continue;
        const status = statusFor(key);
        const reaction = waitReaction(actedPhaseRef.current, key, status, connectingRef.current.get(key)?.since);
        if (reaction === 'relist') batch.fetchHost(target);
        else if (reaction === 'failed') {
          connectingRef.current.delete(key);
          batch.update(key, mergeHostStateWithStatus(LOADING, status));
        }
      }
    };
    const offStore = subscribeHostStatus(onStore);
    // A frame newer than a retried failure lifts it, and is acted on like any change.
    const offFrame = onHostFrame((host) => {
      const held = retrySuppressRef.current.get(host);
      const status = getHostStatus(host);
      if (held === undefined || !status || status.at <= held) return;
      retrySuppressRef.current.delete(host);
      setLiftedRetries((n) => n + 1);
      onStore();
    });
    return () => { offStore(); offFrame(); };
  }, [statusFor]);

  const retryHost = useCallback((hostKey: string, opts?: { heldAt: number | undefined }) => {
    const batch = batchRef.current;
    if (!batch || batch.epoch !== epochRef.current) return;
    const target = hostKey === '__local__' ? null : hostKey;
    if (!batch.targets.includes(target)) return;
    // A retry is a fresh connect attempt: restart that host's give-up clock, forget
    // the phase we last acted on so the reconnect's transitions count again, and
    // stop trusting the failure snapshot we currently hold (it describes the attempt
    // the user just replaced).
    connectingRef.current.delete(hostKey);
    actedPhaseRef.current.delete(hostKey);
    // A Retry that connects first and lists after names the failure it replaced: the connect's
    // own answer (a dial that failed again before the request answered) is new, and shows.
    const heldAt = opts ? opts.heldAt : getHostStatus(hostKey)?.at;
    if (heldAt !== undefined) retrySuppressRef.current.set(hostKey, heldAt);
    else retrySuppressRef.current.delete(hostKey);
    batch.markLoading(hostKey);
    batch.fetchHost(target);
  }, []);

  // Re-render on any status push (allStatuses above), then fold the store over
  // the listing snapshot: the phase sentence of a waiting host comes from the
  // push, and a host the store knows has failed shows its card even before its
  // own request answers.
  const mergedByHost = useMemo(
    () => mergeHostStatesWithStore(byHost, statusFor),
    // allStatuses is the store's change token — the getter it feeds is imperative.
    // liftedRetries: a newer frame lifted a retried failure.
    [byHost, allStatuses, statusFor, liftedRetries],
  );

  let anyLoading = !!activePath && snapshot.key !== requestKey;
  for (const state of mergedByHost.values()) {
    if (state.status === 'loading') { anyLoading = true; break; }
  }
  return { byHost: mergedByHost, anyLoading, retryHost };
}
