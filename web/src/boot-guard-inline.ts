/**
 * The start's guard: a start whose code or stylesheets did not all download tries again, and only
 * then says so, with a Try again key (web/boot-guard.ts writes it into index.html's head, first).
 *
 * 2026-12-18: a fresh browser opened the console through an SSH tunnel; one request for
 * `global-styles-*.css` (and one for `SessionTerminal-*.css`) did not come back, Vite's loader
 * rejected the App with "Unable to preload CSS", and the start ended on the error boundary. The
 * same file fetched again a moment later was fine. A start must survive one lost request: on a
 * relay, on a phone, on a slow link.
 *
 * What a browser lets a page try again (measured in Chromium and WebKit, 2026-12-18):
 *   - A stylesheet: a new `<link>` for the same address asks the server again. So a stylesheet
 *     that fails is asked again in place (the new link goes where the failed one was, so the
 *     cascade keeps its order), a few times with a growing wait. Vite's own `vite:preloadError`
 *     for it is cancelled, so the import goes on while the retry runs; a start waits for its
 *     retries (`settled`, boot-shell.ts) before it draws.
 *   - A script module: never. A module request that failed once (an `import()`, a `<script
 *     type=module>`, a `<link rel=modulepreload>`) stays failed in that page for good, and so does
 *     every module importing it, whatever the page asks again. The page itself has to load again.
 *     So a start whose code did not load reloads (`failed`), after a short wait, a few times in a
 *     few minutes. A reload also reads index.html afresh (served `no-cache`), so a start that
 *     reached for files a deploy has since replaced gets the current build's names.
 *   - WebKit (Safari, the phone, the Mac app) also keeps a failed `<link rel=modulepreload>` or
 *     stylesheet in its memory cache across a reload: the reloaded page gets the same failure without
 *     asking the server (measured 2026-12-18, a 503 and a reset alike; Chromium asks again). A
 *     `fetch(url, {cache: 'reload'})` that succeeds replaces that entry. So every same-origin file
 *     that failed is noted, and asked for that way before each new ask for a stylesheet and before
 *     each reload (`refreshFailed`, the stale-build recovery's reload and Try again use it too).
 *   - Past those tries (or for an error that is not a lost file): one plain screen with the launch
 *     logo, what happened, and Try again, drawn with inline styles only (the stylesheets may be what
 *     is missing, and React may be too).
 *
 * After the console is up (`done`), a stylesheet that fails is still asked again in place; one that
 * never comes is told to the stale-build recovery (`walnut:file-gone`, utils/stale-assets.ts),
 * which reloads at a safe moment, as it does for a script chunk a deploy removed.
 *
 * This function is written into the page as its source text (`walnutBootGuard.toString()`), so it
 * must stand alone: no imports, nothing from this module's scope. Guard: tests/web/boot-guard.test.ts.
 */
import type { BootGuard } from './utils/boot-guard';

export interface BootGuardOptions {
  reload?: () => void;
  now?: () => number;
}

