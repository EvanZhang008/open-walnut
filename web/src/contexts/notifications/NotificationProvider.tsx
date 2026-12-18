/**
 * NotificationProvider — the single source of truth for toasts + the durable feed.
 *
 * Consolidates what used to be 6 independent toast/notification implementations.
 * It owns:
 *   - a unified toast stack (top-right), with per-kind auto-dismiss, gated by the
 *     SHOULD_TOAST policy (routine automation goes to the feed only)
 *   - dedup by dedupKey (replaces PermissionToast's seenRequestIds ref)
 *   - the persistent feed + unread count (loaded from /api/notifications, then
 *     appended to live via the same WS events)
 *   - browser Notifications when the tab is hidden (permission + reminder)
 *   - quiet mode: while the server holds quiet, nothing but a permission ask
 *     (or an ephemeral feedback toast) toasts, chimes or raises a browser
 *     notification (quiet-model.ts). The feed and badge keep counting: quiet
 *     silences interruptions, it never loses them.
 *
 * Sources reach it two ways:
 *   - WS events subscribed here (cron, permission, audio-error)
 *   - the imperative notify() returned by useNotifications() (sort hints, and the
 *     OperationErrorBridge that mirrors TasksContext.operationError)
 */

import {
  useContext, useState, useRef, useCallback, useEffect, useMemo,
  type ReactNode,
} from 'react';
import { useEvent } from '@/hooks/useWebSocket';
import {
  getPermissionRequest, resolvedStatusOf, seedPermissionRequest, settlePermissionRequest, usePermissionRequestsVersion, wasAnsweredFromToast,
} from '@/stores/permission-request-store';
import { withSettledAsks } from './settled-asks';
import { log } from '@/utils/log';
import { stripEntityRefsToText, extractFirstRefIds } from '@/utils/markdown';
import {
  type Notification, type NotificationInput,
  TOAST_DURATION_MS, toastLifetimeMs, IS_PERSISTENT, MAX_FEED_BODY_CHARS, SHOULD_TOAST,
} from './types';
import { attentionBadgeCount, actionOf, mergeLoadedFeed } from './notification-model';
import { wireActionsOf } from './notification-actions';
import { useQuietState } from './quiet';
import { quietAllowsToast, reminderSoundMuted, type QuietState } from './quiet-model';
import { useTaskStoreActions } from '../TasksContext';
import { postSystemNotice } from './system-notice';
import { firstToastUntilHealed, healedOnce } from './toast-once';
import { armChime, playChime } from '@/utils/chime';
// The context lives in a module of its own, so a component can read it without this provider.
import { NotificationActionsContext, NotificationContext, type NotificationActions } from './notification-context';
import { pendingAt, useApprovals, type ApprovalsState } from '@/components/approvals/approvals-store';
import { randomId } from '@/utils/random-id';
import { operationErrorWords } from '@/utils/operation-error-words';
import { audienceOf } from '@open-walnut/notice-audience';

export interface NotificationContextValue {
  /** Current top-right toast stack. */
  toasts: Notification[];
  /** Durable feed (persistent notifications), newest-last: only what the person needs
   *  (audience.ts). Walnut's own errors are in `healthFeed`. */
  feed: Notification[];
  /** The errors that are Walnut's to fix, for Settings > Walnut Health only: never toasted,
   *  never in the bell. Same store, same lifecycle (recovery, expiry) as the feed. */
  healthFeed: Notification[];
  /**
   * true once the initial GET /api/notifications merge has finished — success OR
   * failure. Consumers that make a ONE-TIME decision from the feed (the panel
   * choosing its landing section on open) need to know the feed is merely empty
   * so far vs. actually empty, otherwise a slow GET lands them on the wrong tab.
   */
  loaded: boolean;
  /** Count of unread feed entries (drives the panel's open-marks-read sweep). */
  unreadCount: number;
  /** What the bell badge shows: pending asks + unread letters — never errors.
   *  See attentionBadgeCount in notification-model.ts. */
  attentionCount: number;
  /** Push a notification from any source. Returns the resolved id (or null if deduped away). */
  notify: (input: NotificationInput) => void;
  /** Dismiss one toast (does not remove it from the feed). */
  dismissToast: (id: string) => void;
  /**
   * Cancel a toast's auto-dismiss timer — the toast then stays until the user
   * closes it (or the surface dismisses it itself, e.g. an answered permission's
   * 1.5s settle).
   *
   * Exists because the permission toast is now a real FORM: the 15s lifetime that
   * is right for "read this and move on" yanks the input out from under someone
   * mid-typing. The timer lives here (one map, cleared on unmount), so the toast
   * asks the owner to cancel it rather than racing it with a local hack.
   * Idempotent — a toast calls it on every interaction and only the first does work.
   */
  pinToast: (id: string) => void;
  /** Mark all feed entries read (server + local). Letters are exempt. */
  markAllRead: () => void;
  /**
   * Flip the read flag of specific feed entries LOCALLY only, addressed by
   * dedupKey. For letters: the letter store owns their read state on the server
   * (POST /api/v1/human-inbox/:id/read), so the envelope in the feed just has to
   * follow along for the bell badge without waiting for a WS round-trip.
   */
  markLocalRead: (dedupKeys: string[], read: boolean) => void;
  /**
   * Remove feed entries (server + local), addressed by dedupKey — NOT
   * Notification.id (live WS entries carry a frontend-local id the server has
   * never seen). No argument = clear the whole feed; an explicitly empty array
   * is a no-op.
   */
  dismissFeed: (dedupKeys?: string[]) => void;
  /** Mark specific entries read (server + local), by dedupKey. A reminder whose
   *  button the human just pressed has been dealt with. */
  markReadByKey: (dedupKeys: string[]) => void;
  /** Quiet mode as the server reports it (NOT_QUIET until loaded). */
  quiet: QuietState;
}


