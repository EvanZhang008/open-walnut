/**
 * Stale-build recovery for the SPA.
 *
 * Every deploy re-hashes AND wipes `dist/web/static/assets` (vite
 * `emptyOutDir`), so a tab loaded before a deploy is running a build whose
 * code-split chunks no longer exist on the server. The tab looks fine — its
 * main chunk is already in memory — until it reaches for a chunk it never
 * fetched: a CodeMirror grammar, `@/api/agents`, the flight recorder. That
 * fetch then fails for the rest of the tab's life.
 *
 * The failure is invisible, because a best-effort load has a `catch` that
 * shrugs. What the user sees is a feature that quietly does nothing: a `.go`
 * file rendering with ZERO syntax colors, in a tab that highlighted Go fine an
 * hour earlier.
 *
 * Vite fires `vite:preloadError` for exactly this case, so treat it as "this
 * tab is running a build that no longer exists" and reload. Two rules keep the
 * reload from becoming its own bug:
 *  - never reload on top of unsaved text (a half-typed message, a dirty file
 *    editor) — wait for a safe moment instead of discarding it;
 *  - never reload-loop: a few attempts per window, then give up with a log line.
 *
 * We deliberately do NOT `preventDefault()` the event: cancelling it makes the
 * failed `import()` RESOLVE with undefined instead of rejecting, which turns a
 * caller's clean error path into a TypeError. Letting it reject keeps every
 * existing fallback intact while we reload underneath.
 *
 * That reload is the BACKSTOP, not the plan. It fired under the user's click
 * (2026-09-03, Mac app: "clicking a path flashes the page and opens nothing" —
 * the Files panel's grammar chunk 404ed, the page reloaded on top of it, and
 * the second click worked because it ran on the new build). The server now
 * keeps previous builds' hashed chunks servable (static-mirror.ts), so a stale
 * tab loads its own build's chunks instead of failing, and the reload is left
 * for a tab older than what the server keeps.
 *
 * A newer build alone never reloads a page someone may be reading: a reload loses the reader's place,
 * so the build is told. `initStaleBuildUpgrade` compares the bundle this tab runs with the one the
 * server serves (after the start, after a reconnect or the server's `web:bundle` push, and every ten
 * minutes while visible). When they still differ three minutes later, `subscribeStaleBuild` publishes
 * the drift, `StaleBuildPill` shows "Walnut updated · Reload", and `reloadForUpgrade()` is the reload
 * the reader asked for. Saying nothing was a bug of its own: on 2026-09-09 a window ran a bundle from
 * six deploys earlier all evening and rendered new wire formats wrong.
 *
 * Telling was not enough either: on 2026-12-28 a window ran one build through 46 deploys. A page that
 * has been hidden for ten minutes with nothing going on in it moves itself, never twice for a build its
 * reload did not bring, and checks that it came back where it was: self-move.ts holds that rule, whole;
 * this file only tells it what the server serves. The Mac app's shells load nothing for a newer build
 * (desktop/WebContentPolicy.swift, desktop/electron/src/page-rules.ts). One exception stands: the Mac
 * app on WebKit loads the console again in its open page when a server it owns restarts
 * (desktop/main.swift loadWebUI).
 */
import { runningBundleId } from './running-bundle';
import { bootGuard } from './boot-guard';
import { log } from '@/utils/log';
import { beaconFlush } from '@/utils/browser-logger';
import { listUnsavedWork, type UnsavedScope } from '@/utils/unsaved-work';
import { checkSelfMove, createSelfMove, hearSwitch, movesItselfHere, type CheckDeps, type SelfMove, type SelfMoveDeps, type ServedNow } from './self-move';
import { selfMovePage } from './self-move-page';

const RELOAD_LOG_KEY = 'open-walnut-stale-asset-reloads';
/** Reloads allowed inside RELOAD_WINDOW_MS before we stop trying. */
const MAX_RELOADS = 3;
const RELOAD_WINDOW_MS = 5 * 60_000;
/**
 * How long after its start ended with a file missing the page may still load again in view. Longer than
 * the ask for the lost files and for the server takes on a good connection (well under a second), and
 * short enough that the person has only just got the page: those asks can take a minute on a bad one, and
 * by then it is the page he works in.
 */
