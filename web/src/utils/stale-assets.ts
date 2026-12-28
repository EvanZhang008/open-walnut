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
 * A newer build alone never reloads the page: a reload loses the reader's place
 * in a long list, so the build is only told. `initStaleBuildUpgrade` compares
 * the bundle this tab runs with the one the server serves (after the start,
 * after a reconnect or the server's `web:bundle` push, and every ten minutes
 * while visible). When they still differ three minutes later,
 * `subscribeStaleBuild` publishes the drift, `StaleBuildPill` shows "Walnut
 * updated · Reload", and `reloadForUpgrade()` is the reload the reader asked
 * for. Saying nothing was a bug of its own: on 2026-09-09 a window ran a bundle
 * from six deploys earlier all evening and rendered new wire formats wrong. The
 * reload of a hidden tab this file once made is off (RELOAD_HIDDEN_TAB), and
 * the Mac app's shells load nothing for a newer build either
 * (desktop/WebContentPolicy.swift, desktop/electron/src/page-rules.ts). One
 * exception stands: the Mac app on WebKit loads the console again in its open
 * page when a server it owns restarts (desktop/main.swift loadWebUI).
 */
import { runningBundleId } from './running-bundle';
import { bootGuard } from './boot-guard';
import { log } from '@/utils/log';
import { beaconFlush } from '@/utils/browser-logger';
import { listUnsavedWork, type UnsavedScope } from '@/utils/unsaved-work';

const RELOAD_LOG_KEY = 'open-walnut-stale-asset-reloads';
/** Reloads allowed inside RELOAD_WINDOW_MS before we stop trying. */
const MAX_RELOADS = 3;
const RELOAD_WINDOW_MS = 5 * 60_000;
/** How often a deferred reload re-checks for a safe moment. */
const RETRY_MS = 10_000;
/**
 * After the start or a reconnect, how long to wait before asking which bundle
 * the server serves: the page or the server is seconds old, and every tab is
 * hammering it with its own boot fetches.
 */
const RECONNECT_SETTLE_MS = 5_000;
/**
 * A tab must stay hidden this long before a drift reload: a quick ⌘-tab away
 * and back is not "nobody is looking".
 */
const HIDDEN_GRACE_MS = 20_000;
/**
 * Whether a hidden tab moves itself onto a newer build. Off: a reload takes more than typed text
 * with it (where each list was scrolled, what was open, what a press greyed in place), and with a
 * deploy every quarter of an hour the page reloaded at nearly every switch to another app (54
 * reloads of one tab in a day), so the reader came back to a list at its top. The tab keeps its
 * build; `StaleBuildPill` says a newer one is there and the reload is the reader's own press. A
 * tab whose own files are gone still recovers (`initStaleAssetRecovery`). On again only once a
 * reload puts the page back as it was.
 */
const RELOAD_HIDDEN_TAB = false;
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
  /** True while a reload would destroy unsaved text. */
  hasUnsaved: () => boolean;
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
    hasUnsaved: deps?.hasUnsaved ?? (() => hasUnsavedWork()),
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
 */
