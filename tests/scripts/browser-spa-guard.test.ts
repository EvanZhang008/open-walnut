/**
 * The browser specs run on a build of this tree's front end (tests/e2e/browser/test-spa.ts), not
 * on the Vite dev server, whose 3,052 module requests a page load made a page load take 7 to 70 s
 * on a loaded host (2026-12-14: session-outline-rewind's reload ran past its test, keyboard-triage's
 * past the 30 s an Undo waits for its page). This fails when:
 *   - a run would start on the dev server without PW_DEV_SPA=1;
 *   - a browser test file not listed in dev-spa-specs.ts reaches what only the dev server has: a
 *     source module imported or fetched by its /src/ address, Vite's own /@vite/, /@fs/, /@id/ or
 *     /node_modules/.vite/ addresses (page-modules.ts is the way to the app's modules on both),
 *     or a module's or function's name in a stack;
 *   - a spec names a module page-modules.ts does not offer;
 *   - the web code gates something on `import.meta.env.DEV` outside the dev server's own
 *     mechanics (a test hook so gated is missing from the build the specs run on: use TEST_HOOKS,
 *     web/src/utils/test-hooks.ts);
 *   - the web code sets a test hook global that scripts/test-hook-markers.mjs does not name (the
 *     release check would not see it ship);
 *   - dev-spa-specs.ts lists a file while no project runs it on the dev server.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { prepareTestSpa, spaMode } from '../e2e/browser/test-spa'
import { TEST_HOOK_MARKERS } from '../../scripts/test-hook-markers.mjs'
import { DEV_SPA_SPECS } from '../e2e/browser/dev-spa-specs'

const ROOT = path.resolve(import.meta.dirname, '../..')
const BROWSER = path.join(ROOT, 'tests/e2e/browser')
/** The dev server's own fixture and the files that describe the two modes. */
const FIXTURE_FILES = new Set(['fixture-front.ts', 'fixture-warm.ts', 'test-spa.ts', 'page-modules.ts', 'dev-spa-specs.ts'])

function browserFiles(dir = BROWSER): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) { if (!['node_modules', 'fixtures', 'test-results'].includes(entry.name)) out.push(...browserFiles(p)) }
    else if (/\.ts$/.test(entry.name) && !/\.local\.spec\.ts$/.test(entry.name)) out.push(p)
  }
  return out
}