const START_MS = 5_000;
/**
 * How long after this page ended a reload of its own a chunk that fails is taken as cut off by that: ending a reload
 * ends every other load under way with it, and each such load fails within moments.
 */
const CUT_OFF_MS = 2_000;
/** How often a deferred reload re-checks for a safe moment. */
const RETRY_MS = 10_000;
/**
 * After the start or a reconnect, how long to wait before asking which bundle
 * the server serves: the page or the server is seconds old, and every tab is
 * hammering it with its own boot fetches.
 */
const RECONNECT_SETTLE_MS = 5_000;
/**
 * How long drift must PERSIST before we tell the human about it: not in the
 * very seconds a deploy lands, and short enough that an evening on a stale
 * bundle cannot happen. A deploy storm of several builds in a row does NOT restart this
 * clock — otherwise the pill would never appear during a busy deploy hour, and
 * would flash on and off once it had.
 */
const STALE_VISIBLE_PROMPT_MS = 3 * 60_000;
/**
 * Re-check cadence. The reconnect hook only fires when the WS bounces, so a
 * deploy that leaves the socket up (or a tab that reconnected before the new
 * assets were live) would never be noticed. Only asks while the tab is visible:
 * nobody reads a hidden tab's notice, and it learns of a deploy from the
 * reconnect or the server's `web:bundle` push.
 */
const PERIODIC_CHECK_MS = 10 * 60_000;
/** Never ask the server which bundle it serves more often than this. */
const MIN_FETCH_INTERVAL_MS = 60_000;

/**
 * Would reloading right now throw away something the user typed? The rule and
 * the places it looks live in unsaved-work.ts (a persisted composer draft does
 * not count; it comes back after the reload).
 */
export function hasUnsavedWork(doc: Document = document, scope: UnsavedScope = 'reload'): boolean {
  return listUnsavedWork(doc, doc.activeElement, scope).length > 0;
}

interface EventTargetLike {
  addEventListener(type: string, listener: (e: Event) => void): void;
  removeEventListener(type: string, listener: (e: Event) => void): void;
}

export interface StaleAssetDeps {
  session: Storage;
  now: () => number;
  reload: () => void;
  /** True while the page is not on screen. */
  hidden: () => boolean;
  /** Why the page may not be loaded again by itself (self-move-page.ts); null: nothing on it would be lost. */
  holds: () => string | null;
  /** The server answers right now: a page loaded again without it ends on the browser's error page. */
  answers: () => Promise<boolean>;
  /** A load that fails now was cut off by this page itself (`stopLoading`): its file is not lost. */
  cutOff: () => boolean;
  /** Where `vite:preloadError` is dispatched (window in the browser). */
  target: EventTargetLike;
  /** Schedule the re-check for a deferred reload; returns its canceller. */
  retry: (check: () => void) => () => void;
  /**
   * Ask past the cache for the files that failed, before the reload (boot-guard-inline.ts
   * refreshFailed): WebKit keeps a failed chunk failed across a reload otherwise.
   */
  refresh: () => Promise<void>;
}

/**
 * The default reload: push the buffered log lines out FIRST. A reload is the
 * one moment the periodic WS flush cannot reach, and the Mac app's WKWebView
 * never fires beforeunload — so the very line saying "reloading to pick up
 * the current build" used to vanish with the page it described.
 */
function reloadWithLogs(): void {
  try { beaconFlush(); } catch { /* logging must never block recovery */ }
  window.location.reload();
}

let stoppedAt: number | null = null;
/** Ends a reload under way, and with it all that still loads. */
export function stopLoading(stop: () => void = () => window.stop(), now: () => number = () => performance.now()): void {
  stoppedAt = now();
  stop();
}
/** On the clock that is never set back. */
const justStopped = (now = performance.now()): boolean => stoppedAt !== null && now - stoppedAt <= CUT_OFF_MS;

