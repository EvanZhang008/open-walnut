/**
 * How the pushed host-status store folds into the picker's per-host listing state.
 *
 * The listing state answers "do I have directories for this host"; the store
 * answers "is the host even up, and where in the connect chain". They are two
 * different clocks on the same host, so the rules here are about which one may
 * speak: the store may TURN a waiting host into a failure (its push beats the
 * next poll by seconds), and it may enrich the phase text of a wait, but it may
 * never erase directories that were actually listed.
 */
import type { HostStatus } from '@/api/hosts';
import type { DirListingPending } from '@/api/sessions';
import { activeStepLabel, isHostConnecting, isHostFailed } from '@/utils/host-connect';
import {
  hostFailureHeadline, hostProblemOf, isConnectingPhaseWire, listingProblemOf,
  type HostProblem, type HostReadinessProblemInput, shownFailureSummary } from '@open-walnut/host-problem';
import { PICKER_GIVE_UP_MS } from '@/hooks/host-clock-moments';
import type { HostLiveState } from './useLiveDirs';

/** Poll gap while a host answers `pending` and its status is being pushed. */
export const PENDING_POLL_WS_MS = 5000;
/** Poll gap when the push cannot be relied on — the poll is the only signal left. */
export const PENDING_POLL_NO_WS_MS = 1500;

/**
 * How long to wait before re-asking a pending host.
 *
 * Lazy only when BOTH things are true: the socket is up, and pushes are actually
 * arriving (a host:status frame has been seen on this socket, and this host has a
 * status). An open socket alone is not evidence — a server without the status
 * endpoint, a host missing from it, or a cloud replica (which answers the GET but
 * has no phase machine to push from) all leave the poll as the only mechanism,
 * and slowing it down there would make the wait feel worse than before this
 * feature existed.
 */
export function decidePollDelay(wsConnected: boolean, hasPushedStatus: boolean): number {
  return wsConnected && hasPushedStatus ? PENDING_POLL_WS_MS : PENDING_POLL_NO_WS_MS;
}

/** What the picker does for a host it waits on, given the store's status: list it now, show its failure, or nothing. */
export type WaitReaction = 'relist' | 'failed' | null;

/** Where a wait begins: the status the store held when the read that began it was sent. */
export interface WaitStart { at: number; phase: string }

export function waitStartOf(status: HostStatus | undefined): WaitStart | undefined {
  return status ? { at: status.at, phase: status.phase } : undefined;
}

/**
 * The one rule for a host the picker waits on, read on each status frame AND when the host's
 * own read answers `pending`. The second matters because a frame can land while that read is
 * still in flight, when there is no wait yet to act on: the server's wait can end a moment
 * before the connect does, so its `pending` answer reaches the page after the `connected`
 * frame. Only a status later than the wait's start counts (`since`): an older one, a failure
 * the store still holds from before, say, is what the server just answered past, and the poll
 * stays its judge. (The same millisecond with another phase is later: the store takes a frame
 * whose `at` equals the one it holds.) Acts once per phase (`acted` is updated in place), so a
 * repeated frame, or a server that answers `pending` again, never re-lists twice.
 */
export function waitReaction(
  acted: Map<string, string>, key: string, status: HostStatus | undefined, since?: WaitStart,
): WaitReaction {
  if (!status) return null;
  if (since && (status.at < since.at || (status.at === since.at && status.phase === since.phase))) return null;
  if (acted.get(key) === status.phase) return null;
  acted.set(key, status.phase);
  if (status.connected) return 'relist';
  return isHostFailed(status) ? 'failed' : null;
}

/**
 * Is this stored status the very failure the user already answered with Retry?
 *
 * A retry starts a fresh connect, but the store keeps the old failed snapshot until
 * the server pushes the new attempt. Without this the card the user just dismissed
 * re-appears immediately, and against a server too old to push `host:status` it
 * would never clear at all.
 *
 * `suppressedAt` is the `at` of the snapshot held AT retry time, so both sides of
 * the comparison are the server's own clock — never the browser's.
 */
export function isRetriedFailure(status: HostStatus | undefined, suppressedAt: number | undefined): boolean {
  if (!status || suppressedAt === undefined) return false;
  return isHostFailed(status) && status.at <= suppressedAt;
}

const DEFAULT_FAIL_HINT = 'Check this host in Settings › Remote hosts, then retry.';

/** Fold one host's pushed status into its listing state. */
export function mergeHostStateWithStatus(
  state: HostLiveState,
  status: HostStatus | undefined,
): HostLiveState {
  if (!status) return state;
  // Directories that were really listed are never withdrawn by a status push:
  // stale rows beat an empty panel, and the user's next keystroke re-lists anyway.
  if (state.status === 'done') return state;

  if (isHostFailed(status)) {
    // The listing's own hostError is the most specific text (it came from the
    // request the user made), so it wins on message/kind; the store fills the
    // gaps, which is how a bare transport error gets a usable hint.
    const message = shownFailureSummary(state.hostError?.message || status.error) || 'Could not connect';
    const kind = state.hostError?.kind || status.kind || 'connect-failed';
    const hint = state.hostError?.hint || status.hint || DEFAULT_FAIL_HINT;
    if (state.status === 'error' && state.hostError
      && state.hostError.message === message && state.hostError.kind === kind && state.hostError.hint === hint) {
      return state;
    }
    return {
      status: 'error', parent: '', exists: true, dirs: [],
      error: state.error,
      hostError: { message, kind, hint },
    };
  }

  if (state.status === 'loading' && isHostConnecting(status)) {
    const label = status.phaseLabel || `${activeStepLabel(status)}…`;
    // Compare on phase+label only: elapsedMs changes constantly and the step row
    // ticks its own clock from the store, so folding it in here would hand the
    // picker a new object (and a re-render) on every push.
    if (state.pending?.phase === status.phase && state.pending.label === label) return state;
    return { ...state, pending: { phase: status.phase, label, elapsedMs: status.phaseElapsedMs } };
  }

  return state;
}

