/**
 * The source files the chat panel draw guards judge (tests/web/session-panel-draws.test.ts and
 * its random walk), read from the imports: every module of the app a mounted chat panel reaches,
 * every module the guards' rig loads to stand in for the page above it, and the rig's own files.
 *
 * A land that changes one of these runs both guards (tests/setup/slow-tests.ts SLOW_GUARD_SOURCES).
 * The list was written by hand, 39 files of the 1,700 and more a panel reaches (2026-12-18,
 * review): a message row, the phone layout's store and the draw counter the guards read were not
 * on it, so a new read in one of them that ran every open chat's body for a click on the rail
 * reached main with the guards never run. Read from the imports, the list follows the app. It is
 * most of it: a chat panel reaches about 1,730 of the 2,750 files under web/src, a file loaded
 * later (a pane, a menu) included, as the readers ratchet walks them
 * (tests/web/session-panel-readers.test.ts).
 *
 * Read when asked for, once: every one of those files is opened.
 */
import fs from 'node:fs'
import path from 'node:path'
import { IMPORT, resolveImport, WEB } from '../web/web-import-graph.js'

const REPO = path.resolve(WEB, '../..')
const GUARDS = ['tests/web/session-panel-draws.test.ts', 'tests/web/session-panel-draws-random.test.ts']
/** What the readers ratchet walks from (tests/web/session-panel-readers.test.ts): the panel itself. */
const PANEL = 'components/sessions/SessionPanel.tsx'
/** A module of the app named in a test file, by its path or by the `@/` alias: imported, exported onward, mocked, or loaded later. */
const APP_SPEC = /['"](?:(?:\.\.?\/)+web\/src\/|@\/)([^'"]+)['"]/g
/** Another file of the tests named by a path of its own. */
const OWN_SPEC = /(?:from\s+|import\(\s*)['"](\.\.?\/[^'"]+)['"]/g

let sources: readonly string[] | null = null

/** Repo paths, the app's first, each group sorted. */
export function panelDrawSources(): readonly string[] {
  if (sources) return sources
  const app = new Set<string>()
  const reach = (start: string) => {
    const todo = [start]
    while (todo.length > 0) {
      const rel = todo.pop()!
      if (app.has(rel)) continue
      app.add(rel)
      for (const m of fs.readFileSync(path.join(WEB, rel), 'utf-8').matchAll(IMPORT)) {
        const next = resolveImport(rel, m[1]!)
        if (next && !app.has(next)) todo.push(next)
      }
    }
  }
  reach(PANEL)
  const own = new Set<string>()
  const todo = [...GUARDS]
  while (todo.length > 0) {
    const file = todo.pop()!
    if (own.has(file)) continue
    own.add(file)
    const text = fs.readFileSync(path.join(REPO, file), 'utf-8')
    for (const m of text.matchAll(APP_SPEC)) {
      const rel = resolveImport('', `@/${m[1]!}`) ?? (fs.existsSync(path.join(WEB, m[1]!)) && fs.statSync(path.join(WEB, m[1]!)).isFile() ? m[1]! : null)
      if (rel) reach(rel)
    }
    for (const m of text.matchAll(OWN_SPEC)) {
      if (/web\/src\/|node_modules\//.test(m[1]!)) continue
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1]!))
      const next = [`${base}.ts`, `${base}.tsx`, base.replace(/\.js$/, '.ts')].find((c) => fs.existsSync(path.join(REPO, c)) && fs.statSync(path.join(REPO, c)).isFile())
      if (next) todo.push(next)
    }
  }
  // A change to a guard itself runs it already (the change's own slow-tier files).
  for (const guard of GUARDS) own.delete(guard)
  sources = [...[...app].sort().map((rel) => `web/src/${rel}`), ...[...own].sort()]
  return sources
}