const refused = (): never => { throw new Error('sessionStorage is not available to this page'); };
/** A storage whose every use throws. */
const REFUSING_STORAGE: Storage = { length: 0, clear: refused, getItem: refused, key: refused, removeItem: refused, setItem: refused };

/**
 * This tab's sessionStorage. Where site data is blocked for the site, reading the property itself
 * throws (Chrome): the entry evaluates this module, and a read left to throw there failed the
 * whole start. Such a tab gets a storage whose every use throws, which the count below reads as
 * one it cannot keep (`uncounted`): the recovery is wired, and makes no reload.
 */
function tabSession(): Storage {
  try { return window.sessionStorage; } catch { return REFUSING_STORAGE; }
}

function resolveDeps(deps?: Partial<StaleAssetDeps>): StaleAssetDeps {
  return {
    session: deps?.session ?? tabSession(),
    now: deps?.now ?? Date.now,
    reload: deps?.reload ?? reloadWithLogs,
    hidden: deps?.hidden ?? (() => document.visibilityState === 'hidden'),
    holds: deps?.holds ?? (() => selfMovePage.loses()),
    answers: deps?.answers ?? (() => fetchServedBundle().then((served) => served !== null)),
    cutOff: deps?.cutOff ?? (() => justStopped()),
    target: deps?.target ?? window,
    refresh: deps?.refresh ?? (() => bootGuard().refreshFailed()),
    retry: deps?.retry ?? ((check) => {
      const id = window.setInterval(check, RETRY_MS);
      return () => window.clearInterval(id);
    }),
  };
}

/**
 * Record a reload attempt and decide whether to actually do it. Rate-limited
 * through sessionStorage so a server that keeps failing can't spin the tab.
 *
 * `uncounted`: this tab's storage cannot be read, or did not keep the count (full, or turned off
 * for the site). The next document would then start from zero and reload again, and the one
 * after it, without end. A reload nobody can count is not done, the rule the start's guard has
 * for its own (boot-guard-inline.ts keepReloadTimes): the page stays as it is, and the person
 * still has the browser's reload and the failure screen's key.
 */
export function recordStaleReload(deps?: Partial<Pick<StaleAssetDeps, 'session' | 'now'>>): 'reload' | 'give-up' | 'uncounted' {
  const session = deps?.session ?? tabSession();
  const now = deps?.now ?? Date.now;
  let history: number[] = [];
  let stored: string | null;
  try { stored = session.getItem(RELOAD_LOG_KEY); } catch { return 'uncounted'; }
  try {
    const parsed = JSON.parse(stored ?? '[]');
    if (Array.isArray(parsed)) history = parsed.filter((t): t is number => typeof t === 'number');
  } catch { /* corrupt — start fresh */ }
  const t = now();
  history = history.filter((prev) => t - prev < RELOAD_WINDOW_MS);
  if (history.length >= MAX_RELOADS) return 'give-up';
  history.push(t);
  // Kept only when it reads back: a write that throws, and one a browser drops without a word.
  const kept = JSON.stringify(history);
  try {
    session.setItem(RELOAD_LOG_KEY, kept);
    if (session.getItem(RELOAD_LOG_KEY) !== kept) return 'uncounted';
  } catch { return 'uncounted'; }
  return 'reload';
}

/**
 * Wire the recovery. Returns a teardown so tests (and any host that unmounts
 * the app) can detach it.
 *
 * In view the page is not loaded again by itself. What the person has then: a part of the page that is
 * drawn by the lost file says so in its place, with a key (RegionErrorBoundary, AppErrorBoundary). A
 * load whose caller swallows the error (a language's colours) shows nothing, and the update notice says
 * nothing of the file: it comes only when the server serves another build, so for a file lost from the
 * build still served there is none. Hidden, it is loaded again, once nothing on it would be lost and
 * the server answers.
 *
 * The one load again in view is the start's own: a start that ends with a file missing (`during:
 * 'start'`, once per page) may do it for START_MS, on the same conditions.
 */