/**
 * Fold the store over every host in a listing snapshot, preserving identity when
 * nothing changed (the picker re-derives candidates from this map).
 */
export function mergeHostStatesWithStore(
  byHost: Map<string, HostLiveState>,
  getStatus: (host: string) => HostStatus | undefined,
): Map<string, HostLiveState> {
  let changed = false;
  const next = new Map<string, HostLiveState>();
  for (const [key, state] of byHost) {
    // '__local__' has no SSH connect chain — nothing to merge.
    const merged = key === '__local__' ? state : mergeHostStateWithStatus(state, getStatus(key));
    if (merged !== state) changed = true;
    next.set(key, merged);
  }
  return changed ? next : byHost;
}

// ── The note at the top of the list (spec 4.2) ───────────────────────────

/** Give up waiting on a connect after this long, measured on the SERVER clock (one of the store's clock moments). */
export { PICKER_GIVE_UP_MS };
export const GIVE_UP_HINT = 'The host has not finished connecting. Check the server log for this host, then retry.';

type ConnectProblem = Extract<HostProblem, { type: 'connect' }>;
type ListingProblem = Extract<HostProblem, { type: 'listing' }>;

export type PickerNote =
  | { type: 'off' }
  | { type: 'readiness'; problem: HostReadinessProblemInput }
  | { type: 'connect'; problem: ConnectProblem }
  | { type: 'listing'; problem: ListingProblem }
  | { type: 'connecting'; lastHeadline?: string; lastHint?: string; pending?: DirListingPending }
  /** Added, not connected, nothing failed and nothing dialling: the note offers Connect. */
  | { type: 'idle' }
  | { type: 'giveup'; headline: string; hint: string };

/** A connect failure the listing reported itself (an older server, or before any push). */
function connectFromListing(state: HostLiveState, host: string, label: string): ConnectProblem {
  const kind = state.hostError?.kind || 'unknown';
  return {
    type: 'connect', kind, headline: hostFailureHeadline(kind, label),
    hint: state.hostError?.hint ?? '', summary: shownFailureSummary(state.hostError?.message ?? state.error),
    retryable: state.hostError?.retryable !== false, dismissKey: `${host}|connect`,
  };
}

/** Did this connect attempt run past the give-up line? Server times only (attemptStartedAt vs serverNow). */
export function connectGaveUp(status: HostStatus | undefined, now: number): boolean {
  if (!status || status.connected || !isConnectingPhaseWire(status.phase)) return false;
  const started = status.phase === 'reconnecting' ? (status.reconnectSince ?? status.attemptStartedAt) : status.attemptStartedAt;
  return typeof started === 'number' && now - started >= PICKER_GIVE_UP_MS;
}

/**
 * What the note above the list says for ONE host, or null (healthy, or not
 * this host's business). `now` is the server clock (useHostStatus serverNow()).
 * Order: off > listing > give-up > the shared HostProblem > still connecting.
 */
export function pickerNoteOf(input: {
  host: string; label: string; status: HostStatus | undefined; live?: HostLiveState; path?: string; now: number;
}): PickerNote | null {
  const { host, label, status, live, path, now } = input;
  if (status?.phase === 'off' || live?.hostError?.kind === 'ephemeral') return { type: 'off' };
  if (live?.status === 'error' && live.hostError?.kind === 'listing') {
    const problem = listingProblemOf(live.hostError, label, path);
    if (problem?.type === 'listing') return { type: 'listing', problem };
  }
  if (connectGaveUp(status, now) || (live?.giveUp && !status?.connected)) {
    return { type: 'giveup', headline: hostFailureHeadline(undefined, label, { giveUp: true }), hint: GIVE_UP_HINT };
  }
  const p = hostProblemOf(status);
  if (p?.type === 'connect') return { type: 'connect', problem: p };
  if (p?.type === 'reconnecting') {
    return { type: 'connecting', ...(p.headline ? { lastHeadline: p.headline, lastHint: p.hint } : {}), pending: live?.pending };
  }
  if (p?.type === 'readiness') return { type: 'readiness', problem: p.problem };
  if (status && !status.connected && isConnectingPhaseWire(status.phase)) return { type: 'connecting', pending: live?.pending };
  if (live?.status === 'error') return { type: 'connect', problem: connectFromListing(live, host, label) };
  if (live?.status === 'loading' && live.pending) return { type: 'connecting', pending: live.pending };
  // 2026-11-11, the user: a host that is not connected "should always show" with a way to connect.
  if (status && !status.connected && status.phase === 'idle' && !isHostFailed(status) && live?.status !== 'loading') return { type: 'idle' };
  return null;
}
