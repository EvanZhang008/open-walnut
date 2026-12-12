import path from 'node:path';
import type { Plugin, Rollup } from 'vite';

type OutputBundle = Rollup.OutputBundle;
type OutputChunk = Rollup.OutputChunk;

/**
 * The console's code is asked for from index.html, not one import after another.
 *
 * The entry (boot.ts) imports main.tsx dynamically, and main.tsx imports App.tsx dynamically
 * (boot-shell.ts), so a start with a cold cache walked four serial rounds: index.html, the entry,
 * main, then App with its chunks. Each round waits on the server, and the server answers static
 * files on the same event loop as its API: 2026-12-12, the Mac app after a wake (31 hours and many
 * deploys since its last load, so nothing in its cache) took 25 s to its first API request, about
 * three rounds of 8 s. Measured with every static file 3 s late: the first API request at 9.4 s
 * (Chromium) and 6.5 s (WebKit), the shell at 11 to 14 s.
 *
 * So index.html carries a `modulepreload` for main, App, the plugin loader and the global
 * stylesheets' module, and every chunk they import statically:
 * the browser asks for all of them in the round after index.html. Only the console's: a pop-out
 * window (`/popout`) draws its own one view and never loads App (popout/popout-views.ts), so the
 * links are written by a small inline script that skips it. Their stylesheets are fetched in the
 * same round (`preload as=style`, which applies nothing): Vite still links each one as its import
 * runs, in the order that decides the cascade (styles/global-styles.ts), and waits for it, so
 * without this each import's stylesheets were one more round (measured: the first stylesheet
 * asked at 6.1 s with every file 3 s late, after the chunks had come in at 6 s).
 *
 * Each entry is found by the module it holds, before Vite drops the JS of a chunk that only
 * imports stylesheets (global-styles.ts: its stylesheets are kept, its empty JS is not), and a
 * build where one is missing fails. Guard: tests/web/boot-preload.test.ts.
 */
/** What boot.ts and boot-shell.ts import at start: main, the App, the plugin loader and the global stylesheets. */
export const PRELOAD_ENTRIES = ['src/main.tsx', 'src/App.tsx', 'src/plugins/loader.ts', 'src/styles/global-styles.ts'] as const;

type Chunk = OutputChunk & { viteMetadata?: { importedCss?: Set<string> } };
export type ConsolePreloads = { files: string[]; styles: string[] };

/**
 * Every file the console's first render needs, in the order to ask for them: the chunks holding
 * the entries (`root` is Vite's root, web/), their static imports, and their stylesheets. Read
 * from the bundle before Vite drops pure-stylesheet chunks; `inIndexHtml` filters it after.
 */
export function consolePreloads(bundle: OutputBundle, root: string): ConsolePreloads {
  const chunks = Object.values(bundle).filter((o): o is Chunk => o.type === 'chunk');
  const byFile = new Map(chunks.map((c) => [c.fileName, c]));
  const norm = (id: string) => id.replace(/\\/g, '/');
  const closure = (from: Chunk[]) => {
    const out: string[] = [];
    const add = (file: string) => {
      if (out.includes(file) || !byFile.has(file)) return;
      out.push(file);
      for (const dep of byFile.get(file)!.imports) add(dep);
    };
    for (const c of from) add(c.fileName);
    return out;
  };
  const picked = PRELOAD_ENTRIES.map((entry) => {
    const id = norm(path.resolve(root, entry));
    const chunk = chunks.find((c) => c.facadeModuleId && norm(c.facadeModuleId) === id) ?? chunks.find((c) => c.moduleIds.some((m) => norm(m) === id));
    if (!chunk) throw new Error(`boot-preload: no chunk of the build holds ${entry}`);
    return chunk;
  });
  // The page's entry and what it imports statically: Vite links those itself.
  const own = new Set(closure(chunks.filter((c) => c.isEntry)));
  const files = closure(picked).filter((file) => !own.has(file));
  const styles: string[] = [];
  for (const file of files) for (const css of byFile.get(file)?.viteMetadata?.importedCss ?? []) if (!styles.includes(css)) styles.push(css);
  return { files, styles };
}

/** What is still in the final bundle (a pure-stylesheet chunk's JS is gone; its stylesheets stay). */
export function inIndexHtml(p: ConsolePreloads, bundle: OutputBundle): ConsolePreloads {
  return { files: p.files.filter((f) => f in bundle), styles: p.styles.filter((f) => f in bundle) };
}

/** The inline script index.html runs as it parses (its module entry runs only after the parse). */
export function preloadScript(p: ConsolePreloads, base = '/'): string {
  const href = (f: string) => `${base}${f}`;
  return `<script>
      // The console's code and its stylesheets, asked for now rather than one import after another
      // (web/boot-preload.ts). Credentials as Vite's own links (crossOrigin ''), so each is reused.
      (function () {
        // Room for every file of the start in the resource timing (the boot line reads it).
        try { performance.setResourceTimingBufferSize(1500); } catch (e) { /* none */ }
        if (location.pathname === '/popout' || location.pathname.indexOf('/popout/') === 0) return;
        var ask = function (rel, href) {
          var l = document.createElement('link'); l.rel = rel; if (rel === 'preload') l.as = 'style';
          l.crossOrigin = ''; l.href = href; document.head.appendChild(l);
        };
        ${JSON.stringify(p.files.map(href))}.forEach(function (href) { ask('modulepreload', href); });
        ${JSON.stringify(p.styles.map(href))}.forEach(function (href) { ask('preload', href); });
      })();
    </script>`;
}

export function bootPreload(): Plugin {
  let root = '';
  let base = '/';
  let picked: ConsolePreloads | null = null;
  return {
    name: 'walnut-boot-preload',
    apply: 'build',
    configResolved(config) { root = config.root; base = config.base; },
    // Before vite:css-post drops the JS of global-styles' chunk and its record of the stylesheets.
    generateBundle: { order: 'pre', handler(_options, bundle) { picked = consolePreloads(bundle, root); } },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (!ctx.bundle) return html;
        if (!picked) throw new Error('boot-preload: the bundle was not read before index.html');
        const p = inIndexHtml(picked, ctx.bundle);
        if (!p.files.length || !p.styles.length) throw new Error('boot-preload: no chunk or stylesheet left to ask for');
        // A function, so a `$` in a file name goes in literally (a replacement string expands $& and $1).
        return html.replace('</head>', () => `    ${preloadScript(p, base)}\n  </head>`);
      },
    },
  };
}