export function initStaleAssetRecovery(deps?: Partial<StaleAssetDeps>): () => void {
  const { session, now, reload, hidden, holds, answers, cutOff, target, retry, refresh } = resolveDeps(deps);
  let cancelRetry: (() => void) | null = null;
  let trying = false;
  /** When the start ended with a file missing; null: it did not. */
  let startEnded: number | null = null;
  const held = () => (hidden() || (startEnded !== null && now() - startEnded <= START_MS) ? holds() !== null : true);

  const stopRetrying = () => { cancelRetry?.(); cancelRetry = null; };

  const later = () => {
    // Deferred, not cancelled: poll for the moment nothing holds it.
    if (!cancelRetry) cancelRetry = retry(attempt);
  };
  const load = () => {
    const verdict = recordStaleReload({ session, now });
    if (verdict === 'give-up') {
      log.error('assets', 'stale build assets keep failing — not reloading again', { maxReloads: MAX_RELOADS });
      return;
    }
    if (verdict === 'uncounted') {
      log.error('assets', 'this tab cannot keep the count of its reloads (its storage refuses the write): not reloading');
      return;
    }
    log.warn('assets', 'reloading to pick up the current build');
    reload();
  };
  const attempt = () => {
    if (trying) return;
    if (held()) { later(); return; }
    stopRetrying();
    // The files that failed are asked for first (they take a moment to come): the rule is checked
    // again after each wait, so nothing typed meanwhile is lost, and a reader back meanwhile reads on.
    trying = true;
    const end = (up: boolean) => {
      trying = false;
      if (!up || held()) { later(); return; }
      load();
    };
    void refresh().catch(() => undefined).then(() => {
      if (held()) { end(true); return; }
      void answers().catch(() => false).then(end);
    });
  };

  const onPreloadError = (e: Event) => {
    // A stylesheet the start's guard is asking for again (boot-guard-inline.ts): it cancelled the
    // event, and tells us below (walnut:file-gone) only if the file never comes.
    if (e.defaultPrevented) return;
    // During the start the guard owns a chunk that did not load: it reloads after a wait, a few
    // times, then shows its screen. Reloading here too spent those tries in a second, with no wait.
    if (!bootGuard().isDone()) return;
    // The reader came back to a page that was loading again by itself (self-move.ts): what that cut off is there still.
    if (cutOff()) return;
    const payload = (e as Event & { payload?: unknown }).payload;
    log.warn('assets', 'chunk from a previous build failed to load (a deploy replaced it)', {
      error: String((payload as Error | undefined)?.message ?? payload ?? ''),
      deferred: held(),
    });
    attempt();
  };

  // The start's guard hands over a file that never came: a stylesheet after its retries, or a chunk
  // that failed while the console still came up (boot-guard-inline.ts).
  const onFileGone = (e: Event) => {
    const detail = (e as CustomEvent<{ href?: string; during?: string }>).detail;
    if (detail?.during === 'start') startEnded = now();
    log.warn('assets', 'a file of the app did not load (a deploy may have replaced it)', {
      href: String(detail?.href ?? ''),
      during: detail?.during ?? 'use',
      deferred: held(),
    });
    attempt();
  };

  target.addEventListener('vite:preloadError', onPreloadError);
  target.addEventListener('walnut:file-gone', onFileGone);
  return () => {
    stopRetrying();
    target.removeEventListener('vite:preloadError', onPreloadError);
    target.removeEventListener('walnut:file-gone', onFileGone);
  };
}

// ── Stale-tab upgrade (bundle drift: told, and reloaded by the reader's press) ──

export { runningBundleId };

// ── The "this tab is stale" store (what the pill renders) ──

/** A drift the human should be told about. */
export interface StaleBuildState {
  /** Entry bundle this tab is running. */
  running: string;
  /** Entry bundle the server serves now. */
  served: string;
}

let staleBuild: StaleBuildState | null = null;
const staleBuildListeners = new Set<() => void>();

/**
 * Current drift, or null while this tab matches the server. Returns the SAME
 * object between notifications so it is safe as a `useSyncExternalStore`
 * snapshot / a `useState` value.
 */
