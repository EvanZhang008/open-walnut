/**
 * A list item in a canvas text box wraps under its own text, not under its marker
 * (web/src/components/drawing/text-lists.ts, wrapListLine). The editor wraps text in one internal
 * function, wrapText, that no prop or export reaches, so its one call to wrapLine asks a page-wide
 * hook first: two edited lines of the pinned editor (0.18.1, its dev and its production build),
 * made here as the files load rather than as a patch file, because the production build is one
 * minified line of 230 KB.
 *
 * An editor whose files no longer hold the line stops the build and the dev server with what to
 * do, and tests/web/excalidraw-list-wrap.test.ts fails on it, so an upgrade cannot drop it quietly.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { Plugin } from 'vite';
import { packageRoot } from './vendor-assets';

const HOOK = 'globalThis.__walnutWrapLine';

/** Each build's file, the line wrapText calls wrapLine with, and the line that asks the hook first. */
export const EDITS = [
  {
    file: 'dist/dev/chunk-4FTI6OG3.js',
    from: 'const wrappedLine = wrapLine(originalLine, font, maxWidth);',
    to: `const wrappedLine = typeof ${HOOK} === "function" ? ${HOOK}(originalLine, font, maxWidth, wrapLine, getLineWidth) : wrapLine(originalLine, font, maxWidth);`,
  },
  {
    file: 'dist/prod/chunk-K2UTITRG.js',
    from: 'let s=Y6(i,t,n);r.push(...s)',
    to: `let s=typeof ${HOOK}=="function"?${HOOK}(i,t,n,Y6,En):Y6(i,t,n);r.push(...s)`,
  },
] as const;

const PACKAGE = '@excalidraw/excalidraw';

/** The installed editor's folder. */
export function editorDir(): string {
  return packageRoot(createRequire(import.meta.url), PACKAGE);
}

/** The edited text of one file, or why it cannot be made. */
export function editFile(code: string, edit: (typeof EDITS)[number]): { code: string } | { error: string } {
  const at = code.indexOf(edit.from);
  if (at === -1 || code.indexOf(edit.from, at + 1) !== -1) {
    return { error: `${PACKAGE}/${edit.file} no longer holds its wrapText call once (an editor upgrade?): update EDITS in web/excalidraw-list-wrap.ts for the new build, or drop the list wrap` };
  }
  return { code: code.slice(0, at) + edit.to + code.slice(at + edit.from.length) };
}

function editFor(id: string) {
  const clean = id.split('?')[0].replace(/\\/g, '/');
  return EDITS.find((e) => clean.endsWith(`/${PACKAGE}/${e.file}`));
}

function apply(code: string, id: string): string | null {
  const edit = editFor(id);
  if (!edit) return null;
  const out = editFile(code, edit);
  if ('error' in out) throw new Error(out.error);
  return out.code;
}

export function excalidrawListWrap(): Plugin {
  return {
    name: 'walnut-excalidraw-list-wrap',
    enforce: 'pre',
    config(_config, env) {
      // Checked up front, so a changed editor stops the server or build at once, not on first use.
      const dir = editorDir();
      for (const edit of EDITS) {
        const out = editFile(fs.readFileSync(path.join(dir, edit.file), 'utf8'), edit);
        if ('error' in out) throw new Error(out.error);
      }
      if (env.command !== 'serve') return undefined;
      // The dev server bundles the editor ahead of time with esbuild, where transform never runs.
      return {
        optimizeDeps: {
          esbuildOptions: {
            plugins: [{
              name: 'walnut-excalidraw-list-wrap',
              setup(build) {
                build.onLoad({ filter: /@excalidraw[\\/]excalidraw[\\/]dist[\\/](dev|prod)[\\/]chunk-[A-Z0-9]+\.js$/ }, async (args) => {
                  const code = await fs.promises.readFile(args.path, 'utf8');
                  const edited = apply(code, args.path);
                  return edited === null ? undefined : { contents: edited, loader: 'js' };
                });
              },
            }],
          },
        },
      };
    },
    transform(code, id) {
      const edited = apply(code, id);
      return edited === null ? null : { code: edited, map: null };
    },
  };
}