export function walnutBootGuard(w: Window, options?: BootGuardOptions): void {
  /** Where this tab keeps the times of its start's reloads (one tab's, gone with it). */
  const RELOADS_KEY = 'walnut.bootReloads';
  /** The reloads counted together: a start that keeps failing for longer gets the screen. */
  const RELOADS_WINDOW_MS = 3 * 60_000;
  /** The wait before each reload in that window, in turn; past the list, the screen. */
  const RELOAD_WAITS_MS = [1_000, 3_000, 8_000];
  /** The wait before each new ask for a stylesheet that failed, in turn. */
  const STYLESHEET_WAITS_MS = [500, 1_500, 4_000];
  /** An ask past the cache, or a new stylesheet link, that neither loads nor fails in this time counts as failed (stuck on a lossy link). */
  const ASK_MS = 20_000;
  /** Before a reload, how long the page's preload and stylesheet links still loading get to say how they ended. */
  const LINKS_SETTLE_MS = 3_000;
  // Chromium, WebKit and Firefox words for a module that did not load, Vite's for a stylesheet,
  // and this guard's own (below).
  const LOAD_ERROR = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|did not load after/i;
  const CSS_PRELOAD = /^Unable to preload CSS for (.+)$/;
  const doc = w.document;
  const reload = options?.reload ?? (() => w.location.reload());
  const now = options?.now ?? (() => Date.now());
  let done = false;
  let reloading = false;
  let reloadTimer: number | null = null;
  let failedThisStart = false;
  let shown = false;
  const retries = new Map<string, Promise<void>>();
  /** Same-origin files of this page that failed to load (WebKit remembers the failure, above). */
  const failedUrls = new Set<string>();
  /** A file that failed to load in this page, by its absolute address. */
  const noteFailed = (href: string | null | undefined): void => {
    if (!href || !sameOrigin(href)) return;
    const url = new URL(href, w.location.href).href;
    if (!failedUrls.has(url)) console.warn('[boot] a file of the page did not load', { url });
    failedUrls.add(url);
  };
  /**
   * Asks the server again for one address, past the browser's cache: true when it answered 2xx
   * (or this browser has no fetch to ask with: the caller then just tries). Never rejects, whatever
   * breaks (no answer, a body cut off half way, the time limit).
   */
  const askPastCache = (url: string): Promise<boolean> => {
    if (typeof w.fetch !== 'function') return Promise.resolve(true);
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const stop = w.setTimeout(() => ctl?.abort(), ASK_MS);
    let asked: Promise<boolean>;
    try {
      asked = w.fetch(url, { cache: 'reload', credentials: 'same-origin', signal: ctl?.signal })
        .then((r) => r.arrayBuffer().then(() => r.ok));
    } catch { asked = Promise.resolve(false); }
    return asked.catch(() => false).then((ok) => { w.clearTimeout(stop); return ok; });
  };
  // WebKit rejects the import before the failed `<link rel=modulepreload>` fires its error (seen
  // 2026-12-18): a reload asked for at the rejection would refresh nothing. So the links still
  // loading are waited for first, briefly.
  const endedLinks = new WeakSet<Element>();
  // A browser that does not know a link's rel (modulepreload before Safari 17) never fires its
  // events: such a link counts as ended once its file came in (its resource timing entry). Only
  // then: an error answer (a 503 from a relay) has an entry too, before the link's error.
  const silent = (l: HTMLLinkElement): boolean => {
    try {
      if (l.relList?.supports?.(l.rel) !== false) return false;
      return w.performance?.getEntriesByName?.(l.href)?.some((x) => (x as PerformanceResourceTiming).responseEnd > 0) ?? false;
    } catch { return false; }
  };
  const linksSettled = (): Promise<void> => {
    // The head's links only: the build's own, and those Vite's preload helper and a retry add, all
    // live there. A link a model's markup carries is in the body, and is never the app's file.
    const open = [...doc.head.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"], link[rel="stylesheet"]')]
      .filter((l) => !endedLinks.has(l) && sameOrigin(l.href) && !silent(l));
    if (!open.length) return Promise.resolve();
    console.warn(`[boot] waiting for files still loading: ${open.map((l) => l.href).join(' ')}`);
    const ended = Promise.all(open.map((l) => new Promise<void>((r) => {
      l.addEventListener('load', () => r(), { once: true });
      l.addEventListener('error', () => r(), { once: true });
    })));
    return Promise.race([ended, new Promise<void>((r) => { w.setTimeout(r, LINKS_SETTLE_MS); })]).then(() => undefined);
  };
  const refreshFailed = (): Promise<void> => linksSettled().then(() => {
    const urls = [...failedUrls];
    failedUrls.clear();
    if (!urls.length) return Promise.resolve();
    return Promise.all(urls.map(askPastCache)).then((ok) => {
      console.warn('[boot] asked past the cache for the files that failed', { urls, answered: ok.filter(Boolean).length });
    });
  });
  const pending: Promise<void>[] = [];

  const sameOrigin = (href: string): boolean => {
    try { return new URL(href, w.location.href).origin === w.location.origin; } catch { return false; }
  };
  const messageOf = (error: unknown): string => String((error as Error | null)?.message ?? error);
  const isLoadError = (error: unknown): boolean => LOAD_ERROR.test(messageOf(error));
  // The count lives in this tab's sessionStorage. Where it cannot be read or kept (storage turned
  // off for the site), every start would count as the first: no reload at all, then (null).
  const reloadTimes = (): number[] | null => {
    let kept: string | null;
    try { kept = w.sessionStorage.getItem(RELOADS_KEY); } catch { return null; }
    let list: unknown = [];
    try { list = JSON.parse(kept ?? '[]'); } catch { /* a spoiled value: start the count again */ }
    const t = now();
    return Array.isArray(list) ? list.filter((x): x is number => typeof x === 'number' && t - x < RELOADS_WINDOW_MS) : [];
  };
  const keepReloadTimes = (list: number[]): boolean => {
    try {
      if (list.length) w.sessionStorage.setItem(RELOADS_KEY, JSON.stringify(list)); else w.sessionStorage.removeItem(RELOADS_KEY);
      return w.sessionStorage.getItem(RELOADS_KEY) === (list.length ? JSON.stringify(list) : null);
    } catch { return false; }
  };

  const askStylesheetAgain = (failed: HTMLLinkElement): void => {
    const href = failed.href;
    if (!href || retries.has(href)) return;
    const retry = new Promise<void>((resolve, reject) => {
      let tries = 0;
      const next = (): void => {
        if (tries >= STYLESHEET_WAITS_MS.length) {
          reject(new Error(`Stylesheet did not load after ${tries + 1} tries: ${href}`));
          return;
        }
        w.setTimeout(() => {
          tries++;
          // Past WebKit's memory of the failure first (above); the new link then finds the answer
          // in the cache. An ask that got nothing is this try failed.
          void askPastCache(href).then((ok) => { if (shown) return; if (ok) addLink(); else next(); });
        }, STYLESHEET_WAITS_MS[tries]);
      };
      const addLink = (): void => {
        const fresh = doc.createElement('link');
        fresh.rel = 'stylesheet';
        const cors = failed.getAttribute('crossorigin');
        if (cors !== null) fresh.setAttribute('crossorigin', cors);
        if (failed.media) fresh.media = failed.media;
        const nonce = failed.nonce || failed.getAttribute('nonce');
        if (nonce) fresh.setAttribute('nonce', nonce);
        fresh.setAttribute('data-walnut-retry', String(tries));
        let over = false;
        const stuck = w.setTimeout(() => { if (over) return; over = true; fresh.remove(); next(); }, ASK_MS);
        fresh.addEventListener('load', () => { if (over) return; over = true; w.clearTimeout(stuck); failed.remove(); resolve(); });
        fresh.addEventListener('error', () => { if (over) return; over = true; w.clearTimeout(stuck); fresh.remove(); next(); });
        fresh.href = href;
        // In the failed one's place: the cascade keeps the order the build gave it.
        if (failed.parentNode) failed.parentNode.insertBefore(fresh, failed);
        else doc.head.appendChild(fresh);
      };
      next();
    });
    retries.set(href, retry);
    pending.push(retry);
    retry.then(() => {
      console.warn('[boot] a stylesheet that failed loaded when asked again', { href });
    }, (error: unknown) => {
      console.error('[boot] a stylesheet did not load', { href, error: messageOf(error) });
      // A start's own wait (settled) takes the failure; after the start, the stale-build recovery.
      if (done) w.dispatchEvent(new CustomEvent('walnut:file-gone', { detail: { href } }));
    });
  };

  const show = (error: unknown): void => {
    if (shown) return;
    shown = true;
    // The theme as index.html reads it (an explicit one on <html>, else the system's): the
    // stylesheets that would say it may be what is missing.
    const theme = doc.documentElement.getAttribute('data-theme');
    const dark = theme ? theme === 'dark' : !!w.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const box = doc.createElement('div');
    box.setAttribute('data-testid', 'boot-failed');
    box.setAttribute('role', 'alert');
    box.style.cssText = `position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;text-align:center;font:15px/20px -apple-system,BlinkMacSystemFont,system-ui,sans-serif;background:${dark ? '#000' : '#fff'};color:${dark ? '#f2f2f7' : '#1c1c1e'}`;
    const logo = doc.createElement('img');
    logo.src = '/walnut-icon.png';
    logo.alt = '';
    logo.width = 64;
    logo.height = 64;
    logo.style.cssText = 'display:block;width:64px;height:64px;border-radius:14px;margin-bottom:6px';
    const title = doc.createElement('div');
    title.textContent = 'Walnut could not finish loading.';
    title.style.fontWeight = '600';
    const line = doc.createElement('div');
    line.textContent = isLoadError(error)
      ? 'Part of the app did not download. Check the connection, then try again.'
      : messageOf(error);
    // Muted, at 4.5:1 or more on its background.
    line.style.cssText = `color:${dark ? '#8e8e93' : '#6e6e73'};max-width:440px;word-break:break-word`;
    const again = doc.createElement('button');
    again.type = 'button';
    again.textContent = 'Try again';
    // A finger's height on a touch screen (no stylesheet to say it: it may be what is missing).
    const touch = !!w.matchMedia?.('(pointer: coarse)').matches;
    again.style.cssText = `margin-top:8px;height:${touch ? 44 : 34}px;padding:4px 16px;border:0;border-radius:9999px;font-family:inherit;font-size:13px;font-weight:500;line-height:20px;cursor:pointer;color:inherit;background:${dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.07)'}`;
    // One try at a time: a second click would find nothing left to ask for and reload before the first answer.
    let trying = false;
    again.addEventListener('click', () => {
      if (trying) return;
      trying = true;
      again.textContent = 'Retrying\u2026';
      again.setAttribute('aria-busy', 'true');
      again.setAttribute('aria-disabled', 'true');
      again.style.cursor = 'default';
      keepReloadTimes([]);
      void refreshFailed().then(reload, reload);
    });
    box.append(logo, title, line, again);
    (doc.body ?? doc.documentElement).appendChild(box);
  };

  /**
   * `quiet`: a chunk the console may not need to come up (a lazy view's, the plugin loader's): past
   * the reloads it shows no screen, since the console may well come up; if it does not, its own
   * failure (shellReady) shows it.
   */
  const failed = (error: unknown, quiet = false): void => {
    if (reloading || shown || done) return;
    failedThisStart = true;
    console.error('[boot] the app failed to load', { error: String((error as Error | null)?.stack ?? error) });
    if (isLoadError(error)) {
      const times = reloadTimes();
      if (times && times.length < RELOAD_WAITS_MS.length && keepReloadTimes([...times, now()])) {
        reloading = true;
        const wait = RELOAD_WAITS_MS[times.length];
        console.warn('[boot] loading the page again', { attempt: times.length + 1, waitMs: wait });
        // The console may come up while the files are asked for: it then keeps the page (done()).
        const go = () => { if (!done) reload(); };
        reloadTimer = w.setTimeout(() => { void refreshFailed().then(go, go); }, wait);
        return;
      }
    }
    if (!quiet) show(error);
  };

  // Every element's load error reaches the window in its capture phase, before the element's own
  // listeners (Vite's included): a stylesheet is asked again, the page's own module script (index.html's
  // entry, or one of its imports) means the start cannot run.
  // An element's load event never reaches the window (its error does): listened for on the document.
  doc.addEventListener('load', (e: Event) => {
    const el = e.target as Element | null;
    if (el && typeof el.tagName === 'string' && el.tagName === 'LINK') endedLinks.add(el);
  }, true);
  w.addEventListener('error', (e: Event) => {
    const el = e.target as Element | null;
    if (!el || (el as unknown) === w || typeof el.tagName !== 'string') return;
    if (el.tagName === 'LINK') {
      // The head's links only, as linksSettled reads them: a link a model's markup carries is in the
      // body and is never the app's file (no retry of it, no file gone for it).
      if (!doc.head.contains(el)) return;
      endedLinks.add(el);
      const link = el as HTMLLinkElement;
      if (!link.hasAttribute('data-walnut-retry')) noteFailed(link.href);
      // The page's own only: a stylesheet another origin put in (a browser extension) is not the start.
      if (link.rel === 'stylesheet' && !link.hasAttribute('data-walnut-retry') && sameOrigin(link.href)) askStylesheetAgain(link);
    } else if (el.tagName === 'SCRIPT') {
      const script = el as HTMLScriptElement;
      noteFailed(script.src);
      // The page's own only: a module script another origin put in (a browser extension) is not the start.
      if (script.type === 'module' && script.src && sameOrigin(script.src)) {
        failed(new Error(`Importing a module script failed: ${script.src}`));
      }
    }
  }, true);

  // Vite's loader says a chunk did not load. A stylesheet is being asked again (above): its event
  // is cancelled, so the import goes on instead of rejecting. A script chunk's is left as it is
  // (cancelling it makes the import resolve with nothing, utils/stale-assets.ts); during the start
  // it fails the start, wherever it was asked from (the first render's lazy views, the plugin
  // loader): this page can never load it now. After the start it is the stale-build recovery's.
  w.addEventListener('vite:preloadError', (e: Event) => {
    const payload = (e as Event & { payload?: unknown }).payload;
    const href = CSS_PRELOAD.exec(messageOf(payload))?.[1];
    if (href) {
      if (retries.has(new URL(href, w.location.href).href)) e.preventDefault();
      return;
    }
    // Chromium's words name the module; WebKit's do not (its failed link was noted above).
    noteFailed(/(https?:\/\/[^\s]+|\/assets\/[^\s]+)/.exec(messageOf(payload))?.[1]);
    if (!done && isLoadError(payload)) failed(payload, true);
  });

  const settled = (): Promise<void> => {
    const seen = pending.length;
    return Promise.all(pending.slice()).then(() => (pending.length > seen ? settled() : undefined));
  };

  const guard: BootGuard = {
    failed,
    settled,
    refreshFailed,
    isLoadError,
    isDone: () => done,
    done: () => {
      if (done) return;
      done = true;
      // A start that lost nothing clears the count; one that lost a file keeps it.
      if (!failedThisStart) { keepReloadTimes([]); return; }
      // A file of the start failed but the console came up all the same (a lazy view's chunk, the
      // plugin loader): no reload under it now. The stale-build recovery reloads at a safe moment,
      // with its own limit; the count is kept, so starts that keep failing still end on the screen.
      reloading = false;
      if (reloadTimer !== null) w.clearTimeout(reloadTimer);
      reloadTimer = null;
      w.dispatchEvent(new CustomEvent('walnut:file-gone', { detail: { during: 'start' } }));
    },
  };
  (w as Window & { __walnutBoot?: BootGuard }).__walnutBoot = guard;
}