export function getStaleBuild(): StaleBuildState | null {
  return staleBuild;
}

/** Subscribe to drift being published or retracted; returns the unsubscribe. */
export function subscribeStaleBuild(cb: () => void): () => void {
  staleBuildListeners.add(cb);
  return () => { staleBuildListeners.delete(cb); };
}

/** When this page first found a newer build than its own (Date.now()); null while it finds none. Told to the server (window-report.ts). */
let behindSince: number | null = null;
const behindListeners = new Set<() => void>();
export function getBehindSince(): number | null { return behindSince; }
export function subscribeBehind(cb: () => void): () => void {
  behindListeners.add(cb);
  return () => { behindListeners.delete(cb); };
}
function setBehindSince(next: number | null): void {
  if (next === behindSince) return;
  behindSince = next;
  for (const cb of [...behindListeners]) { try { cb(); } catch { /* one listener must not break the others */ } }
}

function setStaleBuild(next: StaleBuildState | null): void {
  if (next?.running === staleBuild?.running && next?.served === staleBuild?.served) return;
  staleBuild = next;
  for (const cb of [...staleBuildListeners]) {
    try { cb(); } catch { /* one listener must not break the others */ }
  }
}

/**
 * The reload the human just asked for. Deliberately NOT rate-limited through
 * `recordStaleReload`: that budget exists to stop an automatic reload from
 * spinning the tab, and a click is not a loop. It still flushes logs first, so
 * the line explaining the reload survives the page it describes.
 */
export function reloadForUpgrade(): void {
  log.warn('assets', 'reloading onto the current build at the human\'s request', {
    running: staleBuild?.running ?? null,
    served: staleBuild?.served ?? null,
  });
  reloadWithLogs();
}

export interface StaleBuildUpgradeDeps {
  /** Bundle this tab runs; null = unknown (never reload on a guess). */
  running: () => string | null;
  /** Bundle the server serves now; null = unknown / request failed. */
  served: () => Promise<string | null>;
  /** True while the tab is not on screen: the ten minute check skips it. */
  hidden: () => boolean;
  /** Subscribe to reconnects and the server's web:bundle push; returns the unsubscribe. */
  onReconnect: (cb: () => void) => () => void;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
  now: () => number;
  /** How long drift must persist before the human is told. */
  promptDelayMs: number;
  /** The one rule that may move a hidden page, told what the server serves (self-move.ts). */
  move: SelfMove;
  /** Publish (or retract, with null) the drift. Defaults to the module store. */
  onPrompt: (state: StaleBuildState | null) => void;
  /** When the drift was first found (null: gone), at once and not after the prompt's wait. */
  onBehind: (since: number | null) => void;
}

function resolveUpgradeDeps(deps?: Partial<StaleBuildUpgradeDeps>): StaleBuildUpgradeDeps {
  return {
    promptDelayMs: deps?.promptDelayMs ?? STALE_VISIBLE_PROMPT_MS,
    onPrompt: deps?.onPrompt ?? setStaleBuild,
    onBehind: deps?.onBehind ?? setBehindSince,
    running: deps?.running ?? (() => runningBundleId()),
    served: deps?.served ?? fetchServedBundle,
    hidden: deps?.hidden ?? (() => document.visibilityState === 'hidden'),
    onReconnect: deps?.onReconnect ?? subscribeReconnect,
    setTimeout: deps?.setTimeout ?? ((fn, ms) => window.setTimeout(fn, ms)),
    clearTimeout: deps?.clearTimeout ?? ((id) => window.clearTimeout(id as number)),
    now: deps?.now ?? Date.now,
    move: deps?.move ?? createSelfMove(pageMoveDeps()),
  };
}

/**
 * The page as self-move.ts sees it. Its part of the DOM (self-move-page.ts) is in the entry, never a
 * chunk asked for at the move: beside a restart that one fetch fails, and a failed chunk is what the
 * recovery above loads the page again for (2026-12-28, a review).
 */
