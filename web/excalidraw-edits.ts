/**
 * Edits Walnut makes to the pinned drawing editor (@excalidraw/excalidraw 0.18.1) as its files
 * load, for what no prop or export reaches: each is a few exact strings of its dev and its
 * production build, made here rather than as a patch file because the production build is one
 * minified line of 230 KB. The edits themselves live with their reason:
 * - web/excalidraw-list-wrap.ts: a list item in a text box wraps under its own words.
 * - web/excalidraw-canvas-reuse.ts: a shape drawn again reuses its own cache canvas.
 *
 * An editor whose files no longer hold an edit's text once stops the build and the dev server
 * with what to do, and tests/web/excalidraw-edits.test.ts fails on it, so an upgrade cannot drop
 * one quietly.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import type { Plugin } from 'vite';
import { packageRoot } from './vendor-assets';

export interface EditorEdit {
  /** The editor's file, from its package folder. */
  file: string;
  /** Text found exactly once in that file, and what replaces it. */
  from: string;
  to: string;
  /** What the edit is for, and the module that owns it, for the error an upgrade meets. */
  what: string;
}

export const EDITOR_PACKAGE = '@excalidraw/excalidraw';

/** The installed editor's folder. */
export function editorDir(): string {
  return packageRoot(createRequire(import.meta.url), EDITOR_PACKAGE);
}

/** The edited text of one file, or why it cannot be made. */
export function editFile(code: string, edit: EditorEdit): { code: string } | { error: string } {
  const at = code.indexOf(edit.from);
  if (at === -1 || code.indexOf(edit.from, at + 1) !== -1) {
    return { error: `${EDITOR_PACKAGE}/${edit.file} no longer holds the text of an edit once (an editor upgrade?): ${edit.what}. Update that edit for the new build, or drop it` };
  }
  return { code: code.slice(0, at) + edit.to + code.slice(at + edit.from.length) };
}

/** Every edit of one file, in order; null when the file takes none. */
export function applyEdits(code: string, id: string, edits: readonly EditorEdit[]): string | null {
  const clean = id.split('?')[0].replace(/\\/g, '/');
  const mine = edits.filter((e) => clean.endsWith(`/${EDITOR_PACKAGE}/${e.file}`));
  if (!mine.length) return null;
  let out = code;
  for (const edit of mine) {
    const next = editFile(out, edit);
    if ('error' in next) throw new Error(next.error);
    out = next.code;
  }
  return out;
}

export function excalidrawEdits(edits: readonly EditorEdit[]): Plugin {
  return {
    name: 'walnut-excalidraw-edits',
    enforce: 'pre',
    config(_config, env) {
      // Checked up front, so a changed editor stops the server or build at once, not on first use.
      const dir = editorDir();
      for (const file of new Set(edits.map((e) => e.file))) {
        applyEdits(fs.readFileSync(path.join(dir, file), 'utf8'), `/${EDITOR_PACKAGE}/${file}`, edits);
      }
      if (env.command !== 'serve') return undefined;
      // The dev server bundles the editor ahead of time with esbuild, where transform never runs.
      return {
        optimizeDeps: {
          esbuildOptions: {
            plugins: [{
              // The edits' own text in the name: Vite hashes the optimizer's options, never this
              // closure, so a changed edit would keep serving a prebundle without it.
              name: `walnut-excalidraw-edits-${createHash('sha256').update(JSON.stringify(edits)).digest('hex').slice(0, 12)}`,
              setup(build) {
                build.onLoad({ filter: /@excalidraw[\\/]excalidraw[\\/]dist[\\/](dev|prod)[\\/]chunk-[A-Z0-9]+\.js$/ }, async (args) => {
                  const code = await fs.promises.readFile(args.path, 'utf8');
                  const edited = applyEdits(code, args.path, edits);
                  return edited === null ? undefined : { contents: edited, loader: 'js' };
                });
              },
            }],
          },
        },
      };
    },
    transform(code, id) {
      const edited = applyEdits(code, id, edits);
      return edited === null ? null : { code: edited, map: null };
    },
  };
}
