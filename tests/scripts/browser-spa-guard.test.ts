/**
 * The browser specs run on a build of this tree's front end (tests/e2e/browser/test-spa.ts), not
 * on the Vite dev server, whose 3,052 module requests a page load made a page load take 7 to 70 s
 * on a loaded host (2026-12-14: session-outline-rewind's reload ran past its test, keyboard-triage's
 * past the 30 s an Undo waits for its page). This fails when:
 *   - a run would start on the dev server without PW_DEV_SPA=1;
 *   - a browser test file not listed in dev-spa-specs.ts reaches what only the dev server has: a
 *     source module imported or fetched by its /src/ address, Vite's own /@vite/, /@fs/, /@id/ or
 *     /node_modules/.vite/ addresses (page-modules.ts is the way to the app's modules on both);
 *   - a spec names a module page-modules.ts does not offer;
 *   - the web code gates something on `import.meta.env.DEV` outside the dev server's own
 *     mechanics (a test hook so gated is missing from the build the specs run on: use TEST_HOOKS,
 *     web/src/utils/test-hooks.ts);
 *   - dev-spa-specs.ts lists a file while no project runs it on the dev server.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { spaMode } from '../e2e/browser/test-spa'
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
    // the dev server's pre-bundled dependencies
    /['"`]\/node_modules\/\.vite\/deps\//,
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
const asked = (text: string): string[] => [...text.matchAll(/__walnutPageModules!?\s*\[\s*['"]([^'"]+)['"]\s*\]/g)].map((m) => m[1]!)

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
    // The build is prepared before the fixture servers' mode is read from the environment.
    expect(config.indexOf('prepareTestSpa()')).toBeGreaterThan(0)
    expect(config.indexOf('prepareTestSpa()')).toBeLessThan(config.indexOf("const builtSpa = process.env.PW_BUILT_SPA === '1'"))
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

  it('the web code gates on import.meta.env.DEV only for the dev server\'s own mechanics', () => {
    const found: string[] = []
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(p)
        else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          const rel = path.relative(ROOT, p)
          if (/import\.meta\.env\.DEV\b/.test(fs.readFileSync(p, 'utf8')) && !(rel in DEV_GATES)) found.push(rel)
        }
      }
    }
    walk(path.join(ROOT, 'web/src'))
    expect(found, 'a test hook goes behind TEST_HOOKS (web/src/utils/test-hooks.ts); a dev server mechanism joins DEV_GATES with why').toEqual([])
    for (const file of Object.keys(DEV_GATES)) expect(fs.existsSync(path.join(ROOT, file)), file).toBe(true)
  })

  it('dev-spa-specs.ts names no file while no project runs one on the dev server', () => {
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
    ].join('\n')
    expect(devServerReaches(old)).toEqual([1, 2, 3, 4, 5, 6, 7])
    const now = [
      "    const client = await window.__walnutPageModules['/src/api/client.ts']()",
      "  expect(scripts).toContain(moduleUrl('/src/pages/NotesPage.tsx'))",
      "  const pane = diff.locator('.session-diff-filepane[data-file-path$=\"/src/app.ts\"]')",
      "  // import('/src/api/client.ts') reached only the dev server",
      "  await page.goto('/')",
    ].join('\n')
    expect(devServerReaches(now)).toEqual([])
    expect(asked("await window.__walnutPageModules['/src/api/ws.ts']() ; (w as X).__walnutPageModules!['react']()")).toEqual(['/src/api/ws.ts', 'react'])
  })
})