/** Min gap between toasts for the SAME agent-error message. Wider than the cron
 *  interval (30min) so a persistent failure toasts about twice an hour, not 36x. */
const AGENT_ERROR_TOAST_THROTTLE_MS = 10 * 60 * 1000;

/** Min gap between toasts sharing one causeKey (see notify()). */
const CAUSE_TOAST_THROTTLE_MS = 5 * 60 * 1000;

/** Server feed record shape from GET /api/notifications (and the WS twins).
 *  Everything below `resolved` is server enrichment — absent on records written
 *  before that half deployed, so every reader treats it as optional.
 *  Exported so the browser spec seeds fixtures against THIS type instead of
 *  re-declaring a copy that can silently drift from the wire shape. */
export interface FeedRecord {
  id: string;
  kind: Notification['kind'];
  severity: Notification['severity'];
  title: string;
  body?: string;
  timestamp: number;
  read: boolean;
  dedupKey: string;
  sessionId?: string;
  taskId?: string;
  resolved?: 'allowed' | 'denied' | 'expired' | 'recovered';
  recoveryKey?: string;
  /** the root cause this error shares with other conditions (`host:<alias>`). */
  causeKey?: string;
  /** humanizer output: the family the Errors rail groups by. */
  category?: string;
  /** humanizer output: the raw technical line, behind the card's Details toggle. */
  detail?: string;
  requestId?: string;
  toolName?: string;
  input?: Record<string, unknown>;
  reason?: string;
  acpOptions?: Notification['acpOptions'];
  host?: string;
  sessionTitle?: string;
  project?: string;
  count?: number;
  lastTimestamp?: number;
  occurrences?: number;
  /** operation-error only — why the person must see it (audience.ts). */
  needsYou?: string;
  /** kind 'letter' only — which letter the envelope points at. */
  letterId?: string;
  /** operation-error only — the repair session "Ask AI to fix" started. */
  fix?: { taskId: string; sessionId?: string; startedAt: number };
  /** operation-error only — the producer's own button ("Sign in" → the plugin's
   *  Settings row). Wins over the default "Go to Session" link. */
  action?: { label: string; to: string };
  /** The record's buttons (plugin reminders). Unknown shapes are dropped by wireActionsOf. */
  actions?: unknown;
}

/** Copy the enrichment fields off a wire record, omitting absent ones so a
 *  spread never overwrites a present value with undefined. */
function enrichmentOf(r: FeedRecord): Partial<Notification> {
  return {
    ...(r.requestId ? { requestId: r.requestId } : {}),
    ...(r.toolName ? { toolName: r.toolName } : {}),
    ...(r.input ? { input: r.input } : {}),
    ...(r.reason ? { reason: r.reason } : {}),
    ...(r.acpOptions ? { acpOptions: r.acpOptions } : {}),
    ...(r.recoveryKey ? { recoveryKey: r.recoveryKey } : {}),
    ...(r.causeKey ? { causeKey: r.causeKey } : {}),
    ...(r.category ? { category: r.category } : {}),
    ...(r.detail ? { detail: r.detail } : {}),
    ...(r.host ? { host: r.host } : {}),
    ...(r.sessionTitle ? { sessionTitle: r.sessionTitle } : {}),
    ...(r.project ? { project: r.project } : {}),
    ...(r.letterId ? { letterId: r.letterId } : {}),
    ...(r.fix ? { fix: r.fix } : {}),
    ...(typeof r.count === 'number' ? { count: r.count } : {}),
    ...(typeof r.lastTimestamp === 'number' ? { lastTimestamp: r.lastTimestamp } : {}),
    ...(typeof r.occurrences === 'number' ? { occurrences: r.occurrences } : {}),
    ...(r.needsYou ? { needsYou: r.needsYou } : {}),
    ...(wireActionsOf(r.actions).length > 0 ? { actions: wireActionsOf(r.actions) } : {}),
  };
}