export function initStaleAssetRecovery(deps?: Partial<StaleAssetDeps>): () => void {
  const { session, now, reload, hasUnsaved, target, retry, refresh } = resolveDeps(deps);
  let cancelRetry: (() => void) | null = null;
  let refreshing = false;

  const stopRetrying = () => { cancelRetry?.(); cancelRetry = null; };

  const defer = () => {
    // Deferred, not cancelled: poll for the moment the draft is gone.
    if (!cancelRetry) cancelRetry = retry(attempt);
  };
  const attempt = () => {
    if (refreshing) return;
    if (hasUnsaved()) { defer(); return; }
    stopRetrying();
    // The files that failed are asked for first (they take a moment to come): the unsaved-text
    // rule is checked again after, so nothing typed meanwhile is lost to the reload.
    refreshing = true;
    void refresh().catch(() => undefined).then(() => {
      refreshing = false;
      if (hasUnsaved()) { defer(); return; }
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
    });
  };

  const onPreloadError = (e: Event) => {
    // A stylesheet the start's guard is asking for again (boot-guard-inline.ts): it cancelled the
    // event, and tells us below (walnut:file-gone) only if the file never comes.
    if (e.defaultPrevented) return;
    // During the start the guard owns a chunk that did not load: it reloads after a wait, a few
    // times, then shows its screen. Reloading here too spent those tries in a second, with no wait.
    if (!bootGuard().isDone()) return;
    const payload = (e as Event & { payload?: unknown }).payload;
    log.warn('assets', 'chunk from a previous build failed to load (a deploy replaced it)', {
      error: String((payload as Error | undefined)?.message ?? payload ?? ''),
      deferred: hasUnsaved(),
    });
    attempt();
  };

  // The start's guard hands over a file that never came: a stylesheet after its retries, or a chunk
  // that failed while the console still came up (boot-guard-inline.ts).
  const onFileGone = (e: Event) => {
    const detail = (e as CustomEvent<{ href?: string; during?: string }>).detail;
    log.warn('assets', 'a file of the app did not load (a deploy may have replaced it)', {
      href: String(detail?.href ?? ''),
      during: detail?.during ?? 'use',
      deferred: hasUnsaved(),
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
  /** True while the tab is not on screen. */
  hidden: () => boolean;
  /** Subscribe to reconnects and the server's web:bundle push; returns the unsubscribe. */
  onReconnect: (cb: () => void) => () => void;
  /** Subscribe to visibility changes; returns the unsubscribe. */
  onVisibility: (cb: () => void) => () => void;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
  /** True while a reload would destroy unsaved text. */
  hasUnsaved: () => boolean;
  reload: () => void;
  session: Storage;
  now: () => number;
  /** How long drift must persist before the human is told. */
  promptDelayMs: number;
  /** Whether a hidden tab reloads itself onto the newer build (RELOAD_HIDDEN_TAB). */
  reloadWhenHidden: boolean;
  /** Publish (or retract, with null) the drift. Defaults to the module store. */
  onPrompt: (state: StaleBuildState | null) => void;
  /** When the drift was first found (null: gone), at once and not after the prompt's wait. */
  onBehind: (since: number | null) => void;
}

function resolveUpgradeDeps(deps?: Partial<StaleBuildUpgradeDeps>): StaleBuildUpgradeDeps {
  return {
    promptDelayMs: deps?.promptDelayMs ?? STALE_VISIBLE_PROMPT_MS,
    reloadWhenHidden: deps?.reloadWhenHidden ?? RELOAD_HIDDEN_TAB,
    onPrompt: deps?.onPrompt ?? setStaleBuild,
    onBehind: deps?.onBehind ?? setBehindSince,
    running: deps?.running ?? (() => runningBundleId()),
    served: deps?.served ?? fetchServedBundle,
    hidden: deps?.hidden ?? (() => document.visibilityState === 'hidden'),
    onReconnect: deps?.onReconnect ?? subscribeReconnect,
    onVisibility: deps?.onVisibility ?? ((cb) => {
      document.addEventListener('visibilitychange', cb);
      return () => document.removeEventListener('visibilitychange', cb);
    }),
    setTimeout: deps?.setTimeout ?? ((fn, ms) => window.setTimeout(fn, ms)),
    clearTimeout: deps?.clearTimeout ?? ((id) => window.clearTimeout(id as number)),
    hasUnsaved: deps?.hasUnsaved ?? (() => hasUnsavedWork()),
    reload: deps?.reload ?? reloadWithLogs,
    session: deps?.session ?? tabSession(),
    now: deps?.now ?? Date.now,
  };
}

async function fetchServedBundle(): Promise<string | null> {
  // Lazy import: this module is loaded before React mounts, and the API client
  // pulls in the WS client and its logging; keep boot lean.
  const { apiGet } = await import('@/api/client');
  const res = await apiGet<{ webAssets?: { bundle?: string | null } | null }>('/api/config', undefined, { timeoutMs: 8_000 });
  return res?.webAssets?.bundle ?? null;
}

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
 *     yes → if the drift is still there 3 min later, tell the human
 *           only with `reloadWhenHidden` (off, RELOAD_HIDDEN_TAB):
 *             hidden now? reload (unsaved-gated, rate-limited)
 *             visible?   wait for the tab to be hidden HIDDEN_GRACE_MS, then the same
 *
 * Any unknown (either bundle null) means "change nothing": a reload on a guess
 * is exactly the bug this file exists to prevent, and a transient fetch failure
 * must not cancel an upgrade that was already armed.
 *
 * The prompt is armed whatever the visibility. Where the hidden reload is on, it
 * takes the timer with it (the page goes away long before 3 min), and what
 * survives to fire the prompt is a tab that could not be healed silently:
 * visible for hours, or hidden with unsaved text, or past its reload budget.
 */
export function initStaleBuildUpgrade(deps?: Partial<StaleBuildUpgradeDeps>): () => void {
  const d = resolveUpgradeDeps(deps);
  let settleTimer: unknown = null;
  let graceTimer: unknown = null;
  let promptTimer: unknown = null;
  let periodicTimer: unknown = null;
  let refetchTimer: unknown = null;
  let offVisibility: (() => void) | null = null;
  let checking = false;
  /** Latest known drift, from the moment it appears until it is gone. */
  let drift: StaleBuildState | null = null;
  /** Whether the human has been told (so a newer `served` refreshes in place). */
  let published = false;
  let lastFetchAt = 0;
  /** The last read failed (its warning is said once, not every minute). */
  let unread = false;

  const clearGrace = () => { if (graceTimer != null) { d.clearTimeout(graceTimer); graceTimer = null; } };
  const disarm = () => { clearGrace(); offVisibility?.(); offVisibility = null; };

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

  const tryReload = (served: string, running: string) => {
    if (!d.hidden()) return false;
    if (d.hasUnsaved()) {
      log.info('assets', 'newer build on the server; tab is hidden but has unsaved text — not reloading', { running, served });
      return false;
    }
    const verdict = recordStaleReload({ session: d.session, now: d.now });
    if (verdict !== 'reload') {
      log.error('assets', verdict === 'give-up'
        ? 'stale build keeps coming back after reload — not reloading again'
        : 'this tab cannot keep the count of its reloads (its storage refuses the write): not reloading', { running, served });
      return true; // stop trying either way
    }
    log.warn('assets', 'reloading hidden tab onto the current build', { running, served });
    d.reload();
    return true;
  };

  const armForHidden = (served: string, running: string) => {
    disarm();
    const onChange = () => {
      clearGrace();
      if (!d.hidden()) return;
      graceTimer = d.setTimeout(() => {
        graceTimer = null;
        if (tryReload(served, running)) disarm();
      }, HIDDEN_GRACE_MS);
    };
    offVisibility = d.onVisibility(onChange);
    onChange();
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
      if (served === running) { disarm(); clearPrompt(); return; }
      log.info('assets', 'server serves a newer build than this tab runs', { running, served, hidden: d.hidden() });
      // A tab that is hidden right now gets the same grace as one that hides
      // later: a reconnect can land mid ⌘-tab, seconds before the user is back.
      if (d.reloadWhenHidden) armForHidden(served, running);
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
    disarm();
    clearPrompt();
  };
}
