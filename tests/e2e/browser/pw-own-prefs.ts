/**
 * Every spec file starts from the page settings its fixture server was seeded with.
 *
 * The server keeps one copy of the synced page settings (the tab the task panel shows, folds,
 * panel widths, filters: `/api/ui-prefs`), and every new page takes them over as it opens. Each
 * worker has its own server (pw-fixture-servers.ts), but the spec files of one worker follow each
 * other on it: a file that ended on the Focus tab left every later file a Home without the
 * satellite rows it looks for, and one that dragged a divider left its width. Such a file passes
 * alone and fails in a whole run, and each new setting was the next one to forget.
 *
 * So the first browser context or request context a worker makes for a file puts the seed back
 * first. Within a file the settings carry on from test to test, as they did. The server reads the
 * settings file on each request (src/web/routes/ui-prefs.ts), so writing the file is enough.
 */
import { createRequire } from 'node:module'
import fs from 'node:fs/promises'
import path from 'node:path'

/**
 * What a fixture server's settings hold at its start. A new install opens on the chat slot
 * (web/src/pages/home-panel-flags.ts); the specs written while it started hidden assume a closed
 * slot, so the fixture remembers "closed" the way a user who closed it would. A spec about the
 * real first screen isolates its settings (isolateUiPrefs) and sees the product's default.
 */
export const FIXTURE_UI_PREFS: Record<string, { v: string | null; ts: number }> = {
  'open-walnut-home-chat-visible': { v: 'false', ts: 1 },
}

export const fixturePrefsFile = (walnutHome: string): string => path.join(walnutHome, 'config', 'share', 'ui-prefs.json')

/** Writes the seed over whatever `walnutHome`'s server holds, whole at once. */
export async function seedFixturePrefs(walnutHome: string): Promise<void> {
  const file = fixturePrefsFile(walnutHome)
  await fs.mkdir(path.dirname(file), { recursive: true })
  const next = `${file}.seed-${process.pid}`
  await fs.writeFile(next, JSON.stringify(FIXTURE_UI_PREFS, null, 2))
  await fs.rename(next, file)
}

/** Runs `reset` when `fileNow` first names a file, and each time it names another one. */
export function onEachNewFile(fileNow: () => string | undefined, reset: () => Promise<void>): () => Promise<void> {
  let last: string | undefined
  let running: Promise<void> = Promise.resolve()
  return () => {
    const file = fileNow()
    if (file !== undefined && file !== last) { last = file; running = reset() }
    return running
  }
}

/** The data folder of the fixture server on `port`, told by the folder its seeded sessions ran in. */
async function fixtureWalnutHome(port: string): Promise<string> {
  const res = await fetch(`http://localhost:${port}/api/sessions/working-dirs`)
  const { dirs } = (await res.json()) as { dirs: Array<{ cwd: string }> }
  const seeded = dirs.find((d) => /\/ps-fixture\/projects\/walnut$/.test(d.cwd))
  if (!seeded) throw new Error(`[pw-own-prefs] the server on port ${port} lists no seeded folder (HTTP ${res.status})`)
  return seeded.cwd.replace(/\/ps-fixture\/projects\/walnut$/, '')
}

interface Instrumentation {
  addListener(listener: { runBeforeCreateBrowserContext: () => Promise<void>; runBeforeCreateRequestContext: () => Promise<void> }): void
}

/** Put in place once per process, by playwright.config.ts: it loads in every worker. */
const FLAG = Symbol.for('walnut.pwOwnPrefs')
const g = globalThis as { [FLAG]?: boolean }
export function ownPrefsPerSpecFile(): void {
  if (g[FLAG]) return
  g[FLAG] = true
  const req = createRequire(import.meta.url)
  const core = req('playwright-core') as { _instrumentation?: Instrumentation }
  if (!core._instrumentation) throw new Error('[pw-own-prefs] playwright-core has no instrumentation hook: spec files would share their page settings')
  const { test } = req('@playwright/test') as typeof import('@playwright/test')
  let home: Promise<string> | undefined
  const beforeContext = onEachNewFile(
    () => { try { return test.info().file } catch { return undefined } },
    async () => {
      home ??= fixtureWalnutHome(process.env.PW_TEST_PORT ?? '3457')
      await seedFixturePrefs(await home.catch((e: unknown) => { home = undefined; throw e }))
    },
  )
  core._instrumentation.addListener({ runBeforeCreateBrowserContext: beforeContext, runBeforeCreateRequestContext: beforeContext })
}
