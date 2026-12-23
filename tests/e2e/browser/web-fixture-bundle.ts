/**
 * How a spec bundles a piece of the web app into a page of its own with esbuild (a component on
 * a bare fixture page): resolved the way the app's own Vite build resolves it, so a module the app
 * reaches resolves here too.
 *
 * `conditions: ['production']`: a package may export a file under build conditions only (the
 * drawing editor's `@excalidraw/excalidraw/index.css` has just `development` and `production`).
 * Vite always sets one of them; esbuild sets neither unless asked, and every spec whose component
 * reached the editor (ChatInput, through the composer's Draw) failed to build (2026-11-16).
 *
 * Vite's `?raw` import (a file's text as the default export: the Board's frame scripts in
 * TaskBoardPane.tsx) loads as text too; esbuild alone has no such suffix, and every spec whose
 * component reached the Board failed to build ("No matching export ... for import default",
 * 2026-11-16). `?url` (the pdf reader's worker) and `?worker&url` (the voice stop word's audio
 * worklet) load as a data: URL of the module, bundled first when it is a worker: ChatInput reached
 * the worklet and its spec failed to build the same way (2026-12-23). `VITE_IMPORT_SUFFIXES` lists
 * the suffixes handled here.
 *
 * Guard: tests/scripts/web-fixture-bundle-ratchet.test.ts (every spec that bundles web/src with
 * esbuild builds through this).
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { build, type BuildOptions, type BuildResult, type Plugin } from 'esbuild'

/** The Vite import suffixes (`./file?raw`) a fixture build understands, as the app's build does. */
export const VITE_IMPORT_SUFFIXES = ['raw', 'url', 'worker&url'] as const

const WEB_SRC = path.resolve('web/src')

type Suffix = (typeof VITE_IMPORT_SUFFIXES)[number]

/** What each suffix's import gives as its default export, from the file it names. */
const DEFAULT_EXPORT: Record<Suffix, (file: string) => Promise<string>> = {
  raw: (file) => fs.readFile(file, 'utf8'),
  url: async (file) => moduleUrl(await fs.readFile(file, 'utf8')),
  'worker&url': async (file) => {
    const built = await build({ entryPoints: [file], bundle: true, write: false, format: 'esm', platform: 'browser', logLevel: 'silent' })
    return moduleUrl(built.outputFiles[0]!.text)
  },
}

const moduleUrl = (js: string) => `data:text/javascript;base64,${Buffer.from(js).toString('base64')}`

/** `import text from './x.js?raw'` and the other suffixes: the default export the app's build gives. */
const viteSuffixes: Plugin = {
  name: 'vite-suffixes',
  setup(b) {
    for (const suffix of VITE_IMPORT_SUFFIXES) {
      const end = `?${suffix}`
      const namespace = `vite-${suffix.replace('&', '-')}`
      b.onResolve({ filter: new RegExp(`[^?]\\?${suffix}$`) }, async (args) => {
        const spec = args.path.slice(0, -end.length)
        if (spec.startsWith('@/')) return { path: path.join(WEB_SRC, spec.slice(2)), namespace }
        if (spec.startsWith('.')) return { path: path.resolve(args.resolveDir, spec), namespace }
        const found = await b.resolve(spec, { kind: args.kind, resolveDir: args.resolveDir })
        return found.errors.length ? { errors: found.errors } : { path: found.path, namespace }
      })
      b.onLoad({ filter: /.*/, namespace }, async (args) => ({ contents: await DEFAULT_EXPORT[suffix](args.path), loader: 'text' }))
    }
  },
}

export interface WebFixtureBundle {
  /** The fixture page's script: what it imports from web/src (`./src/...`, `@/...`) is bundled. */
  contents: string
  sourcefile: string
  /** More aliases, for a module a component imports from outside web/ (`@open-walnut/core`). */
  alias?: Record<string, string>
  define?: Record<string, string>
}

export function webFixtureBuildOptions(fixture: WebFixtureBundle): BuildOptions & { write: false } {
  return {
    stdin: { contents: fixture.contents, resolveDir: path.resolve('web'), sourcefile: fixture.sourcefile, loader: 'tsx' },
    bundle: true,
    jsx: 'automatic',
    write: false,
    loader: { '.css': 'empty' },
    format: 'iife',
    platform: 'browser',
    conditions: ['production'],
    alias: {
      react: path.resolve('web/node_modules/react'),
      'react-dom': path.resolve('web/node_modules/react-dom'),
      '@': path.resolve('web/src'),
      ...fixture.alias,
    },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false', ...fixture.define },
    plugins: [viteSuffixes],
    logLevel: 'silent',
  }
}

/** The fixture page's whole script. */
export async function bundleWebFixture(fixture: WebFixtureBundle): Promise<string> {
  const result: BuildResult<{ write: false }> = await build(webFixtureBuildOptions(fixture))
  return result.outputFiles[0]!.text
}