function pageMoveDeps(): SelfMoveDeps & CheckDeps {
  return {
    hidden: () => document.visibilityState === 'hidden',
    onVisibility: (cb) => {
      document.addEventListener('visibilitychange', cb);
      return () => document.removeEventListener('visibilitychange', cb);
    },
    focused: () => document.hasFocus(),
    engine: () => movesItselfHere(),
    onActivity: (cb) => {
      const types = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'touchmove', 'focus', 'blur'] as const;
      // `focus` and `blur` of the window alone: a box that takes the cursor by itself is no input of his.
      const heard = (e: Event) => { const hand = e.type !== 'focus' && e.type !== 'blur'; if (hand || e.target === window) cb(hand); };
      for (const type of types) window.addEventListener(type, heard, { capture: true, passive: true });
      return () => { for (const type of types) window.removeEventListener(type, heard, { capture: true }); };
    },
    onInput: (cb) => {
      const types = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
      for (const type of types) window.addEventListener(type, cb, { capture: true, passive: true });
      return () => { for (const type of types) window.removeEventListener(type, cb, { capture: true }); };
    },
    now: Date.now,
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (id) => window.clearTimeout(id as number),
    session: () => window.sessionStorage,
    local: () => window.localStorage,
    served: fetchServed,
    page: selfMovePage as SelfMoveDeps['page'],
    running: () => runningBundleId(),
    count: () => recordStaleReload(),
    reload: reloadWithLogs,
    stopReload: () => stopLoading(),
    random: Math.random,
    say: (level, line, data) => log[level]('assets', line, data),
  };
}

/** On a page that moved itself: does it stand as it stood (self-move.ts)? */
export const initSelfMoveCheck = (): (() => void) => checkSelfMove(pageMoveDeps());

/** The build served and the switch for a move by itself, of the one answer that carries both (src/web/routes/config.ts). */
async function fetchServed(): Promise<ServedNow> {
  // Lazy import: this module is loaded before React mounts, and the API client
  // pulls in the WS client and its logging; keep boot lean.
  const { apiGet } = await import('@/api/client');
  const res = await apiGet<{ webAssets?: { bundle?: string | null } | null; selfMove?: unknown }>('/api/config', undefined, { timeoutMs: 8_000 });
  hearSwitch(res?.selfMove);
  return { bundle: res?.webAssets?.bundle ?? null, selfMove: res?.selfMove };
}
const fetchServedBundle = (): Promise<string | null> => fetchServed().then((now) => now.bundle);

// A reconnect (a restart, a dropped link) and the server's `web:bundle` push (a deploy that
// swapped only the web app under it, scripts/web-swap.mjs: no reconnect follows) both ask for a
// check, so a hidden window learns of a swapped build too.
function subscribeReconnect(cb: () => void): () => void {
  let off: (() => void) | null = null;
  let cancelled = false;
  void import('@/api/ws').then(({ wsClient }) => {
    if (cancelled) return;
    wsClient.onEvent('_ws:reconnected', cb);
    wsClient.onEvent('web:bundle', cb);
    off = () => { wsClient.offEvent('_ws:reconnected', cb); wsClient.offEvent('web:bundle', cb); };
  });
  return () => { cancelled = true; off?.(); };
}

/**
 * Wire the upgrade. Pure sequencing over injected deps so the rule is
 * unit-testable without a DOM or a server:
 *
 *   start, reconnect → settle ─┐
 *   every 10 min ──────────────┴→ bundles differ?
 *     no  → disarm everything, retract the prompt
 *     yes → tell the rule that may move a hidden page, at once (self-move.ts)
 *           if the drift is still there 3 min later, tell the human
 *
 * Any unknown (either bundle null) means "change nothing": a transient fetch failure
 * must neither retract a notice nor end a wait under way. The prompt is armed whatever
 * the visibility: a page that does not move itself has it when it is shown.
 */