export function NotificationProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Notification[]>([]);
  // Every record the store holds, the person's and Walnut Health's: one list, so a record whose
  // audience changes between occurrences moves between the two views and never doubles.
  const [allFeed, setFeed] = useState<Notification[]>([]);
  const feed = useMemo(() => allFeed.filter(n => audienceOf(n) === 'user'), [allFeed]);
  const healthFeed = useMemo(() => allFeed.filter(n => audienceOf(n) === 'health'), [allFeed]);
  const [loaded, setLoaded] = useState(false);
  // Read through a ref inside notify(): depending on it would rebuild notify (and
  // the whole context value) on every quiet change.
  const quiet = useQuietState();
  const quietRef = useRef(quiet);
  quietRef.current = quiet;
  // The task rows, for a quiet hold that lets one task through (a focus block on it).
  const taskStore = useTaskStoreActions();
  const taskStoreRef = useRef(taskStore);
  taskStoreRef.current = taskStore;

  // Latest feed, for callbacks that need a SNAPSHOT rather than a dependency.
  // dismissFeed's clear-all path is the only such reader: depending on `feed`
  // rebuilt the callback (and so the whole context value) on every notification,
  // re-rendering every consumer of useNotifications.
  // The person's feed only: "Clear all" in the bell must not wipe Walnut Health.
  const feedRef = useRef<Notification[]>(feed);
  useEffect(() => { feedRef.current = feed; }, [feed]);
  const allFeedRef = useRef<Notification[]>(allFeed);
  useEffect(() => { allFeedRef.current = allFeed; }, [allFeed]);

  // dedupKeys we've already surfaced as toasts this session — mirrors the old
  // per-component dedup but unified. Feed dedup is keyed separately (below) so a
  // toast that already auto-dismissed doesn't block its feed entry from loading.
  const toastDedup = useRef(new Set<string>());
  /** agent:error → last toast time per dedupKey (see AGENT_ERROR_TOAST_THROTTLE_MS). */
  const errorToastAt = useRef(new Map<string, number>());
  /** causeKey → last toast time (see the same-cause suppression in notify()). */
  const causeToastAt = useRef(new Map<string, number>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // dedupKeys the user dismissed this session — a slow initial GET resolving
  // after a dismiss must not resurrect the entry via the merge below.
  const dismissedKeys = useRef(new Set<string>());

  // Removing a toast must ALSO drop its dedupKey, otherwise the key is stuck in
  // toastDedup forever this session — a manually-closed sort hint would never show
  // again, and resolved permissions would accumulate keys unbounded. Every removal
  // path (manual close, resolved, auto-dismiss) funnels through these two helpers.
  const dismissToast = useCallback((id: string) => {
    setToasts(prev => {
      const target = prev.find(t => t.id === id);
      if (target) toastDedup.current.delete(target.dedupKey);
      return prev.filter(t => t.id !== id);
    });
    const timer = timers.current.get(id);
    if (timer) { clearTimeout(timer); timers.current.delete(id); }
  }, []);

  // Stop the clock on a toast the user is working in. Deliberately does NOT
  // release the dedupKey (the toast is still up, so re-toasting the same key
  // would stack a duplicate on top of the form being filled in) — the key is
  // freed by whichever removal path eventually runs.
  const pinToast = useCallback((id: string) => {
    const timer = timers.current.get(id);
    if (!timer) return;
    clearTimeout(timer);
    timers.current.delete(id);
  }, []);

  /** Remove any live toast matching a dedupKey (e.g. permission resolved). */
  const dismissToastByDedup = useCallback((dedupKey: string) => {
    toastDedup.current.delete(dedupKey);
    setToasts(prev => {
      for (const t of prev) {
        if (t.dedupKey === dedupKey) {
          const timer = timers.current.get(t.id);
          if (timer) { clearTimeout(timer); timers.current.delete(t.id); }
        }
      }
      return prev.filter(t => t.dedupKey !== dedupKey);
    });
  }, []);

  const notify = useCallback((raw: NotificationInput) => {
    // An error card the web app raises itself answers the person's own action (every such call
    // site is listed in tests/web/notice-single-exit.test.ts), and says what happened in words:
    // a server's raw internals (a JSON body, a stack, a lock's path) stay in the log
    // (operation-error-words.ts). One place for every such card.
    const ownError = raw.kind === 'operation-error' && !raw.fromServer;
    const input = ownError
      ? { ...raw, needsYou: raw.needsYou ?? 'own-action', ...(raw.body ? { body: operationErrorWords(raw.body) } : {}) }
      : raw;
    const persistent = input.persistent ?? IS_PERSISTENT[input.kind];
    // Toast policy: only what needs a human NOW interrupts (permissions, hard
    // errors, hooks, the two ephemeral kinds). Routine automation — a cron run,
    // a new skill — lands in the feed + bell badge with no toast. An error that is
    // Walnut's to fix never toasts: it goes to Walnut Health (audience.ts).
    let shouldToast = SHOULD_TOAST(input);

    // Same-cause suppression: one outage fans out into several DISTINCT cards
    // (a task's session start, a route 5xx, a delivery failure), each with its
    // own dedupKey — so toast-level dedup never catches them and the user got a
    // stack of toasts for one interruption. The causeKey is what says "same
    // interruption", so only the first card of a cause toasts per window. The
    // feed still gets every card.
    const causeKey = input.kind === 'operation-error' ? input.causeKey : undefined;
    if (causeKey && Date.now() - (causeToastAt.current.get(causeKey) ?? 0) < CAUSE_TOAST_THROTTLE_MS) {
      shouldToast = false;
    }
    // Quiet mode demotes every toast to feed-only, except a permission ask while
    // the holds allow them (an agent is blocked on it), and one about a task inside
    // every hold's scope (a focus). This window looks the task up in its own store:
    // a subtask whose parent it has not loaded reads as outside, so its toast waits
    // while the server's push (which reads every task) may go through.
    const quietAllows = quietAllowsToast(quietRef.current, input.kind, Date.now(), {
      taskId: input.taskId,
      lookup: (id) => taskStoreRef.current?.get(id) ?? undefined,
    });
    if (!quietAllows) shouldToast = false;

    // Once per problem until it heals (toast-once.ts): the server's error reported again
    // toasts nothing more; the person's own click is not held to it.
    if (shouldToast && input.kind === 'operation-error' && input.fromServer && !firstToastUntilHealed(input.dedupKey)) {
      shouldToast = false;
    }

    // Toast-level dedup: don't re-show the same dedupKey while it's live. Only
    // toastable inputs consult/claim the key — a feed-only entry has no toast
    // lifetime to release it, so claiming it would wedge the key for the session.
    if (shouldToast) {
      if (toastDedup.current.has(input.dedupKey)) return;
      toastDedup.current.add(input.dedupKey);
      // Stamped where the toast is actually committed, so a suppressed-by-dedup
      // input never starts the cause window on behalf of a toast nobody saw.
      if (causeKey) causeToastAt.current.set(causeKey, Date.now());
    }

    const id = input.id ?? `notif-${randomId()}`;
    const notification: Notification = {
      ...input,
      id,
      persistent,
      timestamp: input.timestamp ?? Date.now(),
      read: false,
    };

    if (shouldToast) setToasts(prev => [...prev, notification]);
    // Once per COMMITTED reminder toast: never for a feed-only entry, a deduped
    // repeat, or an update (those never reach this line with shouldToast set).
    if (shouldToast && input.kind === 'reminder' && !reminderSoundMuted()) playChime('reminder');

    // Append persistent notifications to the local feed. Note the asymmetry:
    // cron/permission/server-side operation-error (the log.error bridge) are
    // ALSO persisted server-side, so they reload from GET /api/notifications
    // after a refresh; frontend-born operation-error (OperationErrorBridge, a
    // transient 409 with no backend write) shows in the feed this session but
    // is gone on refresh. Both render identically — intentional, not a bug.
    if (persistent) {
      // A fresh live event supersedes a prior dismissal of the same key (e.g.
      // the CLI's 60s permission re-ask after the user dismissed the entry) —
      // drop the guard so the initial-GET merge can't swallow the re-added entry.
      dismissedKeys.current.delete(notification.dedupKey);
      setFeed(prev => (prev.some(f => f.dedupKey === notification.dedupKey) ? prev : [...prev, notification]));
    }

    // Auto-dismiss the toast after the per-kind lifetime. dismissToast drops the
    // dedupKey too, so the same key (e.g. a new sort change) can toast again later.
    if (shouldToast && !input.ownClock && Number.isFinite(TOAST_DURATION_MS[input.kind])) {
      const duration = toastLifetimeMs(input);
      const timer = setTimeout(() => dismissToast(id), duration);
      timers.current.set(id, timer);
    }

    // A system notification while the tab is hidden (permission + reminder), through the one
    // exit for notices outside the window: quiet holds every one (system-notice.ts).
    if (input.browserNotify && typeof document !== 'undefined' && document.hidden) {
      postSystemNotice({
        title: input.title, ...(input.body ? { body: input.body } : {}), tag: input.dedupKey,
        ...(input.taskId ? { taskId: input.taskId, lookup: (id: string) => taskStoreRef.current?.get(id) ?? undefined } : {}),
      });
    }
  }, [dismissToast]);

  const markAllRead = useCallback(() => {
    // Identity-preserving: the panel re-fires this on every WS event while it is
    // open, and a blanket `prev.map(f => ({...f}))` would hand every card a new
    // object each time — a full re-render of the feed for a no-op. Already-read
    // entries keep their identity, and an all-read feed returns `prev` itself so
    // React bails out of the update entirely.
    //
    // LETTERS ARE EXEMPT (the server exempts them too): a letter is a document
    // read one at a time in the reader, so merely opening the panel must not
    // mark it read — that is how a 3am investigation report would be silently
    // "seen" and lost. Skipping them locally as well keeps the optimistic
    // update honest instead of clearing a dot the server will send back unread.
    setFeed(prev => (prev.some(f => !f.read && f.kind !== 'letter')
      ? prev.map(f => (f.read || f.kind === 'letter' ? f : { ...f, read: true }))
      : prev));
    fetch('/api/notifications/mark-read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }).catch(err => log.warn('notifications', 'mark-read failed', { error: String(err) }));
  }, []);

  const markLocalRead = useCallback((dedupKeys: string[], read: boolean) => {
    if (dedupKeys.length === 0) return;
    setFeed(prev => (prev.some(f => dedupKeys.includes(f.dedupKey) && f.read !== read)
      ? prev.map(f => (dedupKeys.includes(f.dedupKey) && f.read !== read ? { ...f, read } : f))
      : prev));
  }, []);

  // Remove feed entries locally + server-side. Addressed by dedupKey (NOT id):
  // entries appended live over WS carry a frontend-local id that differs from
  // the server record's id — dedupKey is the only cross-layer identity.
  // Optimistic: the local list drops immediately; dismissedKeys guards against
  // a slow initial GET re-adding them via the merge below.
  const dismissFeed = useCallback((dedupKeys?: string[]) => {
    // Explicitly empty array = no-op (the optimistic local filter would delete
    // nothing either) — never escalate it into a server-side clear-all.
    if (dedupKeys && dedupKeys.length === 0) return;
    // "Clear all" sends a snapshot of the currently-known keys instead of an
    // unfiltered server wipe: a notification landing between the click and the
    // server's write lock would otherwise be deleted on disk while the WS
    // handler had already surfaced it locally — a ghost entry gone on refresh.
    // Read the snapshot from feedRef, NOT from a `feed` dependency: depending on
    // the feed rebuilt this callback — and with it the whole context value — on
    // every single notification, re-rendering every useNotifications consumer.
    const keys = dedupKeys ?? feedRef.current.map(f => f.dedupKey);
    for (const k of keys) dismissedKeys.current.add(k);
    setFeed(prev => prev.filter(f => !keys.includes(f.dedupKey)));
    if (keys.length === 0) return;
    fetch('/api/notifications/dismiss', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dedupKeys: keys }),
    }).catch(err => log.warn('notifications', 'dismiss failed', { error: String(err) }));
  }, []);

  // ── Feed load (server-persisted cron/permission survive refresh). Runs again
  // on every `_ws:reconnected` (a phone back in front resyncs), so letters that
  // arrived while the socket was dead show up without a reload. ──
  const [feedEpoch, setFeedEpoch] = useState(0);
  useEvent('_ws:reconnected', () => setFeedEpoch((e) => e + 1));
  useEffect(() => {
    const ac = new AbortController();
    // What the page holds as the load begins: a card of it the server no longer has is gone there.
    const heldAtStart = new Map(allFeedRef.current.map(n => [n.dedupKey, n] as const));
    fetch('/api/notifications', { signal: ac.signal })
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((data: { feed: FeedRecord[]; unreadCount: number; offline?: boolean }) => {
        const loaded: Notification[] = (data.feed ?? []).map(r => ({
          id: r.id, kind: r.kind, severity: r.severity, title: r.title,
          body: r.body, timestamp: r.timestamp, persistent: true, read: r.read, fromServer: true,
          dedupKey: r.dedupKey, sessionId: r.sessionId, taskId: r.taskId,
          resolved: r.resolved,
          ...(actionOf(r) ? { action: actionOf(r) } : {}),
          ...enrichmentOf(r),
        }));
        // Merged with what arrived live meanwhile (mergeLoadedFeed says how).
        setFeed(prev => mergeLoadedFeed(prev, loaded, { heldAtStart, dismissed: dismissedKeys.current, offline: data.offline === true }));
        setLoaded(true);
      })
      .catch(err => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        log.warn('notifications', 'initial feed load failed', { error: String(err) });
        // Failure still ends the "waiting on the server" state: consumers that
        // defer a one-time decision until `loaded` would otherwise defer forever.
        setLoaded(true);
      });
    return () => ac.abort();
  }, [feedEpoch]);

  // ── WS source: cron notifications ──
  useEvent('cron:notification', (data) => {
    const { text, jobName, timestamp } = data as { text: string; jobName: string; timestamp: number };
    if (!jobName) return;
    // The WS payload carries the raw agent output (chat rendering needs the ref
    // pills); toast + feed are plain-text surfaces, so strip refs here and lift
    // the first session/task id out as the deep-link target — mirrors what the
    // server persists (server.ts broadcastCronNotification). Truncate to the
    // same bound the server applies on GET so the entry doesn't change shape
    // after a refresh.
    const { sessionId, taskId } = extractFirstRefIds(text ?? '');
    const body = stripEntityRefsToText(text ?? '');
    notify({
      kind: 'cron', severity: 'info', toastReason: 'out-of-sight', title: jobName,
      body: body.length > MAX_FEED_BODY_CHARS ? `${body.slice(0, MAX_FEED_BODY_CHARS)}…` : body,
      dedupKey: `cron:${jobName}:${timestamp}`,
      persistent: true,
      ...(timestamp ? { timestamp } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(taskId ? { taskId } : {}),
    });
  });

  // ── WS source: a Personal AI turn failed ──
  // Nothing subscribed to this before, so a total outage was silent on every
  // surface (2026-07-26: 18h / 36 cron runs of `403 invalid security token`, with
  // the only trace a server log line). Auth failures are the important class:
  // they mean EVERY subsequent turn fails too, not a one-off blip.
  useEvent('agent:error', (data) => {
    const { error, agentId } = (data ?? {}) as { error?: string; agentId?: string };
    if (!error) return;
    const isAuth = /security token|credential|expired|unauthor|forbidden|\b(401|403)\b|invalidclienttoken|accessdenied/i
      .test(error);
    const key = `agent-error:${agentId ?? 'general'}:${error.slice(0, 120)}`;
    // Throttle across toast lifetimes. notify()'s own dedup is released when the
    // toast auto-dismisses (6s), so a recurring failure — cron retrying every
    // 30min — would toast on every single attempt. One per key per window keeps
    // the signal without training the user to ignore it.
    // Only a failure the person can fix (the agent's credentials) is theirs. Any other turn
    // failure shows in its own chat, and the server logs it, so it lands in Walnut Health.
    if (!isAuth) return;
    const lastAt = errorToastAt.current.get(key) ?? 0;
    if (Date.now() - lastAt < AGENT_ERROR_TOAST_THROTTLE_MS) return;
    errorToastAt.current.set(key, Date.now());
    notify({
      kind: 'operation-error',
      severity: 'error',
      toastReason: 'failure',
      needsYou: 'sign-in',
      title: 'Agent auth failed — every turn will fail',
      body: error.length > MAX_FEED_BODY_CHARS ? `${error.slice(0, MAX_FEED_BODY_CHARS)}…` : error,
      // Keyed by message (not timestamp) so 36 identical 403s collapse into ONE
      // feed entry — that noise is what makes users tune notifications out.
      dedupKey: key,
      persistent: true,
      action: { label: 'Open Settings', kind: 'navigate' as const, to: '/settings#providers' },
    });
  });

  // ── WS source: maintainer-created skills (task-hook, no confirmation gate) ──
  useEvent('skill:notification', (data) => {
    const { name, title, body, timestamp } = data as {
      name?: string; title?: string; body?: string; timestamp?: number;
    };
    if (!name) return;
    notify({
      kind: 'skill', severity: 'success', toastReason: 'out-of-sight', title: title ?? `New skill: ${name}`, body,
      dedupKey: `skill:${name}:${timestamp ?? 0}`,
      persistent: true,
      ...(timestamp ? { timestamp } : {}),
    });
  });

  // ── WS source: every server-created feed record pushed live — the log.error()
  // bridge, cron/skill/hook records, AND permission requests (the server now
  // broadcasts the ENRICHED permission record here, which is why
  // `session:permission-request` is no longer handled HERE — the session stream
  // consumers still subscribe to it; the notification center just doesn't need a
  // second, thinner lane, and one lane means the toast always has the tool input
  // it needs to be answerable). The record is
  // already persisted server-side; this event just makes the bell update without
  // a refresh. Storm control lives in the server bridge (TTL + dedupKey), and the
  // CLI's 60s permission re-ask is not re-broadcast.
  useEvent('notification:new', (data) => {
    const r = data as FeedRecord | undefined;
    if (!r?.dedupKey || !r.title) return;
    const kind = r.kind ?? 'operation-error';
    notify({
      kind,
      severity: r.severity ?? 'error',
      // The server's record: a failure, or news from work out of sight (an ask, a cron, a reminder).
      toastReason: kind === 'operation-error' ? 'failure' : 'out-of-sight',
      title: r.title,
      body: r.body,
      dedupKey: r.dedupKey,
      persistent: true,
      fromServer: true,
      ...(r.timestamp ? { timestamp: r.timestamp } : {}),
      ...(r.sessionId ? { sessionId: r.sessionId } : {}),
      ...(r.taskId ? { taskId: r.taskId } : {}),
      ...(r.resolved ? { resolved: r.resolved } : {}),
      ...enrichmentOf(r),
      // Permissions and reminders are the kinds worth waking a hidden tab for
      // (a reminder is SENT to interrupt; notify() still holds it back in quiet).
      ...(kind === 'permission' || kind === 'reminder' ? { browserNotify: true } : {}),
      ...(actionOf(r) ? { action: actionOf(r) } : {}),
    });
  });

  // ── WS source: a folded record changed (recurring error re-fired) ──
  // Same dedupKey, count++, lastTimestamp bumped, read reset. This is an UPDATE,
  // never a new event: toasting it would re-interrupt on every repeat of a
  // failure the user already saw (the 36-identical-403s problem). It upserts
  // rather than only patching — if the record's notification:new was missed (WS
  // reconnect, or a fold that started before this tab loaded), dropping the
  // update would hide a live error until a refresh.
  //
  // Dismissal policy, which differs BY DESIGN between the two lanes: notify()
  // (the notification:new path) CLEARS the dismissal, because a fresh live event
  // is a new occurrence and a re-ask must resurrect. This path honors it instead,
  // because a dismissed record was deleted server-side — so an update naming that
  // key is describing a record the user already discarded, and the next REAL
  // occurrence will arrive as notification:new and re-arm there.
  //
  // The merge rule: fields present on the wire win, absent fields keep the base.
  // A blind rebuild from the wire record dropped a locally-stamped `resolved`
  // (session:permission-resolved stamps 'allowed' before the server record shows
  // it), flipping an answered permission back to pending mid-fold.
  useEvent('notification:updated', (data) => {
    const r = data as FeedRecord | undefined;
    if (!r?.dedupKey || !r.title) return;
    // Healed: the next time it breaks is a new time (toast-once.ts).
    if (r.resolved === 'recovered') healedOnce(r.dedupKey);
    if (dismissedKeys.current.has(r.dedupKey)) return;
    const patch = (base?: Notification): Notification => ({
      ...base,
      id: base?.id ?? r.id ?? `notif-${randomId()}`,
      kind: r.kind ?? base?.kind ?? 'operation-error',
      severity: r.severity ?? base?.severity ?? 'error',
      title: r.title,
      ...(r.body !== undefined ? { body: r.body } : {}),
      timestamp: r.timestamp ?? base?.timestamp ?? Date.now(),
      persistent: true,
      fromServer: true,
      dedupKey: r.dedupKey,
      ...(r.sessionId ? { sessionId: r.sessionId } : {}),
      ...(r.taskId ? { taskId: r.taskId } : {}),
      ...(r.resolved ? { resolved: r.resolved } : {}),
      ...(actionOf(r) ? { action: actionOf(r) } : {}),
      ...enrichmentOf(r),
      // Who it is for follows the server's latest occurrence, both ways (audience.ts): an
      // absent reason clears the one this window held, or a card that became Walnut
      // Health's would stay in the bell until a reload.
      needsYou: r.needsYou,
      // The server's read state wins when it sent one. Two producers share this
      // frame and they disagree ON PURPOSE: a re-FIRE (upsertNotification) sets
      // read:false server-side because the thing is happening again, while a
      // RECOVERY (recoverNotifications) deliberately leaves read untouched —
      // recovery is good news and must never re-badge the bell. Hardcoding
      // `read: false` here would have re-badged every recovered error, which is
      // exactly the noise this feature removes.
      read: typeof r.read === 'boolean' ? r.read : false,
    });
    setFeed(prev => (prev.some(f => f.dedupKey === r.dedupKey)
      ? prev.map(f => (f.dedupKey === r.dedupKey ? patch(f) : f))
      : [...prev, patch()]));
  });

  // ── WS source: a producer removed its own record (plugin notifications.dismiss,
  // or a reminder re-fire replacing the previous one). Drops the feed entry AND
  // any live toast; the dismissal guard stops a slow initial GET resurrecting it,
  // and the next notification:new for the key clears the guard again.
  useEvent('notification:removed', (data) => {
    const { dedupKey } = (data ?? {}) as { dedupKey?: string };
    if (!dedupKey) return;
    dismissedKeys.current.add(dedupKey);
    dismissToastByDedup(dedupKey);
    setFeed(prev => (prev.some(f => f.dedupKey === dedupKey) ? prev.filter(f => f.dedupKey !== dedupKey) : prev));
  });

  // Dismiss the permission toast once it's resolved (the feed entry stays).
  // dismissToastByDedup also frees the `perm:<requestId>` dedupKey, so a LATER
  // request reusing the same requestId can toast again. (The CLI's 60s re-ask of
  // an *unresolved* permission reuses the id and is correctly suppressed until
  // either resolution or the 15s auto-dismiss frees the key.)
  // The feed entry is stamped with the outcome instead — the panel shows it as
  // settled and drops the approve/deny actions (mirrors the server-side stamp).
  // A pending ask is shown by three surfaces at once (session timeline card,
  // rail card, toast) and they share ONE store keyed by requestId. This is the
  // single subscription that feeds it: the provider is mounted once in AppShell,
  // so a decision taken in another tab or on the phone reaches every surface
  // without each of them wiring its own listener.
  useEvent('session:permission-request', (data) => {
    const { requestId } = (data ?? {}) as { requestId?: string };
    if (requestId) seedPermissionRequest(requestId);
  });

  useEvent('session:permission-resolved', (data) => {
    const { requestId, allowed, cancelled, expired } = data as {
      requestId?: string; allowed?: boolean; cancelled?: boolean; expired?: boolean;
    };
    if (!requestId) return;
    const storeStatus = resolvedStatusOf({ allowed, cancelled, expired });
    if (storeStatus) settlePermissionRequest(requestId, storeStatus);
    // Answered from its own toast: the toast says which choice went for a beat and
    // leaves by itself (PermissionToast). Answered anywhere else, it goes now.
    if (!wasAnsweredFromToast(requestId)) dismissToastByDedup(`perm:${requestId}`);
    // Outcome mapping mirrors resolvePermissionNotification in
    // src/core/notifications/store.ts (allowed→success, denied/expired→info),
    // AND the same precedence as the server's stamp: a WITHDRAWN request
    // (cancelled/expired — session died, CLI took the ask back, superseded) also
    // carries `allowed: false`, so checking the boolean first would label it as
    // the user's "Denied". A missing outcome altogether is never stamped: it
    // would block the later correct stamp via the idempotence check.
    const resolved: 'allowed' | 'denied' | 'expired' | null =
      (cancelled === true || expired === true) ? 'expired'
      : typeof allowed === 'boolean' ? (allowed ? 'allowed' : 'denied')
      : null;
    if (!resolved) return;
    setFeed(prev => prev.map(f => (
      f.dedupKey === `perm:${requestId}` && f.resolved !== resolved
        ? { ...f, resolved, severity: resolved === 'allowed' ? 'success' : 'info' }
        : f
    )));
  });

  // NOTE: audio capture errors are NOT subscribed here. useAudioCapture owns the
  // audio:error handling (it also resets recording state + rewrites the perms
  // message) plus a local API-failure path with no WS event. The Sidebar mirrors
  // its `lastError` into notify() via an effect — see Sidebar.tsx.

  // A reminder chime arrives outside any gesture; unlock audio on the first one.
  useEffect(() => armChime(), []);

  // Clear all pending timers on unmount.
  useEffect(() => {
    const map = timers.current;
    return () => { for (const t of map.values()) clearTimeout(t); map.clear(); };
  }, []);

  const markReadByKey = useCallback((dedupKeys: string[]) => {
    if (dedupKeys.length === 0) return;
    markLocalRead(dedupKeys, true);
    fetch('/api/notifications/mark-read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dedupKeys }),
    }).catch(err => log.warn('notifications', 'mark-read by key failed', { error: String(err) }));
  }, [markLocalRead]);

  // An ask answered anywhere in this browser (its timeline card, its toast, the rail) is settled in
  // the permission store before its request leaves: the bell counts it from there at once. Only
  // the count reads the overlay; the feed itself stays the server's, so the rail keeps the answered
  // card where it was (it shows the store's Allowed/Denied stamp on its own).
  const asksVersion = usePermissionRequestsVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- asksVersion stands for the store
  const countedFeed = useMemo(() => withSettledAsks(feed, getPermissionRequest), [feed, asksVersion]);
  const unreadCount = useMemo(() => feed.filter(f => !f.read).length, [feed]);
  // An approval a script waits on is something to answer too: the bell counts it, as the
  // notification center's Needs you does (no clock: the server's expiry event takes one off).
  const approvalItems = useApprovals().items;
  const approvalsWaiting = useMemo(() => pendingAt({ items: approvalItems } as ApprovalsState, Date.now()).length, [approvalItems]);
  const attentionCount = useMemo(() => attentionBadgeCount(countedFeed) + approvalsWaiting, [countedFeed, approvalsWaiting]);

  const value = useMemo<NotificationContextValue>(() => ({
    toasts, feed, healthFeed, loaded, unreadCount, attentionCount, notify, dismissToast, pinToast, markAllRead,
    markLocalRead, dismissFeed, markReadByKey, quiet,
  }), [toasts, feed, healthFeed, loaded, unreadCount, attentionCount, notify, dismissToast, pinToast, markAllRead,
    markLocalRead, dismissFeed, markReadByKey, quiet]);

  // Every action keeps one identity for the provider's life, so this value does too.
  const actions = useMemo<NotificationActions>(
    () => ({ notify, dismissToast, pinToast, markAllRead, markLocalRead, dismissFeed, markReadByKey }),
    [notify, dismissToast, pinToast, markAllRead, markLocalRead, dismissFeed, markReadByKey],
  );

  return (
    <NotificationActionsContext.Provider value={actions}>
      <NotificationContext.Provider value={value}>
        {children}
      </NotificationContext.Provider>
    </NotificationActionsContext.Provider>
  );
}

export function useNotifications(): NotificationContextValue {
  const ctx = useContext(NotificationContext);
  if (!ctx) throw new Error('useNotifications must be used within a NotificationProvider');
  return ctx;
}
