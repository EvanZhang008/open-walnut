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
  /**
   * Where this tab keeps when it asked for every code file again (askAll): once for one failure,
   * not before each of its reloads. "<when>" for a pass that asked for all of them; "<when>
   * <address>" for one that ran out of time, with the first address it had no answer for, where
   * the next load, or Try again, goes on.
   */
  const ASKED_ALL_KEY = 'walnut.bootAskedAll';
  /** That many of those asks at once: what a browser opens to one host over HTTP/1.1, so more would only wait inside it. */
  const ASK_ALL_AT_ONCE = 6;
  /** All of them together get this long, then the page loads again with what came: the longest wait before a reload is 8 s, and the asking may at most double it. */
  const ASK_ALL_MS = 8_000;
  // What says "a file of the app did not load", in one list: everything that asks reads it here
  // (isLoadError). Each engine has its own words for a module, and WebKit other ones again for an
  // address that answered with something that is no script (a page's HTML, sent with 200 by
  // something between the browser and the server); a start that fails with words not listed is
  // taken for code that threw, and is not loaded again. The browser matrix
  // (tests/e2e/browser/boot-fault-matrix.spec.ts) fails each file each way in each engine, so an
  // engine that says something new turns it red.
  const LOAD_ERROR_WORDS = [
    'Failed to fetch dynamically imported module', // Chromium, whatever the answer was
    'Importing a module script failed', // WebKit: no answer, or an error answer
    'is not a valid JavaScript MIME type', // WebKit: an answer that is not a script
    'error loading dynamically imported module', // Firefox
    'Unable to preload CSS', // Vite, for a stylesheet
    'Stylesheet did not load after', // this guard, for a stylesheet past its retries (below): its whole opening, so a crash that only happens to say "did not load after" is not taken for a lost file
  ];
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
  /**
   * Whether this page ever noted a code file (a module's preload link, a module script, a module
   * an import's words name). Only that says which code failed, so only that keeps every code file
   * from being asked for (askAll). A stylesheet noted in the same page says nothing about code:
   * something in between that answers a page for the app's addresses does so for stylesheets and
   * scripts alike, and a stylesheet that is empty by design is noted on every load.
   */
  let notedCode = false;
  const codeLink = (link: HTMLLinkElement): boolean => link.rel === 'modulepreload' || (link.rel === 'preload' && link.as === 'script');
  /** A file that failed to load in this page, by its absolute address. `code`: a code file (above). */
  const noteFailed = (href: string | null | undefined, code: boolean, how = 'did not load'): void => {
    if (!href || !sameOrigin(href)) return;
    const url = new URL(href, w.location.href).href;
    if (!failedUrls.has(url)) console.warn(`[boot] a file of the page ${how}`, { url });
    failedUrls.add(url);
    if (code) notedCode = true;
  };
  /**
   * Asks the server again for one address, past the browser's cache, and gives its answer's content
   * type: null when it did not answer 2xx, '' when this browser has no fetch to ask with (the
   * caller then just tries). Never rejects, whatever breaks (no answer, a body cut off half way,
   * the time limit).
   */
  const askedType = (url: string): Promise<string | null> => {
    if (typeof w.fetch !== 'function') return Promise.resolve('');
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const stop = w.setTimeout(() => ctl?.abort(), ASK_MS);
    let asked: Promise<string | null>;
    try {
      asked = w.fetch(url, { cache: 'reload', credentials: 'same-origin', signal: ctl?.signal })
        .then((r) => r.arrayBuffer().then(() => (r.ok ? (r.headers.get('content-type') ?? 'unknown') : null)));
    } catch { asked = Promise.resolve(null); }
    return asked.catch(() => null).then((type) => { w.clearTimeout(stop); return type; });
  };
  /** True when the address answered 2xx. `stylesheet`: a 200 that is not a stylesheet (a page's HTML in its place) is no answer. */
  const askPastCache = (url: string, stylesheet = false): Promise<boolean> =>
    askedType(url).then((type) => type !== null && (!stylesheet || type === '' || /^text\/css\b/i.test(type)));
  /**
   * A stylesheet link that "loaded" with nothing in it. Chromium fires `load`, not `error`, for an
   * answer that is no stylesheet (200 with a page's HTML): Vite then takes the stylesheet for in and
   * the console came up without it, with nothing said (2026-12-18, the browser matrix). Read once
   * per stylesheet link, in its own load event: no request, no timer, no layout.
   *
   * Not hollow, and left as it is: a stylesheet whose rules this page may not read (the read
   * throws a SecurityError when another origin answered it: a redirect away, or a link something
   * else put in the head), and a link switched off (`disabled`: it has no sheet by design).
   */
  const hollow = (link: HTMLLinkElement): boolean => {
    try { return !link.disabled && (!link.sheet || link.sheet.cssRules.length === 0); } catch { return false; }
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
  /**
   * The page's own code files, as its head names them: the build's preload links, those Vite's
   * loader adds for an import's files, the entry's module script. This origin's only.
   */
  const codeFiles = (): string[] => {
    const urls = new Set<string>();
    for (const l of doc.head.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]')) if (sameOrigin(l.href)) urls.add(l.href);
    for (const sc of doc.head.querySelectorAll<HTMLScriptElement>('script[type="module"]')) if (sc.src && sameOrigin(sc.src)) urls.add(sc.src);
    return [...urls];
  };
  const isDark = (): boolean => {
    const theme = doc.documentElement.getAttribute('data-theme');
    return theme ? theme === 'dark' : !!w.matchMedia?.('(prefers-color-scheme: dark)').matches;
  };
  /**
   * One line under the launch logo while every code file is asked for again, so the wait does not
   * look stuck. Returns what takes it away: the asking's end does, whoever asked. The load again
   * it announces then follows at once, or does not come at all (the console came up meanwhile,
   * unsaved text holds the reload, the reload cannot be counted), and a line left over a console
   * in use said something untrue for good. It never takes a click from what is under it.
   * A layer over the whole window with the line placed inside it, not an element pinned to the
   * window by its own offsets: those places are the notice stack's (corner-stack.tsx), which does
   * not exist yet when this runs.
   */
  const say = (text: string): (() => void) => {
    const layer = doc.createElement('div');
    layer.style.cssText = 'position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483646;pointer-events:none';
    const line = doc.createElement('div');
    line.setAttribute('data-testid', 'boot-retrying');
    line.setAttribute('role', 'status');
    line.textContent = text;
    line.style.cssText = `position:absolute;left:0;right:0;bottom:15%;pointer-events:none;padding:0 24px;text-align:center;font:13px/20px -apple-system,BlinkMacSystemFont,system-ui,sans-serif;color:${isDark() ? '#8e8e93' : '#6e6e73'}`;
    layer.appendChild(line);
    (doc.body ?? doc.documentElement).appendChild(layer);
    return () => { layer.remove(); };
  };
  /**
   * Code of the app did not load, and the engine's words do not say which file. WebKit says
   * "'text/html' is not a valid JavaScript MIME type." for an address answered with a page, with
   * no address in it, and its preload link for that file fires load, not error, so nothing is
   * noted either. It then hands every reloaded page the same answer from its memory: three
   * reloads, the server asked once, the failure screen (2026-12-19, the browser matrix). In a
   * page that noted no code file, the refresh before the reload then asks past the cache for
   * every code file the head names (askAll): the one that failed is among them.
   *   - Only then: a failure WebKit reports at the link (no answer, an error answer) is noted and
   *     asked alone, and Chromium's and Firefox's words name the file.
   *   - Once for one failure: the tab keeps when it did (ASKED_ALL_KEY, beside the reloads' count),
   *     and the reloads after it ask for nothing. A start that lost nothing clears it, and Try again
   *     starts a pass that was through over.
   *   - A few at once, a limit for all of them together, a line of text meanwhile (the constants).
   *     A pass the limit ended is not the whole of it: where it stopped is kept beside when, and
   *     the next load (or Try again) goes on from there, so a slow link gets through the list in
   *     a few passes instead of asking for its first part again each time.
   *   - An answer that is still no script means loading again would fail the same way: the refresh
   *     says so (true), and the start shows the screen instead.
   */
  let unnamedCodeFailure = false;
  let askedAllHere = false;
  let noScriptVerdict = false;
  let startError: { error: unknown } | null = null;
  /** The address an engine's words for a failed import carry: Chromium's and Firefox's do, WebKit's do not. */
  const fileIn = (error: unknown): string | undefined => /(https?:\/\/[^\s]+|\/assets\/[^\s]+)/.exec(messageOf(error))?.[1];
  /** This tab's last pass over every code file, while it is recent: `from` is the address it stopped before, null when it asked for all. */
  const askedAll = (): { from: string | null } | null => {
    try {
      const kept = w.sessionStorage.getItem(ASKED_ALL_KEY);
      if (!kept) return null;
      const cut = kept.indexOf(' ');
      const at = Number(cut < 0 ? kept : kept.slice(0, cut));
      if (!(at > 0) || now() - at >= RELOADS_WINDOW_MS) return null;
      return { from: cut < 0 ? null : kept.slice(cut + 1) };
    } catch { return null; }
  };
  const keepAskedAll = (from: string | null): void => {
    try { w.sessionStorage.setItem(ASKED_ALL_KEY, from === null ? String(now()) : `${now()} ${from}`); } catch { /* once in this page all the same */ }
  };
  const forgetAskedAll = (): void => { try { w.sessionStorage.removeItem(ASKED_ALL_KEY); } catch { /* nothing kept */ } };
  const askAll = (all: string[]): Promise<{ from: number; asked: number; answered: number; notScript: number }> => {
    askedAllHere = true;
    // One order in every document (the head's own depends on which import came first), so a pass
    // that ran out of time is taken up at the address it stopped before.
    const urls = all.slice().sort();
    const stopped = askedAll()?.from;
    const from = stopped ? Math.max(0, urls.findIndex((url) => url >= stopped)) : 0;
    // Kept as not yet through from the first ask: a pass cut off by a load of the page is one too.
    keepAskedAll(urls[from]!);
    const unsay = say('Loading the app again\u2026');
    return new Promise((resolve) => {
      const ended: boolean[] = [];
      let next = from;
      let open = 0;
      let answered = 0;
      let notScript = 0;
      let over = false;
      const end = (): void => {
        if (over) return;
        over = true;
        w.clearTimeout(limit);
        let first = from;
        while (first < urls.length && ended[first]) first++;
        keepAskedAll(first < urls.length ? urls[first]! : null);
        unsay();
        resolve({ from, asked: next - from, answered, notScript });
      };
      const limit = w.setTimeout(end, ASK_ALL_MS);
      const more = (): void => {
        if (over) return;
        if (next >= urls.length && open === 0) { end(); return; }
        while (open < ASK_ALL_AT_ONCE && next < urls.length) {
          open++;
          const at = next++;
          void askedType(urls[at]!).then((type) => {
            open--;
            ended[at] = true;
            if (type !== null) { if (type === '' || /javascript|ecmascript/i.test(type)) answered++; else notScript++; }
            more();
          });
        }
      };
      more();
    });
  };
  /**
   * Resolves true when every code file was asked for and one still answers with no script. One
   * at a time: a second caller (the stale-build recovery, once the console is up, while the
   * start's own reload was still asking) gets the asks already on their way, so its reload does
   * not cut them off half way (2026-12-19, WebKit: the page loaded again with 164 of 194 asked).
   */
  let refreshing: Promise<boolean> | null = null;
  const refresh = (): Promise<boolean> => {
    if (refreshing) return refreshing;
    // A file noted while the asks were out is not among them (the list was taken before): it gets
    // a pass of its own, once, before anyone who waits on this one loads the page again.
    const one = refreshOnce().then((verdict) => (failedUrls.size ? refreshOnce().then((again) => verdict || again) : verdict));
    refreshing = one;
    const over = (): void => { if (refreshing === one) refreshing = null; };
    one.then(over, over);
    return one;
  };
  const refreshOnce = (): Promise<boolean> => linksSettled().then(() => {
    const urls = [...failedUrls];
    failedUrls.clear();
    const noted = urls.length
      ? Promise.all(urls.map((url) => askPastCache(url))).then((ok) => {
        console.warn('[boot] asked past the cache for the files that failed', { urls, answered: ok.filter(Boolean).length });
      })
      : Promise.resolve();
    return noted.then(() => {
      // Every code file, where code failed and no code file was noted for it; a pass that was
      // through all of them lately is not made again, one that ran out of time is gone on with.
      const last = askedAll();
      if (!unnamedCodeFailure || notedCode || askedAllHere || (last && last.from === null)) return false;
      const all = codeFiles();
      if (!all.length) return false;
      const began = Date.now();
      return askAll(all).then((got) => {
        console.warn('[boot] asked past the cache for every code file of the page', { files: all.length, ...got, ms: Date.now() - began });
        return got.notScript > 0;
      });
    });
  });
  const refreshFailed = (): Promise<void> => refresh().then(() => undefined);
  const pending: Promise<void>[] = [];

  const sameOrigin = (href: string): boolean => {
    try { return new URL(href, w.location.href).origin === w.location.origin; } catch { return false; }
  };
  const messageOf = (error: unknown): string => String((error as Error | null)?.message ?? error);
  const isLoadError = (error: unknown): boolean => {
    const said = messageOf(error).toLowerCase();
    return LOAD_ERROR_WORDS.some((words) => said.indexOf(words.toLowerCase()) >= 0);
  };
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

  /**
   * `atOnce`: the first ask does not wait. For a stylesheet that loaded with nothing in it: its
   * request was answered, so there is no connection to give a moment to, and one that really is
   * empty (a file with no rule, or comments only) then costs its page one ask and no wait. That one
   * ask ends it: the server says it is a stylesheet, the retry's own link takes its place, and that
   * link is never read for rules (the load listener below), nor its address asked again in this page
   * (`retries`). No reload comes of it.
   *
   * Not reading the retry's link for rules leaves one thing to the browser: that the new link
   * gets what the ask past the cache just got, not the earlier answer from a store of its own.
   * Measured for the worst of those, a page in the stylesheet's place sent with a year of
   * `immutable` (2026-12-19, the browser matrix, "a page a cache is told to keep"): the ask
   * replaces the kept answer in both engines. Chromium's new link then takes the stylesheet with
   * no request of its own, WebKit's asks the server once more, and the console is up with it.
   */
  const askStylesheetAgain = (failed: HTMLLinkElement, atOnce = false): void => {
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
          void askPastCache(href, true).then((ok) => { if (shown) return; if (ok) addLink(); else next(); });
        }, atOnce && tries === 0 ? 0 : STYLESHEET_WAITS_MS[tries]);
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
    const dark = isDark();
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
      // A pass over every code file that ran out of time is gone on with; one that was through starts over.
      if (!askedAll()?.from) forgetAskedAll();
      askedAllHere = false;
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
    // The start itself said it cannot run (not quiet): kept, for a reload that does not come after all.
    if (!quiet && !shown && !done) startError = { error };
    if (reloading || shown || done) return;
    failedThisStart = true;
    console.error('[boot] the app failed to load', { error: String((error as Error | null)?.stack ?? error) });
    // The asks already said that loading again would fail the same way (below). A start that says
    // only now that it cannot run (its reader came after the server's answer) gets the screen at
    // once, not two more reloads that end on it.
    if (noScriptVerdict && isLoadError(error)) { if (!quiet) show(error); return; }
    if (isLoadError(error)) {
      if (!fileIn(error)) unnamedCodeFailure = true;
      const times = reloadTimes();
      if (times && times.length < RELOAD_WAITS_MS.length && keepReloadTimes([...times, now()])) {
        reloading = true;
        const wait = RELOAD_WAITS_MS[times.length];
        console.warn('[boot] loading the page again', { attempt: times.length + 1, waitMs: wait });
        // The console may come up while the files are asked for: it then keeps the page (done()).
        const go = () => { if (!done) reload(); };
        reloadTimer = w.setTimeout(() => {
          void refresh().then((stillNoScript) => {
            // Loading again would fail the same way: the screen, when the start itself cannot run
            // (it may have said so after Vite's event did, quietly, and found the reload already
            // waiting); for a chunk the console can do without, nothing.
            // A choice, with its cost: "the same way" holds while the next document names the
            // same files. Where a deploy landed between this document and its files, and something
            // in between answers a page for the old names, a load again would have read the new
            // index.html and its new names, and this stops short of it: the person is on the
            // screen, and its Try again (which always loads again) gets them there in one click.
            // The other way round costs every such start three reloads it cannot win.
            if (stillNoScript && !done) {
              reloading = false;
              noScriptVerdict = true;
              if (!quiet) show(error); else if (startError) show(startError.error);
              return;
            }
            go();
          }, go);
        }, wait);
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
    if (!el || typeof el.tagName !== 'string' || el.tagName !== 'LINK') return;
    endedLinks.add(el);
    const link = el as HTMLLinkElement;
    // The page's own stylesheet that loaded with nothing in it is asked again, as one that failed:
    // the ask past the cache says whether the address answers a stylesheet at all (an empty one
    // that does is taken as it is by the retry's own link, below).
    if (link.rel === 'stylesheet' && !link.hasAttribute('data-walnut-retry') && doc.head.contains(link) && sameOrigin(link.href) && hollow(link)) {
      noteFailed(link.href, false, 'loaded with nothing in it');
      askStylesheetAgain(link, true);
    }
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
      if (!link.hasAttribute('data-walnut-retry')) noteFailed(link.href, codeLink(link));
      // The page's own only: a stylesheet another origin put in (a browser extension) is not the start.
      if (link.rel === 'stylesheet' && !link.hasAttribute('data-walnut-retry') && sameOrigin(link.href)) askStylesheetAgain(link);
    } else if (el.tagName === 'SCRIPT') {
      const script = el as HTMLScriptElement;
      noteFailed(script.src, true);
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
    // Chromium's words name the module; WebKit's do not (its failed link was noted above, unless
    // the link loaded with something that is no script: unnamedCodeFailure).
    noteFailed(fileIn(payload), true);
    if (isLoadError(payload) && !fileIn(payload)) unnamedCodeFailure = true;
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
      if (!failedThisStart) { keepReloadTimes([]); forgetAskedAll(); return; }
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
