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
 *   - Past those tries (or for an error that is not a lost file): one plain screen with the launch
 *     logo, what happened, and Try again, drawn with inline styles only (the stylesheets may be what
 *     is missing, and React may be too).
 *
 * After the console is up (`done`), a stylesheet that fails is still asked again in place; one that
 * never comes is told to the stale-build recovery (`walnut:stylesheet-gone`, utils/stale-assets.ts),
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
  // Chromium, WebKit and Firefox words for a module that did not load, Vite's for a stylesheet,
  // and this guard's own (below).
  const LOAD_ERROR = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|did not load after/i;
  const CSS_PRELOAD = /^Unable to preload CSS for (.+)$/;
  const doc = w.document;
  const reload = options?.reload ?? (() => w.location.reload());
  const now = options?.now ?? (() => Date.now());
  let done = false;
  let reloading = false;
  let shown = false;
  const retries = new Map<string, Promise<void>>();
  const pending: Promise<void>[] = [];

  const messageOf = (error: unknown): string => String((error as Error | null)?.message ?? error);
  const isLoadError = (error: unknown): boolean => LOAD_ERROR.test(messageOf(error));
  const reloadTimes = (): number[] => {
    try {
      const list: unknown = JSON.parse(w.sessionStorage.getItem(RELOADS_KEY) ?? '[]');
      const t = now();
      return Array.isArray(list) ? list.filter((x): x is number => typeof x === 'number' && t - x < RELOADS_WINDOW_MS) : [];
    } catch { return []; }
  };
  const keepReloadTimes = (list: number[]): void => {
    try { if (list.length) w.sessionStorage.setItem(RELOADS_KEY, JSON.stringify(list)); else w.sessionStorage.removeItem(RELOADS_KEY); } catch { /* storage off */ }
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
          const fresh = doc.createElement('link');
          fresh.rel = 'stylesheet';
          const cors = failed.getAttribute('crossorigin');
          if (cors !== null) fresh.setAttribute('crossorigin', cors);
          if (failed.media) fresh.media = failed.media;
          const nonce = failed.getAttribute('nonce');
          if (nonce) fresh.setAttribute('nonce', nonce);
          fresh.setAttribute('data-walnut-retry', String(tries));
          fresh.addEventListener('load', () => { failed.remove(); resolve(); });
          fresh.addEventListener('error', () => { fresh.remove(); next(); });
          fresh.href = href;
          // In the failed one's place: the cascade keeps the order the build gave it.
          if (failed.parentNode) failed.parentNode.insertBefore(fresh, failed);
          else doc.head.appendChild(fresh);
        }, STYLESHEET_WAITS_MS[tries]);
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
      if (done) w.dispatchEvent(new CustomEvent('walnut:stylesheet-gone', { detail: { href } }));
    });
  };

  const show = (error: unknown): void => {
    if (shown) return;
    shown = true;
    const bg = w.getComputedStyle(doc.documentElement).backgroundColor;
    const rgb = /(\d+)\D+(\d+)\D+(\d+)/.exec(bg);
    const dark = !!rgb && Number(rgb[1]) + Number(rgb[2]) + Number(rgb[3]) < 384;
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
    line.style.cssText = 'color:#8a8a8e;max-width:440px;word-break:break-word';
    const again = doc.createElement('button');
    again.type = 'button';
    again.textContent = 'Try again';
    again.style.cssText = `margin-top:8px;height:34px;padding:4px 16px;border:0;border-radius:9999px;font-family:inherit;font-size:13px;font-weight:500;line-height:20px;cursor:pointer;color:inherit;background:${dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.07)'}`;
    again.addEventListener('click', () => { keepReloadTimes([]); reload(); });
    box.append(logo, title, line, again);
    (doc.body ?? doc.documentElement).appendChild(box);
  };

  const failed = (error: unknown): void => {
    if (reloading || shown || done) return;
    console.error('[boot] the app failed to load', { error: String((error as Error | null)?.stack ?? error) });
    if (isLoadError(error)) {
      const times = reloadTimes();
      if (times.length < RELOAD_WAITS_MS.length) {
        reloading = true;
        const wait = RELOAD_WAITS_MS[times.length];
        keepReloadTimes([...times, now()]);
        console.warn('[boot] loading the page again', { attempt: times.length + 1, waitMs: wait });
        w.setTimeout(reload, wait);
        return;
      }
    }
    show(error);
  };

  // Every element's load error reaches the window in its capture phase, before the element's own
  // listeners (Vite's included): a stylesheet is asked again, the page's own module script (index.html's
  // entry, or one of its imports) means the start cannot run.
  w.addEventListener('error', (e: Event) => {
    const el = e.target as Element | null;
    if (!el || (el as unknown) === w || typeof el.tagName !== 'string') return;
    if (el.tagName === 'LINK') {
      const link = el as HTMLLinkElement;
      if (link.rel === 'stylesheet' && !link.hasAttribute('data-walnut-retry')) askStylesheetAgain(link);
    } else if (el.tagName === 'SCRIPT') {
      const script = el as HTMLScriptElement;
      if (script.type === 'module' && script.src) failed(new Error(`Importing a module script failed: ${script.src}`));
    }
  }, true);

  // Vite's loader says a chunk's stylesheet failed: it is being asked again (above), so the import
  // goes on instead of rejecting. A script chunk's failure is left as it is (cancelling it makes the
  // import resolve with nothing, utils/stale-assets.ts).
  w.addEventListener('vite:preloadError', (e: Event) => {
    const href = CSS_PRELOAD.exec(messageOf((e as Event & { payload?: unknown }).payload))?.[1];
    if (!href) return;
    e.preventDefault();
    const url = new URL(href, w.location.href).href;
    if (retries.has(url)) return;
    const links = doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]');
    for (let i = links.length - 1; i >= 0; i--) {
      if (links[i]!.href === url) { askStylesheetAgain(links[i]!); return; }
    }
  });

  const settled = (): Promise<void> => {
    const seen = pending.length;
    return Promise.all(pending.slice()).then(() => (pending.length > seen ? settled() : undefined));
  };

  const guard: BootGuard = {
    failed,
    settled,
    isLoadError,
    isDone: () => done,
    done: () => {
      if (done) return;
      done = true;
      keepReloadTimes([]);
    },
  };
  (w as Window & { __walnutBoot?: BootGuard }).__walnutBoot = guard;
}
