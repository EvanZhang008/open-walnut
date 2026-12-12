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
 * Guard: tests/web/boot-preload.test.ts.
 */
/** What boot.ts and boot-shell.ts import at start: main, the App, the plugin loader and the global stylesheets. */
export const PRELOAD_ENTRIES = ['src/main.tsx', 'src/App.tsx', 'src/plugins/loader.ts', 'src/styles/global-styles.ts'] as const;

/** The stylesheets of those chunks, in their order (Vite records them as `viteMetadata.importedCss`). */
export function consoleStylePreloads(bundle: OutputBundle, scripts: readonly string[]): string[] {
  const out: string[] = [];
  for (const file of scripts) {
    const chunk = bundle[file] as (OutputChunk & { viteMetadata?: { importedCss?: Set<string> } }) | undefined;
    for (const css of chunk?.viteMetadata?.importedCss ?? []) if (!out.includes(css)) out.push(css);
  }
  return out;
}

/** Every JS file the console's first render needs, in the order to ask for them. */
export function consolePreloads(bundle: OutputBundle): string[] {
  const chunks = Object.values(bundle).filter((o): o is OutputChunk => o.type === 'chunk');
  const byFile = new Map(chunks.map((c) => [c.fileName, c]));
  const out: string[] = [];
  const add = (file: string) => {
    if (out.includes(file)) return;
    const chunk = byFile.get(file);
    if (!chunk) return;
    out.push(file);
    for (const dep of chunk.imports) add(dep);
  };
  for (const entry of PRELOAD_ENTRIES) {
    const chunk = chunks.find((c) => c.facadeModuleId?.replace(/\\/g, '/').endsWith(`/${entry}`));
    if (chunk) add(chunk.fileName);
  }
  // The page's own entry is already a module script of index.html.
  return out.filter((file) => !byFile.get(file)?.isEntry);
}

/** The inline script index.html runs as it parses (its module entry runs only after the parse). */
export function preloadScript(files: readonly string[], styles: readonly string[] = []): string {
  return `<script>
      // The console's code and its stylesheets, asked for now rather than one import after another
      // (web/boot-preload.ts). Credentials as Vite's own links (crossOrigin ''), so each is reused.
      if (!(location.pathname === '/popout' || location.pathname.indexOf('/popout/') === 0)) {
        var ask = function (rel, href) {
          var l = document.createElement('link'); l.rel = rel; if (rel === 'preload') l.as = 'style';
          l.crossOrigin = ''; l.href = href; document.head.appendChild(l);
        };
        ${JSON.stringify(files.map((f) => `/${f}`))}.forEach(function (href) { ask('modulepreload', href); });
        ${JSON.stringify(styles.map((f) => `/${f}`))}.forEach(function (href) { ask('preload', href); });
      }
    </script>`;
}

export function bootPreload(): Plugin {
  return {
    name: 'walnut-boot-preload',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (!ctx.bundle) return html;
        const files = consolePreloads(ctx.bundle);
        if (files.length === 0) throw new Error('boot-preload: found neither main.tsx nor App.tsx in the bundle');
        return html.replace('</head>', `    ${preloadScript(files, consoleStylePreloads(ctx.bundle, files))}\n  </head>`);
      },
    },
  };
}