export function initStaleBuildUpgrade(deps?: Partial<StaleBuildUpgradeDeps>): () => void {
  const d = resolveUpgradeDeps(deps);
  let settleTimer: unknown = null;
  let promptTimer: unknown = null;
  let periodicTimer: unknown = null;
  let refetchTimer: unknown = null;
  let checking = false;
  /** Latest known drift, from the moment it appears until it is gone. */
  let drift: StaleBuildState | null = null;
  /** Whether the human has been told (so a newer `served` refreshes in place). */
  let published = false;
  let lastFetchAt = 0;
  /** The last read failed (its warning is said once, not every minute). */
  let unread = false;

  const publish = (state: StaleBuildState | null) => {
    published = state != null;
    d.onPrompt(state);
  };

  /** The drift is gone (or we are shutting down): forget it and retract the pill. */
  const clearPrompt = () => {
    if (promptTimer != null) { d.clearTimeout(promptTimer); promptTimer = null; }
    if (drift) d.onBehind(null);
    drift = null;
    if (published) publish(null);
  };

  const armPrompt = (state: StaleBuildState) => {
    const first = drift == null;
    drift = state;
    // Already told: keep showing the CURRENT server bundle, but never re-arm.
    if (published) { publish(state); return; }
    // A later build during a deploy storm keeps the original clock running.
    if (!first) return;
    d.onBehind(d.now());
    promptTimer = d.setTimeout(() => {
      promptTimer = null;
      if (drift) publish(drift);
    }, d.promptDelayMs);
  };

  /**
   * An ask that got no answer now is made again in a minute, never dropped: one held by the
   * once-a-minute limit (usually the one that matters most, a deploy just bounced the WS), one
   * that came while a read was in flight (that read may hold the answer from before it), and a
   * read that failed or named no bundle (a server that stalls at the page's start: no reconnect
   * follows a first connect, and the ten minute check skips a hidden window).
   */
  const askAgainLater = () => {
    if (refetchTimer == null) {
      refetchTimer = d.setTimeout(() => { refetchTimer = null; void check(); }, MIN_FETCH_INTERVAL_MS);
    }
  };

  const check = async () => {
    if (checking) { askAgainLater(); return; }
    const startedAt = d.now();
    // One /api/config per minute from this module, whoever asks.
    if (startedAt - lastFetchAt < MIN_FETCH_INTERVAL_MS) { askAgainLater(); return; }
    checking = true;
    try {
      const running = d.running();
      if (!running) return;
      lastFetchAt = startedAt;
      const served = await d.served();
      // Unknown: keep whatever we already knew. An offline second must not
      // cancel a pending upgrade, nor claim the tab is current.
      if (!served) { askAgainLater(); return; }
      unread = false;
      if (served === running) { d.move.current(); clearPrompt(); return; }
      log.info('assets', 'server serves a newer build than this tab runs', { running, served, hidden: d.hidden() });
      d.move.behind(running);
      armPrompt({ running, served });
    } catch (err) {
      // Said once per run of failed reads: the ask repeats every minute while the server is away.
      if (!unread) log.warn('assets', 'could not compare bundles; asking again each minute', { error: String((err as Error)?.message ?? err) });
      unread = true;
      askAgainLater();
    } finally {
      checking = false;
    }
  };

  const schedulePeriodic = () => {
    periodicTimer = d.setTimeout(() => {
      periodicTimer = null;
      if (!d.hidden()) void check();
      schedulePeriodic();
    }, PERIODIC_CHECK_MS);
  };

  const settleThenCheck = () => {
    if (settleTimer != null) d.clearTimeout(settleTimer);
    settleTimer = d.setTimeout(() => { settleTimer = null; void check(); }, RECONNECT_SETTLE_MS);
  };
  const offReconnect = d.onReconnect(settleThenCheck);
  // The start is checked like a reconnect, hidden or not: a page can start on an older build (the
  // Mac app shows the page it kept when the server is slow to answer) and no reconnect follows to
  // say so. It shares the reconnect's one timer, so a reconnect during the start makes one check.
  settleThenCheck();
  schedulePeriodic();

  return () => {
    offReconnect();
    for (const id of [settleTimer, periodicTimer, refetchTimer]) if (id != null) d.clearTimeout(id);
    settleTimer = null;
    periodicTimer = null;
    refetchTimer = null;
    d.move.stop();
    clearPrompt();
  };
}