/** Lines of `text` that reach an address only the Vite dev server answers. Comments are skipped. */
export function devServerReaches(text: string): number[] {
  const patterns = [
    // an import of a source module, Vite's client or a dependency by its address
    /\bimport\(\s*(?:\/\*[^*]*\*\/\s*)?(?:new URL\(\s*)?['"`]\/(?:src|@vite|@fs|@id|@react-refresh|node_modules)\//,
    // an import whose address is a variable (how a spec hid a /src/ path from the type checker)
    /\bimport\(\s*\/\*\s*@vite-ignore\s*\*\/\s*\w+\s*\)/,
    // a fetch of a source module or a Vite address
    /\b(?:request|fetch)\b[^\n]*\(\s*[`'"](?:\$\{[^}]*\})?\/(?:src|@vite|@fs|@id|node_modules\/\.vite)\//,
    // a page sent to one, a script added from one, or a request to one waited for or routed, by its
    // address (a predicate that also knows the build's address, as phone-head.spec.ts has, is fine)
    /\b(?:goto|addScriptTag|route|waitForResponse|waitForRequest)\(\s*(?:\{\s*url:\s*)?['"`](?:\*\*|\$\{[^}]*\})?\/(?:src|@vite|@fs|@id)\//,
    // an address put together from a base and one (a file path such as `repoDir + '/src/'` is fine)
    /\b\w*(?:base|origin|url|host)\w*\s*\+\s*['"`]\/(?:src|@vite|@fs|@id)\//i,
    // the dev server's pre-bundled dependencies
    /['"`]\/node_modules\/\.vite\/deps\//,
    // code told apart by the stack it runs on: a stack names a module or a function only on the
    // dev server (a build's frames are its chunks, its names minified); what a callback runs is
    // in its own text on both (column-complete-close.spec.ts). A stack only printed is fine.
    /\bnew Error\(\)\.stack\b[^\n]*\)\s*\.(?:includes|match|indexOf|startsWith)\(|\.test\([^\n]*\bnew Error\(\)\.stack\b/,
  ]
  const hits: number[] = []
  text.split('\n').forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return
    if (patterns.some((re) => re.test(line))) hits.push(i + 1)
  })
  return hits
}

const PAGE_MODULES_FILE = path.join(ROOT, 'web/src/test-hooks/page-modules.ts')
const offered = (): Set<string> => new Set([...fs.readFileSync(PAGE_MODULES_FILE, 'utf8').matchAll(/^\s*'([^']+)':\s*\(\)\s*=>\s*import\(/gm)].map((m) => m[1]!))
/**
 * The modules a file asks the page for: by the registry's name (`__walnutPageModules['x']`, `?.['x']`),
 * and by a name the file holds it in (`const mods = window.__walnutPageModules; mods['x']()`).
 */
export const asked = (text: string): string[] => {
  const keys = [...text.matchAll(/__walnutPageModules[!?.]*\s*\[\s*['"`]([^'"`]+)['"`]\s*\]/g)].map((m) => m[1]!)
  const holders = [...text.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=[^;\n]*__walnutPageModules\b/g)].map((m) => m[1]!)
  for (const name of holders) {
    for (const m of text.matchAll(new RegExp(`\\b${name}[!?.]*\\s*\\[\\s*['"\`]([^'"\`$]+)['"\`]\\s*\\]`, 'g'))) keys.push(m[1]!)
  }
  return [...new Set(keys)]
}

/** Whether code reads which mode Vite runs in: a hook gated on it is missing from the build the specs run on. */
export const readsMode = (text: string): boolean =>
  /import\.meta\.env(?:\.(?:DEV|PROD|MODE)\b|\??\.?\[\s*['"`](?:DEV|PROD|MODE)['"`]\s*\])/.test(text)
  || /\{[^}]*\b(?:DEV|PROD|MODE)\b[^}]*\}\s*=\s*import\.meta\.env\b/.test(text)

/** Files of web/src that may read import.meta.env.DEV: the dev server's own mechanics, each with why. */
const DEV_GATES: Record<string, string> = {
  'web/src/boot.ts': 'holdDevLoad: only the dev server loads main through a module script that holds `load`',
  'web/src/boot-shell.ts': 'holdDevLoad for App, and the dev server adds a module\'s styles when it runs (the global stylesheets wait for the app)',
  'web/src/utils/dev-load-hold-script.ts': 'the hold itself: a build has no module script to add',
  'web/src/utils/test-hooks.ts': 'TEST_HOOKS: the dev server has the test hooks too',
}

describe('the browser specs run on a build of this tree', () => {
  it('a run uses the build unless PW_DEV_SPA=1 asks for the dev server', () => {
    expect(spaMode({})).toBe('built')
    expect(spaMode({ PW_BUILT_SPA: '0' })).toBe('built')
    expect(spaMode({ PW_DEV_SPA: '1' })).toBe('dev')
    const config = fs.readFileSync(path.join(ROOT, 'playwright.config.ts'), 'utf8')
    // The build is prepared once the run holds the machine's gate, and before the config is made.
    expect(config.indexOf('engageGate(')).toBeGreaterThan(0)
    expect(config.indexOf('prepareTestSpa()')).toBeGreaterThan(config.indexOf('engageGate('))
    expect(config.indexOf('prepareTestSpa()')).toBeLessThan(config.indexOf('export default defineConfig('))
  })

  it('only the runner of a `playwright test` builds; a caller\'s own build and the dev server are kept', () => {
    const run = ['node', 'playwright', 'test']
    // Each of these returns before any build: nothing set, nothing built.
    for (const [argv, env] of [
      [run, { TEST_WORKER_INDEX: '0' }],
      [run, { VITEST: 'true' }],
      [['node', 'playwright', 'test', '--list'], {}],
      [['node', 'playwright', 'test', '--list=json'], {}],
      [['node', 'playwright', 'test', '--help'], {}],
      [['node', 'playwright', 'test', '-h'], {}],
      [['node', 'playwright', 'show-report'], {}],
    ] as Array<[string[], NodeJS.ProcessEnv]>) {
      const e = { ...env }
      prepareTestSpa(argv, e)
      expect(e.PW_BUILT_SPA, argv.join(' ')).toBeUndefined()
      expect(e.WALNUT_WEB_STATIC_DIR, argv.join(' ')).toBeUndefined()
    }
    const own = { PW_BUILT_SPA: '1', WALNUT_WEB_STATIC_DIR: '/x/static', PW_DEV_SPA: '1' }
    prepareTestSpa(run, own)
    expect(own).toEqual({ PW_BUILT_SPA: '1', WALNUT_WEB_STATIC_DIR: '/x/static', PW_DEV_SPA: '1' })
    const dev: NodeJS.ProcessEnv = { PW_DEV_SPA: '1', PW_BUILT_SPA: '1' }
    prepareTestSpa(run, dev)
    expect(dev).toEqual({ PW_DEV_SPA: '1' })
  })

  it('no browser test file outside dev-spa-specs.ts reaches what only the dev server has', () => {
    const found: string[] = []
    for (const file of browserFiles()) {
      const name = path.relative(BROWSER, file)
      if (FIXTURE_FILES.has(name) || name in DEV_SPA_SPECS) continue
      for (const line of devServerReaches(fs.readFileSync(file, 'utf8'))) found.push(`${name}:${line}`)
    }
    expect(found, 'reach the app\'s modules through window.__walnutPageModules (tests/e2e/browser/page-modules.ts)').toEqual([])
  })

  it('every module a spec asks the page for is one page-modules.ts offers', () => {
    const have = offered()
    expect(have.size).toBeGreaterThan(10)
    const missing: string[] = []
    for (const file of browserFiles()) {
      if (FIXTURE_FILES.has(path.relative(BROWSER, file))) continue
      for (const want of asked(fs.readFileSync(file, 'utf8'))) if (!have.has(want)) missing.push(`${path.relative(BROWSER, file)}: ${want}`)
    }
    expect(missing).toEqual([])
  })

  it('the web code gates on the dev server\'s mode (import.meta.env DEV, PROD or MODE) only for its own mechanics', () => {
    const found: string[] = []
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(p)
        else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          const rel = path.relative(ROOT, p)
          if (readsMode(fs.readFileSync(p, 'utf8')) && !(rel in DEV_GATES)) found.push(rel)
        }
      }
    }
    walk(path.join(ROOT, 'web/src'))
    expect(found, 'a test hook goes behind TEST_HOOKS (web/src/utils/test-hooks.ts); a dev server mechanism joins DEV_GATES with why').toEqual([])
    for (const file of Object.keys(DEV_GATES)) expect(fs.existsSync(path.join(ROOT, file)), file).toBe(true)
  })

  it('every global a TEST_HOOKS module sets is one the release check looks for', () => {
    const found: string[] = []
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(p)
        else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          const text = fs.readFileSync(p, 'utf8')
          if (!/\bTEST_HOOKS\b/.test(text) || p.endsWith(path.join('utils', 'test-hooks.ts'))) continue
          for (const m of text.matchAll(/\b__walnut\w+/g)) if (!TEST_HOOK_MARKERS.includes(m[0])) found.push(`${path.relative(ROOT, p)}: ${m[0]}`)
        }
      }
    }
    walk(path.join(ROOT, 'web/src'))
    expect(found, 'name it in scripts/test-hook-markers.mjs').toEqual([])
  })

  it('a spec that reads a timer\'s callback keeps its timer outside the console\'s own wrapper', () => {
    // The console wraps every timer's callback (web/src/utils/trace-dispatchers.ts): a timer an
    // init script set by assignment sees the wrapper's text, never the code's callback.
    const found: string[] = []
    for (const file of browserFiles()) {
      const text = fs.readFileSync(file, 'utf8')
      if (!/\bsetTimeout\b/.test(text) || !/\bString\((?:fn|cb)\)|\b(?:fn|cb)\.toString\(\)/.test(text)) continue
      if (!/defineProperty\(window, 'setTimeout'/.test(text)) found.push(path.relative(BROWSER, file))
    }
    expect(found, 'define window.setTimeout with a getter and a setter (column-complete-close.spec.ts holdTick)').toEqual([])
  })

  it('dev-spa-specs.ts lists no file: no project runs one on the dev server', () => {
    // A listed spec would run on the build with every other one and meet none of what it needs.
    expect(Object.keys(DEV_SPA_SPECS)).toEqual([])
  })

  it('the scan finds the shapes the specs used, and passes the ways that work on a build', () => {
    const old = [
      "    const client = await import('/src/api/client.ts')",
      "  const { ConfirmDialog } = await import(new URL('/src/components/common/ConfirmDialog.tsx', window.location.origin).href);",
      '    const module = await import(/* @vite-ignore */ modulePath)',
      "  expect((await request.get(`${base}/src/plugins/plugin-passwords.ts`)).status()).toBe(200)",
      "  const own = await page.request.get('/src/utils/ui-prefs-retry.ts')",
      "  .find((u) => u.startsWith('/node_modules/.vite/deps/' + file + '?v='))",
      "const mod = await import('/src/plugins/plugin-passwords.ts' as string)",
      "  const res = await request.get('/@vite/client')",
      "  await page.goto('/src/main.tsx')",
      "  await page.addScriptTag({ url: '/@vite/client', type: 'module' })",
      "  const res = await page.request.get(base + '/src/api/ws.ts')",
      "      if (typeof fn === 'function' && delay === 400 && (new Error().stack ?? '').includes('useColumnCompleteClose')) {",
      "    if (ms !== 1500 || typeof fn !== 'function' || !/release-offscreen-layers/.test(new Error().stack ?? '')) return orig(fn, ms)",
    ].join('\n')
    expect(devServerReaches(old)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])
    const now = [
      "    const client = await window.__walnutPageModules['/src/api/client.ts']()",
      "  expect(scripts).toContain(moduleUrl('/src/pages/NotesPage.tsx'))",
      "  const pane = diff.locator('.session-diff-filepane[data-file-path$=\"/src/app.ts\"]')",
      "  // import('/src/api/client.ts') reached only the dev server",
      "  await page.goto('/')",
      "  expect(await page.locator('script[src*=\"/@vite/client\"]').count()).toBe(0)",
      "        held.push({ cb, at: (new Error().stack ?? '').split('\\n').slice(2, 4).join(' <- ').trim() })",
      "      if (typeof fn === 'function' && delay === 400 && /column-done/.test(String(fn))) {",
      "  await page.route((url) => url.pathname.endsWith('/src/main.tsx') || /^\\/assets\\/index-[\\w-]+\\.js$/.test(url.pathname), hold)",
    ].join('\n')
    expect(devServerReaches(now)).toEqual([])
    expect(asked("await window.__walnutPageModules['/src/api/ws.ts']() ; (w as X).__walnutPageModules!['react']()")).toEqual(['/src/api/ws.ts', 'react'])
    expect(asked("const mods = window.__walnutPageModules\nconst ns = await mods['react-dom/client']()\nawait mods?.['/src/nope.ts']()\nhandlers['save']()")).toEqual(['react-dom/client', '/src/nope.ts'])
    expect(devServerReaches("const file = repoDir + '/src/app.ts'")).toEqual([])
    // A key the registry does not offer is reported.
    expect(asked("await window.__walnutPageModules['/src/nope.ts']()").filter((k) => !offered().has(k))).toEqual(['/src/nope.ts'])
    expect(readsMode("if (import.meta.env.PROD) x()\n")).toBe(true)
    expect(readsMode("const { DEV } = import.meta.env\n")).toBe(true)
    expect(readsMode("if (import.meta.env['MODE'] === 'x') y()\n")).toBe(true)
    expect(readsMode("if (TEST_HOOKS) x()\n")).toBe(false)
  })
})
