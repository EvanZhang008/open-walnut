/**
 * Static guards over the browser specs (tests/e2e/browser/): mistakes that made
 * whole groups of specs fail on CI for a reason unrelated to what they test, kept
 * out by reading the spec sources.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { testMatchNames } from '../e2e/browser/side-config-specs'
import { HOST_FIXTURE_CALL, ENGINE_SETUP_CALL, SIGN_IN_CALL } from '../e2e/browser/one-at-a-time-specs'

const DIR = path.resolve(__dirname, '../e2e/browser')
const sources = fs.readdirSync(DIR)
  .filter((f) => f.endsWith('.ts'))
  .map((f) => ({ file: f, text: fs.readFileSync(path.join(DIR, f), 'utf8') }))

describe('optional task directories', () => {
  const requiredTaskDir = /\bprocess\.env(?:\.WALNUT_TASK_DIR|\[['"]WALNUT_TASK_DIR['"]\])\s*!/

  it('no browser source assumes the session task directory exists on CI', () => {
    const offenders = sources.flatMap(({ file, text }) => text.split('\n')
      .flatMap((line, i) => requiredTaskDir.test(line) ? [`${file}:${i + 1}`] : []))
    expect(offenders).toEqual([])
  })

  it('catches required access and accepts a fallback or runner output', () => {
    expect(requiredTaskDir.test('process.env.WALNUT_TASK_DIR!')).toBe(true)
    expect(requiredTaskDir.test("process.env['WALNUT_TASK_DIR']!")).toBe(true)
    expect(requiredTaskDir.test("process.env.WALNUT_TASK_DIR ?? 'test-results'")).toBe(false)
    expect(requiredTaskDir.test("testInfo.outputPath('backup.png')")).toBe(false)
  })
})

describe('pin undo shortcuts', () => {
  const fixedUndo = /\.press\(['"](?:Meta|Control)\+z['"]\)/i

  it('every spec that writes an atomic pin uses the platform undo key', () => {
    const pinWriters = sources.filter(({ text }) => text.includes('/api/focus/batch'))
    expect(pinWriters.map(({ file }) => file)).toContain('task-pin-first-level.spec.ts')
    const offenders = pinWriters.flatMap(({ file, text }) => text.split('\n')
      .flatMap((line, i) => fixedUndo.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : []))
    expect(offenders).toEqual([])
  })

  it('rejects either fixed modifier and accepts the platform modifier', () => {
    expect(fixedUndo.test("await page.keyboard.press('Meta+z')")).toBe(true)
    expect(fixedUndo.test("await page.keyboard.press('Control+z')")).toBe(true)
    expect(fixedUndo.test("await page.keyboard.press('ControlOrMeta+z')")).toBe(false)
  })
})

describe('Tree Mode pages', () => {
  // From 600px Tree Mode shows the page before the current one beside it, so a panel holds
  // two .thread-stack pages and a bare panel.locator('.thread-stack') dies of strict mode
  // (2026-11-12: composer-stop-keeps-process.spec.ts). threads-helpers.ts names the current
  // page: currentStack(panel), expectStackDepth(panel, depth). "None at all" stays bare.
  const bare = /(?<![\w.)])panel\.locator\(\s*['"`]\.thread-stack['"`]\s*\)(?!\)\.toHaveCount\(0\))/

  it('no spec reads a bare .thread-stack in a panel', () => {
    const offenders: string[] = []
    for (const { file, text } of sources) {
      text.split('\n').forEach((line, i) => {
        const t = line.trim()
        if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/**')) return
        if (bare.test(line)) offenders.push(`${file}:${i + 1}: ${t}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(bare.test("await expect(panel.locator('.thread-stack')).toHaveAttribute('data-thread-depth', '1')")).toBe(true)
    expect(bare.test("await expect(panel.locator('.thread-stack')).toHaveCount(0)")).toBe(false)
    expect(bare.test("await expect(currentStack(panel)).toHaveAttribute('data-thread-depth', '1')")).toBe(false)
    expect(bare.test("await expect(mainPage(panel).locator('.thread-stack')).toHaveCount(1)")).toBe(false)
  })
})

describe('a measured turn read live', () => {
  // The speed readout's live row lasts as long as the mock turn (`stream-partial-speed`, about
  // 9 s). Started with the session, before the page that reads it had loaded, the turn was over
  // before the picker opened on CI (2026-11-01: session-speed-readout on 7 of 7 runs). A test
  // that reads the live row starts its session with a quick turn, shows the panel, then sends
  // the measured turn (session:send).
  const READS_LIVE = /\blive\b[^\n]*\.toBe\('true'\)|speed-lane-status'\)\)\.toHaveText\('running'\)/
  const STARTS_MEASURED = /(?:startRealSession\(|'session:start')[^\n]*(?:SPEED_MESSAGE|stream-partial-speed)/
  const offendersOf = (text: string): string[] => text.split(/\n(?=test\()/)
    .filter((body) => READS_LIVE.test(body) && STARTS_MEASURED.test(body))
    .map((body) => body.split('\n')[0]!.slice(0, 90))

  it('no test starts the turn it reads live together with its session', () => {
    const readers = sources.filter(({ text }) => text.includes('stream-partial-speed'))
    expect(readers.map(({ file }) => file)).toContain('session-speed-readout.spec.ts')
    expect(readers.flatMap(({ file, text }) => offendersOf(text).map((t) => `${file}: ${t}`))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = [
      "test('two panels', async ({ page }) => {",
      "  await startRealSession(page, SPEED_MESSAGE, TASK_A, 'claude-opus-5-5')",
      "  await expect.poll(async () => (await liveIn(col)).live, { timeout: 8_000 }).toBe('true')",
      '})',
    ].join('\n')
    expect(offendersOf(spec)).toHaveLength(1)
    expect(offendersOf(spec.replace('SPEED_MESSAGE', 'WARM_UP'))).toEqual([])
  })
})

describe('a stream a spec plays inside the page', () => {
  // Socket frames dispatched in the page on a fixed timer arrive as fast as a loaded runner can
  // render them, so the page's main thread never idles and the spec's own reads (a bounding box,
  // a scroll offset) wait out the test (2026-11-01: phone-touch-scroll-while-streaming on 6 of 7
  // CI runs). Each frame waits for the one before it to be drawn (requestAnimationFrame, then
  // the delay).
  const timerSends = (text: string): number[] => {
    const lines = text.split('\n')
    return lines.flatMap((line, i) => (/\bsetInterval\(/.test(line) && lines.slice(i, i + 3).some((one) => /\bsend\(|dispatchEvent\(/.test(one)) ? [i + 1] : []))
  }

  it('no spec dispatches frames in the page from a setInterval', () => {
    const offenders = sources
      .filter(({ text }) => text.includes('dispatchEvent(new MessageEvent'))
      .flatMap(({ file, text }) => timerSends(text).map((line) => `${file}:${line}`))
    expect(offenders).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(timerSends("    w.__stream = setInterval(() => { n += 1; send(`Streamed sentence ${n}. `) }, 120)")).toEqual([1])
    expect(timerSends("    const next = () => requestAnimationFrame(() => setTimeout(() => { send('x'); next() }, 120))")).toEqual([])
  })
})

describe('a no-write check on a fixture task', () => {
  // Opening an unread task marks it read (PATCH {"unread":false}), and the shared fixture's
  // reconciler hands its tasks back, unread, minutes after the server starts. phone-pages C58
  // counted every write since its boot and read that mark as its sheet's (2026-11-01: 4 of 7 CI
  // runs). A spec that records a fixture task's writes and expects none leaves the mark out.
  const RECORDS = /page\.route\(`\*\*\/api\/tasks\/\$\{\w+\}\*\*`/
  // A check on every recorded write, the read mark included.
  const EXPECTS_NONE = /writes\.length\)\.toBe\(0\)|(?:expect|described)\(writes\)\)?\.(?:toEqual\(\[\]\)|toHaveLength\(0\))/

  it('every one leaves the read mark out', () => {
    const recorders = sources.filter(({ text }) => RECORDS.test(text) && text.includes('writes.push('))
    expect(recorders.map(({ file }) => file)).toContain('phone-pages.spec.ts')
    expect(recorders.filter(({ text }) => EXPECTS_NONE.test(text)).map(({ file }) => file)).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(EXPECTS_NONE.test('  expect(writes.length).toBe(0)')).toBe(true)
    expect(EXPECTS_NONE.test('  expect(described(writes)).toEqual([])')).toBe(true)
    expect(EXPECTS_NONE.test('  expect(sheetWrites()).toEqual([])')).toBe(false)
  })
})

describe('a phone reload after the walk down the home list', () => {
  // Two cold loads of the dense phone home, the walk down it and the restore take about 20 s on
  // an idle machine; at the default 30 s the C80 tests ran out mid-poll on CI (2026-11-01: 4 of 7
  // runs). A test that walks the list and reloads sets its own timeout.
  const offendersOf = (text: string): string[] => text.split(/\n(?=test\()/)
    .filter((body) => body.includes('openFromMidHome(') && /\breload\(/.test(body) && !/test\.setTimeout\(|test\.slow\(/.test(body))
    .map((body) => body.split('\n')[0]!.slice(0, 90))

  it('every such test gives itself the room', () => {
    const walkers = sources.filter(({ text }) => text.includes('openFromMidHome('))
    expect(walkers.map(({ file }) => file)).toContain('phone-session.spec.ts')
    expect(walkers.flatMap(({ file, text }) => offendersOf(text).map((t) => `${file}: ${t}`))).toEqual([])
  })
})

describe('a context menu heading', () => {
  // A menu's `info` rows are its title lines AND the name of a group further down (the
  // mail menu's "Walnut" group, 28df4326c). Specs that read every info row as the heading
  // counted three lines for two and read "Walnut" as the account (2026-10-31). The heading
  // is the info rows before the first item.
  const HEADING = '.wn-context-menu-info:not(.wn-context-menu-item ~ *)'
  // Reads the group's own name on purpose (its `.last()` is the "Walnut" row).
  const GROUP_NAME_READERS = new Set(['mail-ask-drawer.spec.ts'])

  it('every spec reads the heading block, not every info row', () => {
    const offenders: string[] = []
    for (const { file, text } of sources) {
      if (GROUP_NAME_READERS.has(file)) continue
      text.split('\n').forEach((line, i) => {
        if (line.trim().startsWith('//') || line.trim().startsWith('*')) return
        const bare = line.replaceAll(HEADING, '')
        if (/\.wn-context-menu-info(?![-\w])/.test(bare)) offenders.push(`${file}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(offenders).toEqual([])
  })
})

describe('the project detail pane', () => {
  // A project header's name folds the project; the pane opens from its ··· menu,
  // "View project details". Three specs still clicked the name and waited 15 s for a
  // pane that never came (2026-10-31). openProjectDetails (todo-panel-helpers.ts)
  // is the way in; a spec may also take the menu item itself.
  it('every spec that reads the pane opens it from the menu', () => {
    const offenders = sources
      .filter(({ file, text }) => file !== 'todo-panel-helpers.ts' && text.includes('project-detail-pane'))
      .filter(({ text }) => !text.includes('openProjectDetails(') && !text.includes("'View project details'"))
      .map(({ file }) => file)
    expect(offenders).toEqual([])
  })

  // The pane needs one project header, not the whole list. Specs that loaded Home,
  // walked every project and row (showEverything), seeded, then reloaded and walked
  // again ran out of their 30 s on CI's dense shared fixture, and the reload could
  // adopt panel prefs another spec had just written there (2026-11-01:
  // project-tracking and project-summary-pane on most runs). Seed, keep the prefs
  // off the fixture (isolateUiPrefs), preset the view, load once.
  it('every spec that opens it keeps its prefs to itself and skips the whole-list walk', () => {
    const opening = sources.filter(({ file, text }) => file !== 'todo-panel-helpers.ts' && text.includes('openProjectDetails('))
    expect(opening.map(({ file }) => file)).toEqual(expect.arrayContaining(['project-summary-pane.spec.ts', 'project-tracking.spec.ts']))
    expect(opening.filter(({ text }) => !/isolateUiPrefs(Context)?\(/.test(text)).map(({ file }) => file)).toEqual([])
    expect(opening.filter(({ text }) => text.includes('showEverything(')).map(({ file }) => file)).toEqual([])
  })
})

describe('a session column that resolves to nothing', () => {
  // SessionPanel retries a 404 for its whole window before it says "Session not found"
  // (data-session-missing). With Home's load and the clicks before it, a spec that waits
  // for that state passed the default 30 s test timeout on CI and failed with the panel
  // still retrying (2026-11-01: notification-fix-button on 6 of 7 runs). Each such spec
  // gives its test the room: a test.setTimeout past 30 s plus the window.
  const panel = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/sessions/SessionPanel.tsx'), 'utf8')
  const retries = Number(panel.match(/MISSING_SESSION_RETRIES = (\d+)/)?.[1])
  const retryMs = Number(panel.match(/MISSING_SESSION_RETRY_MS = (\d+)/)?.[1])
  const room = 30_000 + retries * retryMs

  it('reads the retry window from SessionPanel', () => {
    expect(room).toBeGreaterThan(30_000)
  })

  it('every spec that waits for it sets a test timeout that covers it', () => {
    const waiting = sources.filter(({ text }) => /data-session-missing/.test(text))
    expect(waiting.map(({ file }) => file)).toEqual(expect.arrayContaining(['notification-fix-button.spec.ts', 'session-missing-deep-link.spec.ts']))
    const offenders = waiting.filter(({ text }) => {
      const set = [...text.matchAll(/test\.setTimeout\((\d[\d_]*)\)/g)].map((m) => Number(m[1].replaceAll('_', '')))
      return !set.some((ms) => ms >= room)
    })
    expect(offenders.map(({ file }) => file)).toEqual([])
  })
})

describe('specs with their own config', () => {
  // A side config (replica, cloud host, host alone, ...) starts the fixtures its specs
  // need; under the main config they ran against the plain fixture and failed
  // (2026-10-31: 13 known failures). side-config-specs.ts reads each config's
  // testMatch, so the main config can leave them out.
  const configs = fs.readdirSync(DIR).filter((f) => f.endsWith('.config.ts'))

  it('every side config names its specs in a testMatch the main config can read', () => {
    for (const file of configs) {
      const names = testMatchNames(fs.readFileSync(path.join(DIR, file), 'utf8'))
      expect(names.length, `${file}: no readable testMatch`).toBeGreaterThan(0)
      for (const name of names) expect(fs.existsSync(path.join(DIR, name)), `${file} names ${name}`).toBe(true)
    }
  })

  it('every project of the main config leaves them out', () => {
    const main = fs.readFileSync(path.resolve(DIR, '../../../playwright.config.ts'), 'utf8')
    const ignores = [...main.matchAll(/testIgnore:\s*([^\n]+)/g)].map((m) => m[1]!)
    expect(ignores.length).toBeGreaterThan(0)
    for (const line of ignores) expect(line, 'a testIgnore without sideSpecs').toContain('sideSpecs')
  })
})

describe('specs that change something the server has only one of', () => {
  // The fixture server has one host fixture, one tunnel and one list of signed-in browsers
  // for every worker: two specs of one group at once change it under each other.
  // chromium-host-fixture ran the host fixture specs one at a time, the webkit project did
  // not (2026-11-06: banner-placement-bell BP-C49 and BP-C68 failed on every commit on
  // WebKit with 2 workers, and passed alone); browser-access-tunnel and phone-settings ran
  // beside each other and moved the tunnel under each other's phones (2026-11-18). Every
  // project of every browser either leaves a group out or runs that group alone with one
  // worker, and each browser runs each group.
  const specsOf = (call: RegExp) => sources.filter(({ file, text }) => file.endsWith('.spec.ts') && call.test(text)).map(({ file }) => `**/${file}`)
  const hostFixture = specsOf(HOST_FIXTURE_CALL)
  const groups: Record<string, string[]> = {
    'host fixture': hostFixture,
    // The engine setup specs (2026-11-29) share the sign-in specs' one-at-a-time project.
    'sign-in': [...new Set([...specsOf(SIGN_IN_CALL), ...specsOf(ENGINE_SETUP_CALL)])].filter((s) => !hostFixture.includes(s)),
  }
  const globs = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map(String)

  it('no spec is in two groups', () => {
    expect([...specsOf(SIGN_IN_CALL), ...specsOf(ENGINE_SETUP_CALL)].filter((s) => hostFixture.includes(s))).toEqual([])
  })

  it('no project runs them beside other tests', async () => {
    expect(groups['host fixture']!.length).toBeGreaterThan(5)
    expect(groups['sign-in']!.length).toBeGreaterThanOrEqual(4)
    const before = process.env.PW_WEBKIT
    process.env.PW_WEBKIT = '1'
    let projects: Array<{ name?: string; testMatch?: unknown; testIgnore?: unknown; workers?: number | string }>
    try {
      projects = (await import('../../playwright.config')).default.projects ?? []
    } finally {
      if (before === undefined) delete process.env.PW_WEBKIT
      else process.env.PW_WEBKIT = before
    }
    const browsers = new Set(projects.map((p) => p.name!.replace(/-host-fixture$/, '')))
    expect([...browsers].sort()).toEqual(['chromium', 'webkit'])
    for (const [group, specs] of Object.entries(groups)) {
      for (const p of projects) {
        const ignored = globs(p.testIgnore)
        const matched = globs(p.testMatch)
        const runsThem = specs.filter((s) => !ignored.includes(s) && (matched.length === 0 || matched.includes(s)))
        if (runsThem.length) {
          expect(p.workers, `${p.name} runs ${runsThem[0]} (${group}) with more than one worker`).toBe(1)
          expect(matched.sort(), `${p.name} runs other specs beside the ${group} specs`).toEqual([...specs].sort())
        }
      }
      for (const b of browsers) {
        const serial = projects.filter((p) => p.name!.startsWith(b) && p.workers === 1
          && JSON.stringify(globs(p.testMatch).sort()) === JSON.stringify([...specs].sort()))
        expect(serial.length, `${b}: no project runs the ${group} specs`).toBe(1)
      }
    }
  })
})

describe('dictation setup rows', () => {
  // The rows plan from the server's own scan (Homebrew, ffmpeg, whisper-server, uv):
  // a spec that reads them against the real scan judges the machine it runs on, and
  // on CI's Linux every row read "Install Homebrew first" (2026-10-31). Such a spec
  // routes /api/stt/detect, or is a manual real-install run that skips by default.
  it('every spec that reads a setup row fixes the scan it reads', () => {
    const offenders = sources
      .filter(({ text }) => /stt-setup-row|stt-setup-button/.test(text))
      .filter(({ text }) => !text.includes('api/stt/detect') && !/test\.skip\(!process\.env\./.test(text))
      .map(({ file }) => file)
    expect(offenders).toEqual([])
  })
})

describe('specs that pin WebKit', () => {
  // The chromium project's device (Desktop Chrome) sets a Chrome user agent, and a
  // file's `test.use({ browserName: 'webkit' })` keeps it, so WebKit ran saying it was
  // Chrome: every check of the engine by its user agent failed, and the page saw a
  // browser it was not (2026-10-31: the mail .webkit specs, "this file must really be
  // webkit"). Each pin sets Safari's user agent; `userAgent: undefined` does not
  // clear the project's (Playwright reads it as unset).
  const pins = sources.flatMap(({ file, text }) =>
    [...text.matchAll(/test\.use\(\{([^}]*browserName:\s*'webkit'[^}]*)\}/g)].map((m) => ({ file, body: m[1]! })))

  it('every one also drops the project\'s user agent', () => {
    expect(pins.length).toBeGreaterThan(30)
    expect(pins.filter((p) => !p.body.includes("userAgent: devices['Desktop Safari'].userAgent")).map((p) => p.file)).toEqual([])
  })
})

describe('specs that import Vite\'s optimized deps', () => {
  // A dep URL carries Vite's browser hash (`?v=`), and Vite optimizes its deps again when
  // the app's first load finds one it had not bundled: a hash read from a source file
  // (`fetch('/src/main.tsx')`) is then older than the page's, and Vite answers it with
  // 504 Outdated Optimize Dep (2026-11-01: all 17 settings-primitives tests failed that
  // way in CI, on five runs). Take the URL the page loaded (performance resource entries).
  const readsHashFromSource = (text: string) => /\.vite\/deps\//.test(text) && /fetch\(\s*['"`]\/src\//.test(text)

  it('no spec builds a dep URL from a hash it read out of a source file', () => {
    expect(sources.filter(({ text }) => readsHashFromSource(text)).map(({ file }) => file)).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(readsHashFromSource("const src = await (await fetch('/src/main.tsx')).text()\nimport('/node_modules/.vite/deps/react.js?v=' + v)")).toBe(true)
    expect(readsHashFromSource("performance.getEntriesByType('resource')\n.startsWith('/node_modules/.vite/deps/' + file)")).toBe(false)
  })
})

describe('clipboard permissions', () => {
  // WebKit knows neither `clipboard-read` nor `clipboard-write`: `grantPermissions` throws
  // "Unknown permission: clipboard-write" and the case fails before it tests anything (2026-11-01:
  // two mail specs and the task id chip, in every PW_WEBKIT=1 run). A grant is made for Chromium
  // only (`browserName === 'chromium'`, or the project's name, within the three lines above it),
  // or swallows the refusal; mail-review-helpers.ts `clipboardReader` does the first and records
  // the write on WebKit.
  const grant = /grantPermissions\([^)]*clipboard-/

  it('every clipboard grant is made for Chromium only', () => {
    const offenders: string[] = []
    for (const { file, text } of sources) {
      const lines = text.split('\n')
      lines.forEach((line, i) => {
        if (!grant.test(line) || line.trim().startsWith('//') || line.trim().startsWith('*')) return
        if (line.includes('.catch(')) return
        if (lines.slice(Math.max(0, i - 3), i + 1).some((one) => one.includes("=== 'chromium'"))) return
        offenders.push(`${file}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(grant.test("await context.grantPermissions(['clipboard-read', 'clipboard-write'])")).toBe(true)
  })
})
describe('specs that open a gated Settings pane', () => {
  // A core Settings pane with `requires` (core-settings-registry.tsx) has no nav entry
  // while its server fact is false, and the macOS Access pane's (`macAccess`) is false
  // on every Linux runner: permissions-session-access clicked an entry that was never
  // drawn and timed out on all of CI's runs (2026-11-01). A spec that opens such a pane
  // sets the fact itself, as that spec stubs the rest of a Mac (for macAccess, the shared
  // route in mac-console-route.ts). 2026-11-13: two specs opened the pane through a
  // `clickNav(page, 'permissions')` helper this guard did not read, and timed out the same way.
  // `primary` (Tailscale and the tunnel under Phones & Cloud) is closed only on a cloud
  // companion's own console: every fixture server is a primary, so no spec sets a fact for it,
  // and a spec that stubs `cloud: true` does so to see those entries gone.
  // `focus-workspace` (Settings > Focus) opens only with experiment focus_workspace on: a spec that
  // opens it turns the experiment on (`focus_workspace: true` in its config).
  const FACT_OF_GATE: Record<string, string | null> = { 'mac-access': 'macAccess', primary: null, 'focus-workspace': 'focus_workspace' }
  /** A shared helper that sets the gate's fact for the spec that calls it. */
  const HELPER_OF_GATE: Record<string, string> = { 'mac-access': 'routeMacConsole(' }
  // 2026-11-26: settings-panes-addons walked a list of pane ids (`for (const id of OWNED_PANES)
  // clickNav(page, id)`) that named macOS Access, and timed out on every Linux run: a spec that
  // opens panes by a variable and names the pane's id opens it too.
  const opens = (text: string, id: string) => text.includes(`settings-nav-${id}'`)
    || new RegExp(`clickNav\\(\\s*page\\s*,\\s*['"]${id}['"]`).test(text)
    // A pane id only counts as walked when it sits in a list literal: `NAV('permissions')` reading the
    // nav entry's count is not opening the pane (572414e727 read it so in settings-panes.spec.ts).
    || (/clickNav\(\s*page\s*,\s*[A-Za-z_$][\w$.]*\s*\)/.test(text) && new RegExp(`\\[[^\\]]*['"]${id}['"][^\\]]*\\]`).test(text))
  const registry = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/settings/core-settings-registry.tsx'), 'utf8')
  const gated = [...registry.matchAll(/\bid: '([\w-]+)'[^{}]*?\brequires: '([\w-]+)'/g)].map((m) => ({ id: m[1]!, gate: m[2]! }))

  it('knows every gate a pane names', () => {
    expect(gated.map((g) => g.id)).toContain('permissions')
    for (const g of gated) expect(FACT_OF_GATE[g.gate], `gate ${g.gate} of pane ${g.id}: add its server fact here`).toBeDefined()
  })

  it('every spec that clicks a gated pane\'s nav entry sets its fact', () => {
    const offenders = gated.filter((g) => FACT_OF_GATE[g.gate] !== null).flatMap((g) => sources
      .filter(({ text }) => opens(text, g.id) && !new RegExp(`\\b${FACT_OF_GATE[g.gate]}: true`).test(text)
        && !(HELPER_OF_GATE[g.gate] && text.includes(HELPER_OF_GATE[g.gate]!)))
      .map(({ file }) => `${file}: opens ${g.id} without ${FACT_OF_GATE[g.gate]}: true`))
    expect(offenders).toEqual([])
  })

  it('reads a pane opened through a nav helper too', () => {
    expect(opens("await clickNav(page, 'permissions')", 'permissions')).toBe(true)
    expect(opens("page.getByTestId('settings-nav-permissions')", 'permissions')).toBe(true)
    expect(opens("await clickNav(page, 'general')", 'permissions')).toBe(false)
    expect(opens("const PANES = ['calendar', 'permissions']\nfor (const id of PANES) await clickNav(page, id)", 'permissions')).toBe(true)
    expect(opens("const PANES = ['calendar']\nfor (const id of PANES) await clickNav(page, id)", 'permissions')).toBe(false)
    expect(opens("await expect(page.getByTestId(NAV('permissions'))).toHaveCount(0)\nfor (const id of PANES) await clickNav(page, id)", 'permissions')).toBe(false)
  })
})

describe('path list rows of a real system directory', () => {
  // The root's listing is the machine's own, so a row matched by a plain substring of a
  // system directory's name also matches its siblings there: on Ubuntu 24.04 'usr' matched
  // /bin.usr-is-merged and two more, and two path selector tests failed in strict mode on
  // every CI run (2026-11-01). Match the name as a path segment (a regex).
  const SYSTEM_DIR_ROW = /\.sps-path-item[^)]*hasText: '(?:usr|bin|sbin|lib|etc|var|tmp|opt|home)'/g

  it('no spec matches one by a plain substring', () => {
    const offenders = sources.flatMap(({ file, text }) =>
      [...text.matchAll(SYSTEM_DIR_ROW)].map((m) => `${file}:${text.slice(0, m.index).split('\n').length}`))
    expect(offenders).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect("list(page).locator('.sps-path-item.sps-live', { hasText: 'usr' })".match(SYSTEM_DIR_ROW)).toHaveLength(1)
    expect("list(page).locator('.sps-path-item.sps-live', { hasText: USR_DIR })".match(SYSTEM_DIR_ROW)).toBeNull()
  })
})

describe('WebKit specs that record the mic', () => {
  // Playwright's Linux WebKit has no MediaRecorder: a recording scenario there waited out
  // its 90 s on every CI run (2026-11-01, mic-stall and stt-failure-recovery). Each such
  // spec skips where the engine cannot record (webkit-recorder.ts); the Mac runs it.
  const RECORDS = /mic-stall-helpers|stt-failure-helpers|registerMicStallScenarios|registerSttFailureScenarios/

  it('every one skips on an engine without MediaRecorder', () => {
    const recording = sources.filter(({ file, text }) => file.endsWith('.webkit.spec.ts') && RECORDS.test(text))
    expect(recording.map(({ file }) => file)).toEqual(expect.arrayContaining(['mic-stall.webkit.spec.ts', 'stt-failure-recovery.webkit.spec.ts']))
    expect(recording.filter(({ text }) => !text.includes('hasMediaRecorder(')).map(({ file }) => file)).toEqual([])
  })
})

describe('the fake microphone', () => {
  // Chromium's own fake capture is exact zeros with a 20 ms beep every 500 ms, and since
  // dictation turned echo cancellation off it reaches the recorder as it is: a short
  // recording read as a dead mic and transcribed nothing (2026-11-01, the voice specs on
  // 4 of 5 CI runs). fake-mic.ts plays a steady tone; every spec takes its flags.
  it('only fake-mic.ts names the fake capture device', () => {
    expect(sources.filter(({ file, text }) => file !== 'fake-mic.ts' && text.includes('--use-fake-device-for-media-stream')).map(({ file }) => file)).toEqual([])
  })
})

describe('a worker that needs the user', () => {
  // A worker's bare NEED_ACTION (a task with a parent_task_id, no ask of its own) reads Waiting on
  // its lead, never Needs you (src/core/user-status.ts). Specs that moved a worker there with a
  // phase write and expected Needs you failed on every CI run (2026-11-01: the Board chip in
  // task-board, the leader's "1 need you" in phone-home C68). Its own line names an ask instead:
  // PUT /api/v1/tasks/:id/report { state: 'needs', ask }, which moves the phase too.
  const bareNeeds = (text: string): number[] => {
    const workers = new Set<string>()
    for (const m of text.matchAll(/(?:const|let)\s+(\w+)\s*=\s*await\s+\w+\([^\n]*parent_task_id\s*:/g)) workers.add(m[1])
    for (const m of text.matchAll(/\/api\/tasks\/\$\{(\w+)\}`[^\n]*parent_task_id\s*:/g)) workers.add(m[1])
    return [...workers].flatMap((w) => [...text.matchAll(new RegExp(`/api/tasks/\\$\\{${w}\\}\`[^\\n]*phase:\\s*'NEED_ACTION'`, 'g'))]
      .map((m) => text.slice(0, m.index).split('\n').length))
  }

  it('no spec moves one to Needs you with a bare phase write', () => {
    expect(sources.flatMap(({ file, text }) => bareNeeds(text).map((line) => `${file}:${line}`))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = [
      "const worker = await createTask(title, { project, pinned: false, parent_task_id: leader })",
      "await api('PATCH', `/api/tasks/${worker}`, { phase: 'NEED_ACTION' })",
    ].join('\n')
    expect(bareNeeds(spec)).toEqual([2])
    expect(bareNeeds(spec.replace('parent_task_id: leader', 'pinned: true'))).toEqual([])
  })
})

describe('a window a spec opens', () => {
  // A popout is a cold load of the whole app in a new window. A spec that waited for it with the
  // default 5 s expect timeout failed on slow CI runners (2026-11-01, session-popout-interactive's
  // reopen on 3 of 7 runs; 8x CPU throttling took 13 s). The first locator wait on a page from
  // waitForEvent('page') names its own timeout, as the first open in every popout spec does.
  const firstWaits = (text: string): Array<{ line: number; timed: boolean }> => {
    const lines = text.split('\n')
    const out: Array<{ line: number; timed: boolean }> = []
    for (const m of text.matchAll(/(?:const|let)\s+(\w+)\s*=\s*[\w.()]*waitForEvent\('page'\)/g)) {
      const start = text.slice(0, m.index).split('\n').length
      const assigned = lines.slice(start).findIndex((l) => new RegExp(`(?:const|let)\\s+(\\w+)\\s*=\\s*await\\s+${m[1]}\\b`).test(l))
      if (assigned < 0) continue
      const page = new RegExp(`(?:const|let)\\s+(\\w+)\\s*=\\s*await\\s+${m[1]}\\b`).exec(lines[start + assigned])![1]
      const from = start + assigned + 1
      // Only inside the function that opened it: a top-level closing line ends it (a helper that
      // returns the page, whose caller's `page` is another one).
      const end = lines.slice(from).findIndex((l) => /^\}/.test(l))
      const scope = end < 0 ? lines.slice(from) : lines.slice(from, from + end)
      const at = scope.findIndex((l) => new RegExp(`expect\\(\\s*${page}\\.(?:locator|getBy)`).test(l))
      if (at >= 0) out.push({ line: from + at + 1, timed: /timeout:/.test(lines[from + at]) })
    }
    return out
  }

  it('waits for it with its own timeout', () => {
    const offenders = sources.flatMap(({ file, text }) => firstWaits(text).filter((w) => !w.timed).map((w) => `${file}:${w.line}`))
    expect(offenders).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = [
      "const opened = page.context().waitForEvent('page')",
      "await page.locator('.session-panel-popout').click()",
      'const reopened = await opened',
      "await expect(reopened.locator('.session-panel-input textarea')).toHaveValue('draft')",
    ].join('\n')
    expect(firstWaits(spec)).toEqual([{ line: 4, timed: false }])
    // A helper that opens a window and returns it: the scan ends with the helper.
    const helper = [
      'async function openSite(url: string) {',
      "  const opened = ctx.waitForEvent('page')",
      '  const page = await opened',
      '  return page',
      '}',
      "test('x', async () => {",
      "  await expect(page.locator('#cur')).toHaveValue('1')",
      '})',
    ].join('\n')
    expect(firstWaits(helper)).toEqual([])
    expect(firstWaits(spec.replace("'draft')", "'draft', { timeout: 30_000 })"))).toEqual([{ line: 4, timed: true }])
  })
})

describe('a mock turn a spec reads mid-turn', () => {
  // `system-lines-turn` holds its turn so a spec can read the live rows. A fixed 9 s hold ended
  // before a slow CI page load showed them (2026-11-01, session-system-lines on 5 of 7 runs): the
  // spec releases the turn itself with a file (`holdUntil`), and holdMs only caps it.
  it('every spec that runs one releases it with holdUntil', () => {
    const users = sources.filter(({ text }) => text.includes('system-lines-turn:'))
    expect(users.map(({ file }) => file)).toContain('session-system-lines.spec.ts')
    expect(users.filter(({ text }) => !text.includes('holdUntil')).map(({ file }) => file)).toEqual([])
  })
})

describe('specs on their own mail fixture server', () => {
  // The first test on a MailFixtureServer pays the server's cold Vite boot inside the test:
  // shellUp (mail-review-helpers.ts) waits up to 35 s and then 55 s for the shell. Left at the
  // 30 s default, mail-ctx-r3.spec.ts R3-07 ran out of time before it reached a row (2026-11-01:
  // 5 of 7 CI runs). Such a spec sets a timeout for the file, or for every one of its tests.
  const OWN_SERVER = /new MailFixtureServer\(|startGroupsFixture\(/
  const FILE_TIMEOUT = /^test\.setTimeout\(/m
  const TEST_START = /^\s*test\((['`"]).*\basync\b.*\{\s*$/

  it('every one gives its tests more than the default', () => {
    const offenders: string[] = []
    for (const { file, text } of sources) {
      if (!file.endsWith('.spec.ts') || !OWN_SERVER.test(text) || FILE_TIMEOUT.test(text)) continue
      const lines = text.split('\n')
      lines.forEach((line, i) => {
        if (!TEST_START.test(line)) return
        const first = lines.slice(i + 1).find((one) => one.trim() && !one.trim().startsWith('//')) ?? ''
        if (!/test\.setTimeout\(|test\.slow\(/.test(first)) offenders.push(`${file}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(TEST_START.test("  test('R3-07 the refused row says so in words, and the sentence leads back to it', async ({ page }) => {")).toBe(true)
  })
})

describe('a paused page clock', () => {
  // `clock.pauseAt` only moves forward, and the page's clock runs on between the moment a spec reads
  // a time and the moment the pause lands. A target of a time read elsewhere plus one second was in
  // the past on a loaded runner (2026-11-01: both mail-sync-line specs, "Cannot fast-forward to the
  // past", in most CI runs). pausePageClock (page-clock.ts) reads the page's own clock instead.
  const PAUSE = /\bclock\.pauseAt\(/

  it('every spec pauses through pausePageClock', () => {
    const offenders: string[] = []
    for (const { file, text } of sources) {
      if (file === 'page-clock.ts') continue
      text.split('\n').forEach((line, i) => {
        if (PAUSE.test(line) && !line.trim().startsWith('//') && !line.trim().startsWith('*')) offenders.push(`${file}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(PAUSE.test('  await page.clock.pauseAt(new Date(at + 1_000))')).toBe(true)
  })
})

describe('a text measured too wide for its slot', () => {
  // The system font stack is Apple's font only on a Mac; a Linux runner draws the same sentence in a
  // narrower fallback, so "one size up would not fit" failed there on every CI run (2026-11-01:
  // mail-sidebar-round3, both engines). That half is graded through expectTooWideOnMac (mac-fonts.ts).
  const TOO_WIDE = /toBeGreaterThan\([^)\n]*\bslot\b/

  it('no spec that measures text asserts it is too wide directly', () => {
    const offenders: string[] = []
    for (const { file, text } of sources) {
      if (!text.includes('measureText(')) continue
      text.split('\n').forEach((line, i) => { if (TOO_WIDE.test(line)) offenders.push(`${file}:${i + 1}: ${line.trim()}`) })
    }
    expect(offenders).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(TOO_WIDE.test("  expect(need.at11, `11px needs ${need.at11}px`).toBeGreaterThan(need.slot)")).toBe(true)
    expect(TOO_WIDE.test('      .toBeGreaterThan(tightWidths.slot)')).toBe(true)
  })
})

describe('a Control-click that opens a context menu', () => {
  // Control plus the left button becomes `contextmenu` in macOS WebKit only; Playwright's Linux WebKit
  // sends a click with ctrlKey and no menu (2026-11-01: mail-context-folder.webkit, every CI run).
  // A test of that gesture skips off a Mac.
  const CONTROL = /keyboard\.down\('Control'\)|modifiers: \['Control'\]/
  const MENU = /ctx-menu|context-?menu/i
  const offendersOf = (text: string): string[] => text.split(/\n(?=\s*test\()/)
    .filter((body) => /^\s*test\(/.test(body) && CONTROL.test(body) && MENU.test(body) && !body.includes("process.platform !== 'darwin'"))
    .map((body) => body.trim().split('\n')[0]!.slice(0, 90))

  it('every one skips off a Mac', () => {
    expect(sources.flatMap(({ file, text }) => offendersOf(text).map((t) => `${file}: ${t}`))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = [
      "test('a Mac Control-click is the same gesture', async ({ page }) => {",
      "  await page.keyboard.down('Control')",
      '  await row.click()',
      "  await expect(page.getByTestId('mail-folder-ctx-menu')).toHaveCount(1)",
      '})',
    ].join('\n')
    expect(offendersOf(spec)).toHaveLength(1)
  })
})

describe('a Stop clicked on a running job', () => {
  // A job that can finish by itself raced its own Stop: on a loaded runner the poll saw it pass 20
  // changes late, the job ended, and the click waited out the test for a button that had gone with it
  // (2026-11-01: mail-grouping-bulk on 7 of 11 CI runs). Such a test arms a slow tail on the fixture
  // (setFerryReadDelay with slowTail) so the job is still running when Stop lands. Any spec on the
  // groups fixture, whose read jobs last only as long as their delay.
  const STOP_CLICK = /getByTestId\('[\w-]*-stop'\)\.click\(/
  const onGroupsFixture = sources.filter(({ text }) => text.includes('startGroupsFixture('))
  const offendersOf = (text: string): string[] => text.split(/\n(?=\s*test\()/)
    .filter((body) => /^\s*test\(/.test(body) && STOP_CLICK.test(body) && !/setFerryReadDelay\([^)\n]*\{ after:/.test(body))
    .map((body) => body.trim().split('\n')[0]!.slice(0, 90))

  it('every one holds the job running until Stop lands', () => {
    const clickers = onGroupsFixture.filter(({ text }) => STOP_CLICK.test(text)).map(({ file }) => file)
    expect(clickers).toContain('mail-grouping-bulk.spec.ts')
    expect(onGroupsFixture.flatMap(({ file, text }) => offendersOf(text).map((t) => `${file}: ${t}`))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = [
      "  test('Stop halts within two changes', async ({ page }) => {",
      '    await setFerryReadDelay(fixture, 60)',
      "    await line.getByTestId('mail-bulk-stop').click()",
      '  })',
    ].join('\n')
    expect(offendersOf(spec)).toHaveLength(1)
    expect(offendersOf(spec.replace('(fixture, 60)', '(fixture, 60, { after: 24, ms: 2_000 })'))).toEqual([])
  })
})

describe('specs that write the global notes', () => {
  // The fixture server has ONE global notes file. notes-editor-stress.spec.ts cleared it before
  // every test while its other tests typed into it on other workers: their next save answered
  // 409 and their text was gone (2026-11-01, four of its tests on CI). A spec that writes it
  // through the API runs its tests in one worker.
  const WRITES = (text: string) => text.split('\n').some((line, i, lines) =>
    line.includes('/api/notes/global') && (/\.put\(/.test(line) || lines.slice(i, i + 3).some((one) => /method: 'PUT'/.test(one))))
  const ONE_WORKER = /test\.describe\.configure\(\{ mode: '(?:default|serial)' \}\)/

  it('every one runs its tests in one worker', () => {
    const writers = sources.filter(({ file, text }) => file.endsWith('.spec.ts') && WRITES(text))
    expect(writers.map(({ file }) => file)).toContain('notes-editor-stress.spec.ts')
    expect(writers.filter(({ text }) => !ONE_WORKER.test(text)).map(({ file }) => file)).toEqual([])
  })
})

describe('the selection pill of the Files tab', () => {
  // It holds several actions (Comment, Ask here, Quote in chat). A spec that clicked the pill
  // itself pressed whatever sat in its middle: Quote in chat until Comment led the pill, Ask here
  // after it (2026-11-01), which opens a card beside the passage and leaves the composer alone, so
  // all four ask-about-this-focus tests failed together. A spec presses the action it means.
  const PILL = /(?:session-diff-ask-pill|file-ask-pill)['"\]]*\)/
  const offendersOf = (file: string, text: string): string[] => {
    const out: string[] = []
    const held = new Set<string>()
    text.split('\n').forEach((line, i) => {
      const bound = /\bconst (\w+) = [^\n]*(?:session-diff-ask-pill|file-ask-pill)['"\]]*\)\s*$/.exec(line)
      if (bound) held.add(bound[1]!)
      const direct = new RegExp(`${PILL.source}\\.click\\(`).test(line)
      const viaName = [...held].some((name) => new RegExp(`\\b${name}\\.click\\(`).test(line))
      if (direct || viaName) out.push(`${file}:${i + 1}: ${line.trim()}`)
    })
    return out
  }

  it('no spec clicks the pill instead of one of its actions', () => {
    expect(sources.flatMap(({ file, text }) => offendersOf(file, text))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = [
      "  const pill = page.locator('.session-diff-ask-pill')",
      '  await pill.click()',
      "  await page.getByTestId('file-ask-pill').click()",
      "  await pill.locator('[data-testid=\"file-ask-here\"]').click()",
    ].join('\n')
    expect(offendersOf('x.spec.ts', spec)).toHaveLength(2)
  })
})

describe('a key the editor handles itself, right after a click', () => {
  // ProseMirror hears of a click's caret from `selectionchange`, which Chromium runs after the
  // click's input; a key sent at once can come first. Typed text lands at the page's caret either
  // way, but Enter, Backspace, Tab and Delete are ProseMirror's own keys and act on the selection
  // it still holds: notes-code-fence-input's Enter split the note's heading instead of the line it
  // had clicked (2026-11-02, most CI runs). clickCaretInto (prosemirror-caret.ts) clicks until the
  // editor holds the caret.
  const KEY = /keyboard\.press\(['"](?:Enter|Backspace|Tab|Shift\+Tab|Delete)['"]\)/
  const editorSpec = (text: string) => /\.tiptap\b|ProseMirror|notes-editor/.test(text)
  const offendersOf = (file: string, text: string): string[] => {
    const out: string[] = []
    let prev = ''
    text.split('\n').forEach((line, i) => {
      const code = line.trim()
      if (!code || code.startsWith('//') || code.startsWith('*')) return
      if (KEY.test(code) && /\.click\(/.test(prev) && !prev.includes('clickCaretInto(')) out.push(`${file}:${i + 1}: ${code}`)
      prev = code
    })
    return out
  }

  it('waits for the editor to hold the caret before pressing it', () => {
    expect(sources.filter(({ text }) => editorSpec(text)).flatMap(({ file, text }) => offendersOf(file, text))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = [
      '  await block.click({ position: { x: box.width - 3, y: box.height / 2 } })',
      "  await page.keyboard.press('Enter')",
      '  await clickCaretInto(block)',
      "  await page.keyboard.press('Backspace')",
    ].join('\n')
    expect(offendersOf('x.spec.ts', spec)).toHaveLength(1)
  })
})

describe('a selection put into an editor by range', () => {
  // ProseMirror notes the page's selection when the editor gains focus and, 20 ms later,
  // writes its own back over it when the page's has not moved since (prosemirror-view
  // 1.42.9). A range put in BEFORE focus() is that unmoved selection, so the editor kept
  // its caret at the top: file-angle-brackets copied "" and typed before the heading
  // (2026-11-15). selectTextInEditor (prosemirror-caret.ts) focuses first and waits for
  // the editor to hold the range.
  const RANGE = /\.addRange\(|\.setBaseAndExtent\(/
  const offendersOf = (file: string, text: string): string[] => {
    const lines = text.split('\n')
    const out: string[] = []
    lines.forEach((line, i) => {
      if (!RANGE.test(line)) return
      // The rest of the same callback: up to the line that closes it.
      for (let j = i + 1; j < Math.min(lines.length, i + 12); j++) {
        const code = lines[j]!.trim()
        if (/^\}\s*,|^\}\)/.test(code)) break
        if (/\.focus\(\)/.test(code)) { out.push(`${file}:${j + 1}: ${code}`); break }
      }
    })
    return out
  }

  it('no spec focuses an editor after putting its range in', () => {
    const editorSpecs = sources.filter(({ text }) => /\.tiptap\b|ProseMirror|notes-editor|fv-wysiwyg-editor/.test(text))
    expect(editorSpecs.flatMap(({ file, text }) => offendersOf(file, text))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = [
      '      sel.removeAllRanges()',
      '      sel.addRange(range)',
      '      root.focus()',
      '      return',
      '    }',
      '  }, needle)',
      '    root.focus()',
      '    sel.addRange(range)',
      '  }, needle)',
      '  await editor.focus()',
    ].join('\n')
    expect(offendersOf('x.spec.ts', spec)).toEqual(['x.spec.ts:3: root.focus()'])
  })
})

describe('a picture inside an editor', () => {
  // prosemirror-view 1.42.6 puts a hidden <img class="ProseMirror-separator"> in front of an
  // image at the start of a block in WebKit and Firefox, so a bare `img` under the editor
  // matched it first: file-image-refresh waited for the hidden separator to show
  // (2026-11-15). EDITOR_IMG (prosemirror-caret.ts) or a class or attribute names the picture.
  const BARE = /(?:\.ProseMirror|\.tiptap|fv-wysiwyg-editor|\.notes-editor)\b[^'"`\n]*\simg(?![\w.[:#-])/
  const offendersOf = (file: string, text: string): string[] => text.split('\n')
    .flatMap((line, i) => BARE.test(line) && !line.trim().startsWith('//') && !line.trim().startsWith('*') ? [`${file}:${i + 1}: ${line.trim()}`] : [])

  it('no editor locator takes a bare img', () => {
    expect(sources.flatMap(({ file, text }) => offendersOf(file, text))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(offendersOf('x.spec.ts', "  const img = page.locator('.fv-wysiwyg-editor img').first()")).toHaveLength(1)
    expect(offendersOf('x.spec.ts', "  page.locator('.notes-editor .tiptap img')")).toHaveLength(1)
    expect(offendersOf('x.spec.ts', "  page.locator(`.fv-wysiwyg-editor ${EDITOR_IMG}`)")).toEqual([])
    expect(offendersOf('x.spec.ts', "  page.locator('.ProseMirror img[alt=\"pic\"]')")).toEqual([])
    expect(offendersOf('x.spec.ts', "  page.locator('.ProseMirror img.notes-wikiembed-img')")).toEqual([])
  })
})

describe('a row or a project header of the /tasks table', () => {
  // The table renders only what is in view once it holds more than 200 items, and the shared
  // fixture passes that on CI after a shard's earlier specs added their tasks: a header or a row
  // further down was not in the DOM, and the spec waited out its timeout (2026-11-01:
  // draft-surface-plus, the SurfacePlusProj header). A test that reads one narrows the table first
  // (the search box, a rail project, a query chip) or scrolls to it (tasks-table-helpers.ts).
  const ROW = /\.tp-row\b|tp-group-header|tasks-group-header|tasksPageGroupHeader\(/
  const NARROW = /tp-search|revealInTasksTable\(|expectNotInTasksTable\(|tp-rail-item|toggleQueryChip\(/
  // Reads only that some rows are drawn, which a windowed table always does.
  const ANY_ROWS = ['the /tasks table reads the project registry once for the whole table']
  const code = (text: string) => text.split('\n').filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line)).join('\n')
  /** File-local helpers by name, with their source (a one-line arrow, or up to the closing brace). */
  const helpers = (text: string): Array<[string, string]> => {
    const out: Array<[string, string]> = []
    const re = /^\s*(?:export )?(?:async )?function (\w+)\(|^\s*(?:export )?const (\w+) = (?:async )?\(/gm
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const lineEnd = text.indexOf('\n', m.index)
      const first = text.slice(m.index, lineEnd < 0 ? undefined : lineEnd)
      const end = /=>\s*\S/.test(first) && !first.trimEnd().endsWith('{') ? lineEnd : text.indexOf('\n}', m.index)
      out.push([(m[1] ?? m[2])!, text.slice(m.index, end < 0 ? undefined : end)])
    }
    return out
  }
  const offendersOf = (raw: string): string[] => {
    const text = code(raw)
    const all = helpers(text)
    const reads = all.filter(([, body]) => ROW.test(body) && !NARROW.test(body)).map(([name]) => name)
    const narrows = all.filter(([, body]) => NARROW.test(body)).map(([name]) => name)
    const calls = (body: string, names: string[]) => names.some((name) => new RegExp(`\\b${name}\\(`).test(body))
    return text.split(/\n(?=\s*test\()/)
      .filter((body) => /^\s*test\(/.test(body) && !ANY_ROWS.some((title) => body.includes(title)))
      .filter((body) => (ROW.test(body) || calls(body, reads)) && !NARROW.test(body) && !calls(body, narrows))
      .map((body) => body.trim().split('\n')[0]!.slice(0, 100))
  }

  it('every test that reads one narrows the table or scrolls to it', () => {
    expect(sources.flatMap(({ file, text }) => offendersOf(text).map((t) => `${file}: ${t}`))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = [
      'const row = (page: Page, id: string) => page.locator(`.tp-row[data-task-id="${id}"]`)',
      "test('a row on /tasks', async ({ page }) => {",
      '  await navigateToTasksPage(page)',
      "  await expect(row(page, 'x')).toBeVisible()",
      '})',
      "test('a header on /tasks', async ({ page }) => {",
      "  const header = tasksPageGroupHeader(page, 'P')",
      '  await revealInTasksTable(page, header)',
      '})',
    ].join('\n')
    expect(offendersOf(spec)).toEqual(["test('a row on /tasks', async ({ page }) => {"])
  })
})

describe('a document of megabytes', () => {
  // A web-first text matcher prints the whole received text, once per poll in its call log and
  // again in each copy of the error. When the 31MB letter in human-inbox.spec.ts missed its tail,
  // the JSON report grew past V8's longest string, the reporter could not write it, and shard 5
  // judged none of its 216 tests (2026-11-01, two of seven CI runs). A spec that builds such a
  // document reads it in the page (human-inbox.spec.ts `expectBodyHolds`).
  const MEGA_BUILD = /\.repeat\([^\n]*(?:1024 \* 1024|\b\d{2,3}_000\b)/
  const WHOLE_BODY_TEXT = /locator\('body'\)\)\.(?:toContainText|toHaveText)\(/

  it('no spec that builds one runs a text matcher on a whole body', () => {
    const offenders = sources
      .filter(({ text }) => MEGA_BUILD.test(text))
      .flatMap(({ file, text }) => text.split('\n')
        .map((line, i) => (WHOLE_BODY_TEXT.test(line) ? `${file}:${i + 1}: ${line.trim()}` : ''))
        .filter(Boolean))
    expect(offenders).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(MEGA_BUILD.test("const filler = `<p>${SENTENCE.repeat(Math.ceil((31 * 1024 * 1024) / SENTENCE.length))}</p>`")).toBe(true)
    expect(MEGA_BUILD.test("const filler = `<p>${'Yesterday the sync queue drained cleanly. '.repeat(30_000)}</p>`")).toBe(true)
    expect(WHOLE_BODY_TEXT.test("await expect(inner.locator('body')).toContainText(tail, { timeout: 60_000 })")).toBe(true)
  })
})

describe('the test ceiling on CI', () => {
  // Two cold loads of the dev mode fixture on a 4 core runner take 25 to 30 s (2026-11-01).
  it('gives a CI test room for two cold loads', () => {
    const config = fs.readFileSync(path.resolve(__dirname, '../../playwright.config.ts'), 'utf8')
    const m = config.match(/^  timeout: process\.env\.CI \? ([\d_]+) : ([\d_]+),$/m)
    expect(m, 'playwright.config.ts sets its test timeout by CI').not.toBeNull()
    expect(Number(m![1]!.replace(/_/g, ''))).toBeGreaterThanOrEqual(60_000)
  })
})

describe('specs on a fixture server of their own', () => {
  // A server a spec boots itself (startPluginFixture, or test-server.ts spawned directly) answers
  // its first page with a cold Vite boot: 12 to 15 s on an idle container, past 30 s on a 4 core
  // CI runner (2026-11-01: plugin-hot-reload on 4 of 5 runs, the sidebar never came). The first
  // wait for the app goes through expandSidebar in plugin-update-fixture.ts, which allows
  // COLD_SHELL_MS; a spec keeps no shorter copy of it.
  const OWN_SERVER = /startPluginFixture\(|['"]tests\/e2e\/browser\/test-server\.ts['"]/
  const SHORT_SIDEBAR_WAIT = /locator\('\.sidebar'\)\)\.toBeVisible\(\{ timeout: ([\d_]+) \}\)/
  const offendersOf = (file: string, text: string): string[] => {
    const out: string[] = []
    if (/^\s*(?:export )?async function expandSidebar\(/m.test(text)) out.push(`${file}: its own expandSidebar`)
    text.split('\n').forEach((line, i) => {
      const m = SHORT_SIDEBAR_WAIT.exec(line)
      if (m && Number(m[1]!.replace(/_/g, '')) < 90_000) out.push(`${file}:${i + 1}: ${line.trim()}`)
    })
    return out
  }

  it('wait for the app through the cold boot budget', () => {
    const fixture = sources.find(({ file }) => file === 'plugin-update-fixture.ts')!.text
    const budget = fixture.match(/^export const COLD_SHELL_MS = ([\d_]+)$/m)
    expect(budget, 'plugin-update-fixture.ts exports COLD_SHELL_MS').not.toBeNull()
    expect(Number(budget![1]!.replace(/_/g, ''))).toBeGreaterThanOrEqual(90_000)
    expect(fixture).toContain("await expect(page.locator('.sidebar')).toBeVisible({ timeout: COLD_SHELL_MS })")
    const own = sources.filter(({ file, text }) => file.endsWith('.spec.ts') && OWN_SERVER.test(text))
    expect(own.map(({ file }) => file)).toEqual(expect.arrayContaining(['native-plugin.spec.ts', 'plugin-hot-reload.spec.ts']))
    expect(own.flatMap(({ file, text }) => offendersOf(file, text))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = [
      'async function expandSidebar(page: Page): Promise<void> {',
      "  await expect(page.locator('.sidebar')).toBeVisible({ timeout: 30_000 })",
      '}',
    ].join('\n')
    expect(offendersOf('x.spec.ts', spec)).toHaveLength(2)
  })
})

describe('a kanban worker that errs', () => {
  // A worker's error wakes its idle leader, and the leader's woken turn ends handed back: 20 s
  // later it reads Needs you and every Needs you count of the team is one more than its cards
  // (2026-11-01: C33 read 1 for 0 on 4 of 11 CI runs). The error goes through
  // withLeaderCarryingOn (board-kanban-fixture.ts), which sets the leader's line again after it.
  const ERRS = /startSession\([^\n]*'error'\)/

  it('keeps the leader carrying on', () => {
    const offenders: string[] = []
    for (const { file, text } of sources) {
      if (!/seedKanbanTeam\(/.test(text)) continue
      text.split('\n').forEach((line, i) => {
        if (ERRS.test(line) && !line.includes('withLeaderCarryingOn(')) offenders.push(`${file}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const line = "  await startSession(api, ERROR_CARD(), 'error')"
    expect(ERRS.test(line) && !line.includes('withLeaderCarryingOn(')).toBe(true)
  })
})

describe('a main-thread CPU budget', () => {
  // A budget in ms of the page's main-thread CPU holds only on the machine it was set on: the
  // kanban open measured 290 to 360 on the Mac, about 700 in an 8 CPU container and up to 1,058 on
  // a loaded CI runner, for the same code (2026-11-01: C50 on 3 of 11 CI runs). A spec that reads
  // that clock (CDP TaskDuration) scales its budget by a reference draw on the same clock
  // (cpu-reference.ts, whose cpuClock and cpuOfScript read it for a spec).
  const READS_CPU = /\bTaskDuration\b|\bcpuClock\(|\bcpuOfScript\(/
  const SCALES = /\breferenceDrawMs\(/

  it('scales with a reference draw on the same clock', () => {
    const readers = sources.filter(({ file, text }) => file !== 'cpu-reference.ts' && READS_CPU.test(text))
    expect(readers.map(({ file }) => file)).toEqual(expect.arrayContaining(['board-kanban-layout.spec.ts', 'threads-open-heavy.spec.ts']))
    expect(readers.filter(({ text }) => !SCALES.test(text)).map(({ file }) => file)).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = "const t = metrics.find((m) => m.name === 'TaskDuration')\nexpect(openCpu).toBeLessThan(500)"
    expect(READS_CPU.test(spec) && !SCALES.test(spec)).toBe(true)
    const shared = "const read = await cpuClock(page, 'chromium')\nexpect(openCpu).toBeLessThan(500)"
    expect(READS_CPU.test(shared) && !SCALES.test(shared)).toBe(true)
  })
})

describe('a fixture Vite server', () => {
  // Every fixture server with a dev mode Vite keeps its own dependency cache (cacheDir in its temp
  // dir). Two Vite servers on the one web/node_modules/.vite re-optimize into each other's cache:
  // the page of the one that did not gets 504 Outdated Optimize Dep for its dependencies and never
  // mounts (2026-11-01: plugin-hot-reload's own fixture showed the boot splash for 90 s on 4 of 5
  // CI runs), or loads two copies of React.
  const offendersOf = (file: string, text: string): string[] => {
    const out: string[] = []
    let at = text.indexOf('createViteServer({')
    while (at >= 0) {
      const call = text.slice(at, text.indexOf('\n})', at) >= 0 ? text.indexOf('\n})', at) : undefined)
      const end = call.search(/\n\s*server: \{/)
      if (!/\bcacheDir: /.test(end >= 0 ? call.slice(0, end) : call)) out.push(`${file}:${text.slice(0, at).split('\n').length}`)
      at = text.indexOf('createViteServer({', at + 1)
    }
    return out
  }

  it('has a dependency cache of its own', () => {
    const servers = sources.filter(({ text }) => text.includes('createViteServer({'))
    expect(servers.map(({ file }) => file)).toEqual(expect.arrayContaining(['test-server.ts', 'mail-app-server.ts']))
    expect(servers.flatMap(({ file, text }) => offendersOf(file, text))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const server = "const viteServer = await createViteServer({\n  root: path.join(repoRoot, 'web'),\n  server: {\n    port,\n  },\n})"
    expect(offendersOf('x-server.ts', server)).toHaveLength(1)
    expect(offendersOf('x-server.ts', server.replace("'web'),", "'web'),\n  cacheDir: path.join(tmpBase, 'vite-cache'),"))).toEqual([])
  })
})

describe('a long task budget', () => {
  // A long task's length scales with the machine like any CPU work: C96's 50 ms read 60 in an 8 CPU
  // container on a build that holds it on a desktop core (2026-11-01). A spec that judges long tasks
  // grows the budget by a reference draw read on the same clock (cpu-reference.ts longTaskBudget).
  const JUDGES_LONG_TASKS = /'longtask'|watchLongTasks\(/

  it('every spec that judges long tasks scales its budget by the reference draw', () => {
    const judges = sources.filter(({ file, text }) => file.endsWith('.spec.ts') && JUDGES_LONG_TASKS.test(text))
    expect(judges.map(({ file }) => file)).toEqual(expect.arrayContaining(['board-kanban-layout.spec.ts', 'session-thread-perf.spec.ts']))
    expect(judges.filter(({ text }) => !/\blongTaskBudget\(/.test(text)).map(({ file }) => file)).toEqual([])
  })

  // The longtask entry is wall time, and on a runner with more runnable threads than cores it counts
  // the wait for a core too: C96 read 80 tasks of 50 to 347 ms beside a 346 ms reference on CI
  // (2026-11-02), and C38 failed the same way. The budget (a CPU measure) judges each task's own CPU
  // from Chrome's trace (traceTaskTimes), and the wall time only behind machineQuiet().
  const wallUngated = (text: string): boolean => text.split('\n').some((line) =>
    /\.toBeLessThanOrEqual\([^)]*(?:longBudget|budget|longTaskBudget\()/i.test(line) && /\blong\b|\bworst\b/.test(line) && !/machineQuiet\(\)|\bspare\b/.test(line))

  it('every one judges the CPU of its tasks, and their wall time only on a quiet machine', () => {
    const judges = sources.filter(({ file, text }) => file.endsWith('.spec.ts') && JUDGES_LONG_TASKS.test(text))
    expect(judges.filter(({ text }) => !/\btraceTaskTimes\(/.test(text)).map(({ file }) => file)).toEqual([])
    expect(judges.filter(({ text }) => wallUngated(text)).map(({ file }) => file)).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(wallUngated('  if (supported) expect(Math.max(0, ...(long ?? []))).toBeLessThanOrEqual(longBudget)')).toBe(true)
    expect(wallUngated("    expect(worst, `long tasks per step`).toBeLessThanOrEqual(budget)")).toBe(true)
    expect(wallUngated('  if (supported && spare) expect(Math.max(0, ...(long ?? []))).toBeLessThanOrEqual(longBudget)')).toBe(false)
  })
})

describe('a tool of a mail group line', () => {
  // The check and more (...) buttons are drawn only while the pointer is over their line. A spec
  // that hovered and then clicked lost the race to a list redrawing under the still pointer: the
  // pointer was over another line and the click waited out the test for a tool that was not drawn
  // (2026-11-02: mail-grouping-bulk's Retry test, 240 s, on CI). Every press goes through
  // pressGroupTool (mail-grouping-helpers.ts), which hovers and presses as one step until it lands.
  const TOOL = /getByTestId\('mail-group-(?:mark|more)'\)/
  const offendersOf = (file: string, text: string): string[] => {
    const out: string[] = []
    const held = new Set<string>()
    text.split('\n').forEach((line, i) => {
      const bound = /\bconst (\w+) = [^\n]*getByTestId\('mail-group-(?:mark|more)'\)/.exec(line)
      if (bound) held.add(bound[1]!)
      const direct = TOOL.test(line) && /\)\.click\(/.test(line)
      const viaName = [...held].some((name) => new RegExp(`\\b${name}\\.click\\(`).test(line))
      if (direct || viaName) out.push(`${file}:${i + 1}: ${line.trim()}`)
    })
    return out
  }

  it('every press goes through pressGroupTool', () => {
    const pressers = sources.filter(({ text }) => text.includes('pressGroupTool(')).map(({ file }) => file)
    expect(pressers).toEqual(expect.arrayContaining(['mail-grouping-bulk.spec.ts', 'mail-grouping.spec.ts']))
    expect(sources.flatMap(({ file, text }) => offendersOf(file, text))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = [
      '  await line.hover()',
      "  const mark = line.getByTestId('mail-group-mark')",
      '  await mark.click()',
      "  await line.getByTestId('mail-group-more').click()",
    ].join('\n')
    expect(offendersOf('x.spec.ts', spec)).toHaveLength(2)
  })
})

describe('a spec that resets a threads fixture', () => {
  // Every test of a threads spec resets its fixture session first, and fullyParallel runs them on
  // every worker at once: another worker's reset landed in the middle of a test (2026-11-02: N39's
  // `Removed · Undo` was drawn, then gone 2.5 s later, on CI). resetThreadsFixture takes the
  // session's lease (fixture-lease.ts) and holds it until the test ends, which only `test` from
  // threads-helpers.ts lets go of.
  const RESETS = /\bresetThreadsFixture\(/
  const usesLeaseTest = (text: string): boolean =>
    /^import \{[^}]*\btest\b[^}]*\} from '\.\/(?:threads-helpers|fixture-lease)'/m.test(text)
    && !/^import \{[^}]*\btest\b[^}]*\} from '@playwright\/test'/m.test(text)

  it('every one runs its tests with the test that lets the lease go', () => {
    const resetters = sources.filter(({ file, text }) => file.endsWith('.spec.ts') && RESETS.test(text))
    expect(resetters.map(({ file }) => file)).toContain('session-thread-fixes-r3.spec.ts')
    expect(resetters.filter(({ text }) => !usesLeaseTest(text)).map(({ file }) => file)).toEqual([])
    const helpers = sources.find(({ file }) => file === 'threads-helpers.ts')!.text
    expect(helpers).toMatch(/withFixtureLease\(`threads:\$\{sessionId\}`/)
  })

  // Reading one is using it too: session-thread-map opened the dense session with no reset while
  // other workers' tests hid and archived its questions, and its long map came out short
  // (2026-11-02, CI, C16). A spec that opens a threads fixture resets it, and so holds its lease.
  it('every spec that opens a threads fixture session resets it first', () => {
    const openers = sources.filter(({ file, text }) => file.endsWith('.spec.ts') && /\bopenThreadsSession\(/.test(text))
    expect(openers.map(({ file }) => file)).toEqual(expect.arrayContaining(['session-thread-map.spec.ts', 'sidebar-peek.spec.ts']))
    expect(openers.filter(({ text }) => !RESETS.test(text) || !usesLeaseTest(text)).map(({ file }) => file)).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(usesLeaseTest("import { expect, test, type Page } from '@playwright/test'\nimport { resetThreadsFixture } from './threads-helpers'")).toBe(false)
    expect(usesLeaseTest("import { expect, type Page } from '@playwright/test'\nimport { resetThreadsFixture, test } from './threads-helpers'")).toBe(true)
  })
})

describe('a spec that judges main-thread CPU or long tasks', () => {
  // The fixture serves the SPA through Vite in development mode, where React renders every
  // component twice (StrictMode) and captures a debug stack per element: a Question stack pop read
  // 154 to 206 ms there and 57 to 68 ms in the production build of the same code (2026-11-01, C38).
  // A CPU or long task budget judged there measures React's debugging, so a spec that reads one
  // loads the bundle users run (production-bundle.ts serveProductionBundle).
  const JUDGES_CPU = /\bTaskDuration\b|['"]longtask['"]|\bwatchLongTasks\(|\btraceTaskTimes\(|\breferenceDrawMs\(|\blongTaskBudget\(|\bcpuBudget\(/
  const SERVES = /\bawait serveProductionBundle\(\w+\)/
  const offenders = (files: Array<{ file: string; text: string }>): string[] =>
    files.filter(({ file, text }) => file.endsWith('.spec.ts') && JUDGES_CPU.test(text) && !SERVES.test(text)).map(({ file }) => file)

  it('every one loads the production bundle', () => {
    const judges = sources.filter(({ file, text }) => file.endsWith('.spec.ts') && JUDGES_CPU.test(text)).map(({ file }) => file)
    expect(judges).toEqual(expect.arrayContaining(['board-kanban-layout.spec.ts', 'mail-grouping-live.spec.ts', 'session-thread-perf.spec.ts']))
    expect(offenders(sources)).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const judged = "  const reference = await referenceDrawMs(page, read)\n  expect(cpu).toBeLessThan(cpuBudget(500, 3, reference))"
    expect(offenders([{ file: 'x.spec.ts', text: judged }])).toEqual(['x.spec.ts'])
    expect(offenders([{ file: 'x.spec.ts', text: `  await serveProductionBundle(page)\n${judged}` }])).toEqual([])
    expect(offenders([{ file: 'x.spec.ts', text: "  new PerformanceObserver(() => {}).observe({ type: 'longtask' })" }])).toEqual(['x.spec.ts'])
  })

  it('CI builds the bundle before the browser shards run', () => {
    // serveProductionBundle refuses a missing or stale build under CI, so the browser job builds it first.
    const ci = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/ci.yml'), 'utf8')
    const start = ci.indexOf('\n  browser:\n')
    expect(start).toBeGreaterThan(0)
    const job = ci.slice(start + 1)
    const next = job.search(/\n {2}[\w-]+:\n/)
    const body = next > 0 ? job.slice(0, next) : job
    const build = body.indexOf('cd web && bun x vite build')
    const run = body.indexOf('bun x playwright test')
    expect(build).toBeGreaterThan(0)
    expect(run).toBeGreaterThan(build)
  })
})

describe('a spec that sends a decision letter as a session', () => {
  // Walnut refuses a session's action_required letter that does not name which of the user's own
  // kinds it is (409 user_kind, src/core/human-inbox/user-kind-letter.ts). Seven specs still sent
  // the old shape and failed on CI the day the check landed (2026-11-02). A spec that posts letters
  // with a caller session names the kind on every decision letter it builds.
  const SENDS_AS_SESSION = /CALLER_SID_HEADER|x-walnut-caller-sid/
  const decisions = (text: string): number =>
    text.split('\n').filter((line) => /type: 'action_required'/.test(line) && !/toMatchObject|expect\(/.test(line)).length
  const named = (text: string): number => (text.match(/\buser_kind: '/g) ?? []).length
  // A helper of this folder that posts letters with a caller session (inbox-items-helpers.ts
  // sendItems) makes every spec importing it a session sender too.
  const senderHelpers = (files: Array<{ file: string; text: string }>): string[] => files
    .filter(({ file, text }) => !file.endsWith('.spec.ts') && SENDS_AS_SESSION.test(text) && text.includes('/api/v1/human-inbox'))
    .map(({ file }) => file.replace(/\.ts$/, ''))
  const offenders = (files: Array<{ file: string; text: string }>): string[] => {
    const helpers = senderHelpers(files)
    const sendsAsSession = (text: string) => SENDS_AS_SESSION.test(text)
      || helpers.some((helper) => text.includes(`from './${helper}'`))
    return files.filter(({ file, text }) => file.endsWith('.spec.ts') && sendsAsSession(text) && decisions(text) > named(text)).map(({ file }) => file)
  }

  it('every decision letter names its user kind', () => {
    expect(senderHelpers(sources)).toContain('inbox-items-helpers')
    expect(offenders(sources)).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const sent = "  await request.post('/api/v1/human-inbox', {\n    headers: { 'x-walnut-caller-sid': sid },\n    data: { subject, type: 'action_required', markdown: 'Pick one.' },\n  })"
    expect(offenders([{ file: 'x.spec.ts', text: sent }])).toEqual(['x.spec.ts'])
    expect(offenders([{ file: 'x.spec.ts', text: sent.replace("markdown:", "user_kind: 'user_own', user_kind_why: 'his call', markdown:") }])).toEqual([])
    expect(offenders([{ file: 'x.spec.ts', text: "  expect(letter).toMatchObject({ type: 'action_required' })\n  headers: { 'x-walnut-caller-sid': sid }" }])).toEqual([])
    const helper = { file: 'letters-helpers.ts', text: "  await request.post('/api/v1/human-inbox', { data, headers: { 'x-walnut-caller-sid': sid } })" }
    const viaHelper = "import { send } from './letters-helpers'\n  await send(request, { type: 'action_required', actions })"
    expect(offenders([helper, { file: 'y.spec.ts', text: viaHelper }])).toEqual(['y.spec.ts'])
  })
})

/** A file's test bodies, each from its `test(` to the next (nested in a describe or not). */
const testBodies = (text: string): string[] => text.split(/\n(?=[ \t]*test\()/).slice(1)
const titleOf = (body: string): string => body.trim().split('\n')[0]!.slice(0, 90)

describe('a spec that turns Quiet on', () => {
  // Quiet is server state: on the shared fixture server every later spec reads it (no bell dot,
  // a "Quiet" bell name). 2026-11-02 CI: the bell spec's Quiet test failed, its finally
  // waited on a closed panel until the timeout, and four specs after it failed on the Quiet it
  // left. A hook runs after a timeout too: such a spec ends Quiet in test.afterEach.
  const quietOn = (text: string): boolean => {
    if (/getByTestId\('nfc-quiet-toggle'\)\.(?:click|tap)\(|\/api\/quiet['"`][^\n]*\bon: ?true/.test(text)) return true
    const names = [...text.matchAll(/const (\w+) = \w+\.getByTestId\('nfc-quiet-toggle'\)/g)].map((m) => m[1]!)
    return names.some((n) => new RegExp(`\\b${n}\\.(?:click|tap)\\(`).test(text))
  }
  const ENDS = /test\.afterEach\([^\n]*endServerQuiet\(/
  const offenders = (files: Array<{ file: string; text: string }>): string[] =>
    files.filter(({ file, text }) => file.endsWith('.spec.ts') && quietOn(text) && !ENDS.test(text)).map(({ file }) => file)

  it('every one ends Quiet in an afterEach hook', () => {
    expect(sources.filter(({ file, text }) => file.endsWith('.spec.ts') && quietOn(text)).map(({ file }) => file)).toContain('host-attention-dots.spec.ts')
    expect(offenders(sources)).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = "  const toggle = page.getByTestId('nfc-quiet-toggle')\n  await toggle.click()\n  try {} finally { await toggle.click() }"
    expect(offenders([{ file: 'x.spec.ts', text: spec }])).toEqual(['x.spec.ts'])
    expect(offenders([{ file: 'x.spec.ts', text: `  test.afterEach(async ({ request }) => { await endServerQuiet(request) })\n${spec}` }])).toEqual([])
    expect(offenders([{ file: 'x.spec.ts', text: "  await request.put('/api/quiet', { data: { on: true, minutes: 5 } })" }])).toEqual(['x.spec.ts'])
    // Measuring the toggle turns nothing on.
    expect(offenders([{ file: 'x.spec.ts', text: "  const quiet = page.getByTestId('nfc-quiet-toggle')\n  await quiet.boundingBox()" }])).toEqual([])
  })
})

describe('a test that reads the Errors rail count or the bell', () => {
  // The Errors badge counts the feed's error cards with the problem hosts, and the bell's number
  // and name count the feed's asks with the pending approvals. The fixture server holds every
  // error, ask and approval an earlier spec on it left (2026-11-02 CI: BP-C58 read 6 for its one
  // host; 2026-11-16 CI: HD-8 and C67 read "Notifications, 191 waiting; remote hosts need
  // attention"). A test that reads one of them on a page serves that page its feed (bpSetup, or
  // seedFeed for a page it loads itself). The bell here is the desktop one
  // (host-problems-fixture-helpers.ts); a spec with its own bell routes its own feed.
  const serves = (text: string, p: string): boolean => new RegExp(`\\b(?:bpSetup|seedFeed)\\(${p}\\b`).test(text)
  const READS = [
    /\berrorsBadge\((\w+)\)/g,
    /\bbellCount\((\w+)\)/g,
    /\bbell\((\w+)\)(?:,[^)]*)?\)\.(?:not\.)?toHaveAttribute\('(?:aria-label|title)'/g,
  ]
  const readsBell = (file: string, text: string): boolean => /import \{[^}]*\bbell\b[^}]*\} from '\.\/host-problems-fixture-helpers'/.test(text) || file === 'host-attention-helpers.ts'
  const offendersOf = (text: string, file = 'x.spec.ts'): string[] => {
    // A beforeEach that serves `page` its feed covers every test's `page`.
    const hooked = (text.match(/test\.beforeEach\([^\n]*/g) ?? []).some((line) => serves(line, 'page'))
    const reads = readsBell(file, text) ? READS : READS.slice(0, 2)
    return testBodies(text).flatMap((body) => {
      const pages = new Set(reads.flatMap((re) => [...body.matchAll(re)].map((m) => m[1]!)))
      return [...pages].filter((p) => !(hooked && p === 'page') && !serves(body, p)).map((p) => `${titleOf(body)} (${p})`)
    })
  }

  it('every one serves the page its feed', () => {
    const readers = sources.filter(({ file, text }) => file.endsWith('.spec.ts') && READS.some((re) => new RegExp(re.source).test(text)))
    expect(readers.map(({ file }) => file)).toEqual(expect.arrayContaining(['notification-host-problems.spec.ts', 'host-attention-dots.spec.ts', 'host-problems-settings.spec.ts']))
    expect(readers.flatMap(({ file, text }) => offendersOf(text, file).map((t) => `${file}: ${t}`))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = [
      "  test('BP-C58: a host counts 1', async ({ page, browser }) => {",
      '    await isolatePrefs(page)',
      '    await loadApp(page)',
      "    await expect(errorsBadge(page)).toHaveText('1')",
      '  })',
    ].join('\n')
    expect(offendersOf(`x\n${spec}`)).toHaveLength(1)
    expect(offendersOf(`x\n${spec.replace('isolatePrefs(page)', 'seedFeed(page, [])')}`)).toEqual([])
    expect(offendersOf(`x\n${spec.replace('isolatePrefs(page)', 'bpSetup(page)')}`)).toEqual([])
    expect(offendersOf(`test.beforeEach(async ({ page }) => { await seedFeed(page, []) })\n${spec}`)).toEqual([])
    // A second page reads its own count: it needs its own feed.
    expect(offendersOf(`x\n${spec.replace("expect(errorsBadge(page))", 'seedFeed(page, [])\n    await expect(errorsBadge(page2))')}`)).toHaveLength(1)
    // The bell's name (HD-8, C67): read on a page that loaded the server's feed.
    const named = [
      "import { bell, loadApp } from './host-problems-fixture-helpers'",
      "  test('C67: the bell names hosts', async ({ page }) => {",
      '    await loadApp(page)',
      "    await expect(bell(page)).toHaveAttribute('aria-label', 'Notifications: remote hosts need attention')",
      '  })',
    ].join('\n')
    expect(offendersOf(named)).toHaveLength(1)
    expect(offendersOf(named.replace('await loadApp(page)', 'await seedFeed(page, [])\n    await loadApp(page)'))).toEqual([])
    expect(offendersOf(named.replace("toHaveAttribute('aria-label'", "toHaveAttribute('title'"))).toHaveLength(1)
    expect(offendersOf(named.replace("expect(bell(page)).toHaveAttribute('aria-label', 'Notifications: remote hosts need attention')", "expect(bellCount(page)).toHaveCount(0)"))).toHaveLength(1)
    // Another spec's own bell (the phone's) is not this one.
    expect(offendersOf(named.replace("import { bell, loadApp } from './host-problems-fixture-helpers'", "const bell = (page: Page) => page.getByTestId('phone-bell')"))).toEqual([])
  })
})

describe('a test that loads a page again after it opened full screen or a split view', () => {
  // Full screen and a session panel's split view (Board, Files, Changed, Terminal, ...) come back
  // after a reload or another visit as they were left (hooks/fullscreen-owner.ts,
  // components/sessions/panel-view.ts; 2026-11-02, the user asked for it), and a split view opens
  // in full screen on a wide window. Tests written before it loaded Home again expecting the old
  // reset, and the panel back in full screen took the click meant for a task row (2026-11-02:
  // board-kanban-controls C80, board-kanban-lanes-edit C18, board-kanban-prompt C34). Such a test
  // leaves full screen first (`leaveFullscreen` in draft-helpers.ts, which closes the split too),
  // unless what it checks after the load is the kept view itself (KEEPS below, with why).
  // A click on a split view's chip or on Full screen; a line that sees a split view open.
  const OPEN_CLICK = /session-board-chip|session-action-chip(?!-)|session-header-tool(?!-)|data-header-id="?(?:changed|files|terminal|board)\b|getByRole\('button', \{ name: ['"](?:Changed|Files|Terminal|Board)['"]|Expand session to full screen|session-menu-(?:changed|files|terminal|board|fullscreen)\b/
  const OPEN_SEEN = /task-board-pane|session-file-explorer(?!-)/
  // The header's Full screen button is a toggle: in full screen it leaves.
  const TOGGLE = /session-panel-expand/
  const LEAVES = /\bleaveFullscreen\(|Exit full screen|Collapse session/
  // A second window of the same context shares the first one's storage, so the kept view too.
  const LOADS = /\.(?:reload|goto|setContent)\(|\bcontext\(\)\.newPage\(/
  const CLICKS = /\.(?:click|tap|dblclick|press)\(/
  const ABSENT = /toHaveCount\(0\)|toBeHidden\(|\.not\./
  /** The tests whose load after a split or full screen checks what came back. */
  const KEEPS: Record<string, string[]> = {
    // The kept view is what they check.
    'view-state-kept.spec.ts': ["a plugin page's session panel comes back", 'a home column comes back as it was left'],
    'layout-record-restart.spec.ts': ['a full-screen session panel comes back after a reload'],
    // They read the view that came back: the Board, the Files view, the full screen.
    'board-kanban-round4.spec.ts': ['R3-03: the Board opened after a reload'],
    'board-kanban-round3.spec.ts': ['N5: a reload lays the lanes out once', 'C12: completed after the user placed it'],
    'file-stale-writeback.spec.ts': ['a reload with unsaved text'],
    // The Files view that comes back holds what they check: the recent files, a
    // replayed draft, the newer words a reload must bring back.
    'file-doc-bar.spec.ts': ['nothing open lists the files read last', 'a draft replayed on open reaches disk on its own', 'an older write landing keeps the newer', 'text typed and reloaded at once comes back'],
    // A previewed page's storage after a reload of Walnut is the check, read in the Files view that comes back.
    'file-html-preview-storage.spec.ts': ['every storage API keeps what the page wrote'],
    'first-use-files.spec.ts': ['Files starts at the host home and preserves a chosen file across reopening'],
    // The full screen Source view and the reading mode that come back after a reload are the check.
    'files-changed-ask-here.spec.ts': ['Files: saved questions in the full screen Source view survive reloads', 'Files: an unscrolled reading mode is kept immediately across reloads'],
    'session-thread-review-sidebar.spec.ts': ['a card shows its whole thread with its own scroll'],
    // The full-screen split that comes back holds each pane's reading place, the check; a fling's
    // end is the place it must bring back.
    'session-reading-place.spec.ts': ['a reload brings each pane back to its place', 'a fling that coasts past the second'],
    // The full-screen reading split that comes back is the check: the pane, its side-by-side way
    // and the place measured in full screen before the reload, then the split staying closed.
    'session-reader-split.spec.ts': ['read a message on top, ask below: open, hold, re-land, resize, turn, reload, close'],
    // Each tab keeps its own view (dc8132c6b): the second tab's load is the check.
    'view-state-tabs.spec.ts': ["another tab's session panel view never moves this tab's"],
    // The Terminal view that comes back is the check: each terminal reattached after a
    // reload, the same terminals in a second window, the dock's height kept.
    'terminal-multi.spec.ts': ['several terminals: tabs, splits, a reload reattaches each', 'a split splits only the focused pane', 'the terminal docked under Changed and Files'],
    // Tree Mode's split survives a reload: the pages, the path and every draft that came back are the check.
    'session-tree-split.spec.ts': ['A: asking splits, each page sends into its own question, a reload keeps the pages', 'B: Cmd+[ / Cmd+] slide the pages'],
    // The sibling page's share of the column, dragged, is what the reload checks.
    'session-tree-panes-keep.spec.ts': ['the sibling sits above the right page with its own composer'],
  }

  type Step = 'open' | 'toggle' | 'leave' | 'load'
  const isComment = (line: string): boolean => /^\s*(?:\/\/|\*|\/\*)/.test(line)
  /** Every named function a file defines, with its body: `function f(`, `const f = async (`. */
  const functionsOf = (text: string): Map<string, string> => {
    const out = new Map<string, string>()
    const head = /(?:function\s+|const\s+)(\w+)\s*(?:=\s*(?:async\s*)?)?(?:<[^>\n]*>)?\(/g
    for (const m of text.matchAll(head)) {
      // Past its parameters, only a return type and `=>` may come before the body's brace.
      let close = m.index + m[0].length
      for (let parens = 1; close < text.length && parens > 0; close++) {
        if (text[close] === '(') parens++
        else if (text[close] === ')') parens--
      }
      const lead = /^\s*(?::\s*[^{=;\n]+?)?\s*(?:=>\s*)?\{/.exec(text.slice(close, close + 200))
      if (!lead) continue
      const open = close + lead[0].length - 1
      let depth = 0
      let end = open
      for (; end < text.length; end++) {
        if (text[end] === '{') depth++
        else if (text[end] === '}' && --depth === 0) break
      }
      if (!out.has(m[1]!)) out.set(m[1]!, text.slice(open, end))
    }
    return out
  }
  /** What one line does, by itself (a locator kept in `chips` and clicked later counts as its chip). */
  const lineStep = (line: string, chips: Set<string>): Step | null => {
    if (LEAVES.test(line)) return 'leave'
    if (LOADS.test(line)) return 'load'
    const clicks = CLICKS.test(line)
    if (clicks && TOGGLE.test(line)) return 'toggle'
    if (clicks && OPEN_CLICK.test(line) && !line.includes('draft-composer-bar')) return 'open'
    if (clicks && [...chips].some((c) => new RegExp(`\\b${c}\\.(?:click|tap)\\(`).test(line))) return 'open'
    if (OPEN_SEEN.test(line) && !ABSENT.test(line)) return 'open'
    return null
  }
  /** The steps a piece of code takes in order, through the functions it calls (`fns`). */
  const stepsOf = (code: string, fns: Map<string, string>, seen: Set<string> = new Set()): Step[] => {
    const chips = new Set([...code.matchAll(/const (\w+) = [^\n]*/g)]
      .filter((m) => OPEN_CLICK.test(m[0]) && !m[0].includes('draft-composer-bar')).map((m) => m[1]!))
    const steps: Step[] = []
    for (const line of code.split('\n')) {
      if (isComment(line)) continue
      const step = lineStep(line, chips)
      // A window opened as a helper's argument (`openBoard(await page.context().newPage())`) comes first.
      const first = step === 'load' && /\bcontext\(\)\.newPage\(/.test(line)
      if (step && first) steps.push(step)
      for (const m of line.matchAll(/\b(\w+)\(/g)) {
        const body = fns.get(m[1]!)
        if (body !== undefined && !seen.has(m[1]!)) steps.push(...stepsOf(body, fns, new Set([...seen, m[1]!])))
      }
      if (step && !first) steps.push(step)
    }
    return steps
  }
  /** Each test: its title and body, from its `test(` line to the `})` that closes it. */
  const testsOf = (text: string): Array<{ title: string; body: string }> => {
    const lines = text.split('\n')
    const out: Array<{ title: string; body: string }> = []
    lines.forEach((line, i) => {
      const m = /^([ \t]*)test\((.*)$/.exec(line)
      if (!m) return
      let end = i + 1
      while (end < lines.length && !new RegExp(`^${m[1]}\\}\\)`).test(lines[end]!)) end++
      out.push({ title: line.trim().slice(0, 90), body: lines.slice(i, end + 1).join('\n') })
    })
    return out
  }
  /** The functions a file can call: the ones it imports from a sibling helper file, then its own. */
  const callableIn = (text: string, files: Array<{ file: string; text: string }>): Map<string, string> => {
    const fns = new Map<string, string>()
    for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\/([\w.-]+)'/g)) {
      const from = files.find(({ file }) => file === `${m[2]}.ts`)
      if (!from) continue
      const theirs = functionsOf(from.text)
      for (const name of m[1]!.split(',').map((n) => n.replace(/^\s*type\s+/, '').trim()).filter(Boolean)) {
        const body = theirs.get(name)
        // The helper's own calls resolve in its file.
        if (body !== undefined) fns.set(name, `${body}\n${[...theirs].filter(([k]) => k !== name && body.includes(`${k}(`)).map(([, v]) => v).join('\n')}`)
      }
    }
    for (const [k, v] of functionsOf(text)) fns.set(k, v)
    return fns
  }
  /**
   * Whether a load came while full screen or a split view was open, and the test went on with the
   * view that came back: no leave between that load and its next split view or its end.
   */
  const reloadsOpen = (steps: Step[]): boolean => {
    let open = false
    let kept = false
    for (const step of steps) {
      if (step === 'load') { kept ||= open; open = false }
      else if (step === 'leave') { open = false; kept = false }
      else if (kept) return true
      else if (step === 'open') open = true
      else open = !open
    }
    return kept
  }
  const offenders = (files: Array<{ file: string; text: string }>): string[] => {
    return files.filter(({ file }) => file.endsWith('.spec.ts')).flatMap(({ file, text }) => {
      const fns = callableIn(text, files)
      return testsOf(text).filter(({ title, body }) => {
        if ((KEEPS[file] ?? []).some((t) => title.includes(t))) return false
        return reloadsOpen(stepsOf(body, fns))
      }).map(({ title }) => `${file}: ${title}`)
    })
  }

  it('every one leaves full screen before it loads the page again', () => {
    // The rule reads the real specs: without their leaveFullscreen the reported ones are found.
    const bare = sources.map(({ file, text }) => ({ file, text: text.replaceAll('await leaveFullscreen(page)', '') }))
    expect(offenders(bare).filter((t) => /C80:|C18:|C34:/.test(t))).toHaveLength(3)
    expect(offenders(sources)).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const helper = [
      'async function openBoard(page: Page): Promise<Locator> {',
      '  await page.setContent(`<a href="${BASE}/">Open Walnut</a>`)',
      "  await panel.getByTestId('session-board-chip').click()",
      '  return pane',
      '}',
    ].join('\n')
    const visits = "test('C80: a second visit', async ({ page }) => {\n  const pane = await openBoard(page)\n  await openBoard(page)\n})"
    const spec = `${helper}\n${visits}`
    expect(offenders([{ file: 'x.spec.ts', text: spec }])).toHaveLength(1)
    // Leaving full screen in the helper, before its load, covers every visit.
    const left = spec.replace('  await page.setContent', '  await leaveFullscreen(page)\n  await page.setContent')
    expect(offenders([{ file: 'x.spec.ts', text: left }])).toEqual([])
    // A test KEEPS lists checks the view that came back.
    const kept = spec.replace('C80: a second visit', 'R3-03: the Board opened after a reload')
    expect(offenders([{ file: 'board-kanban-round4.spec.ts', text: kept }])).toEqual([])
    // A helper imported from a sibling file counts too.
    const shared = { file: 'board-helpers.ts', text: `export ${helper}` }
    expect(offenders([shared, { file: 'y.spec.ts', text: `import { openBoard } from './board-helpers'\n${visits}` }])).toHaveLength(1)
    // Full screen, then a reload; the toggle clicked again leaves it.
    const full = "test('a reload', async ({ page }) => {\n  await panel.locator('.session-panel-expand').click()\n  await page.reload()\n})"
    expect(offenders([{ file: 'x.spec.ts', text: full }])).toHaveLength(1)
    expect(offenders([{ file: 'x.spec.ts', text: full.replace('  await page.reload', "  await panel.locator('.session-panel-expand').click()\n  await page.reload") }])).toEqual([])
    // A second window of the context gets the kept view too; leaving it once that window loaded counts.
    const windowed = spec.replace('  await openBoard(page)\n})', '  await openBoard(await page.context().newPage())\n})')
    expect(offenders([{ file: 'x.spec.ts', text: windowed }])).toHaveLength(1)
    const leftAfter = windowed.replace("  await panel.getByTestId('session-board-chip')", "  await leaveFullscreen(page)\n  await panel.getByTestId('session-board-chip')")
    expect(offenders([{ file: 'x.spec.ts', text: leftAfter }])).toEqual([])
    // A draft's folder chip opens no split view; a pane seen closed is not open.
    expect(offenders([{ file: 'x.spec.ts', text: "test('a draft', async ({ page }) => {\n  await panel.locator('.draft-composer-bar .session-action-chip').first().click()\n  await page.reload()\n})" }])).toEqual([])
    expect(offenders([{ file: 'x.spec.ts', text: "test('closed', async ({ page }) => {\n  await expect(page.getByTestId('task-board-pane')).toHaveCount(0)\n  await page.reload()\n})" }])).toEqual([])
  })
})

describe('a selection a spec makes by script', () => {
  // addRange() moves no focus. A panel that just opened may have put focus in its composer, and
  // the selected-word echo stays off while the user is in a field (web/src/utils/selection-echo.ts),
  // so a test that selected by script and read the echo failed whenever the composer had focus
  // first (page-find, CI 2026-11-02: -41 painted, four runs). A user's selection starts with a
  // press into the text: the test presses (a click) or blurs the field before it selects.
  const MOVES_FOCUS = /\.click\(|clickVisibleAnswer\(|\.blur\(\)|mouse\.down\(/
  const offendersOf = (file: string, text: string): string[] => text.split(/\n(?=\s*test\()/)
    .filter((body) => body.includes('addRange(') && !MOVES_FOCUS.test(body.slice(0, body.indexOf('addRange('))))
    .map((body) => `${file}: ${body.trim().split('\n')[0]!.slice(0, 90)}`)

  it('every test that selects by script moves focus into the page first', () => {
    const selecting = sources.filter(({ text }) => text.includes('addRange('))
    expect(selecting.map(({ file }) => file)).toContain('page-find-cases.ts')
    expect(selecting.flatMap(({ file, text }) => offendersOf(file, text))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = [
      "  test('selecting a word', async ({ page }) => {",
      '    await openSession(page);',
      '    await target.evaluate(() => { getSelection()!.addRange(r) });',
      '  });',
    ].join('\n')
    expect(offendersOf('x.ts', spec)).toHaveLength(1)
    expect(offendersOf('x.ts', spec.replace('await openSession(page);', 'await openSession(page);\n    await clickVisibleAnswer(page);'))).toEqual([])
  })
})

describe('a click on the timeline\'s Load earlier turns button', () => {
  // The button sits above the first rendered row and the timeline opens parked at its bottom,
  // which it holds against a scroll with no input: Playwright's own scroll before a click is
  // undone, so a bare click() waits out the test while the button stays outside the scrollport
  // (2026-11-02, CI: page-find's WebKit case, 12 runs; reproduced on 3 CPUs, 8 of 8). A spec
  // wheels up to it first, as a reader does, or clicks it through the DOM.
  const BUTTON = /Load earlier turns|session-show-earlier-btn/
  const SCROLLS = /\.wheel\(|\bwheel\(|ToTop\(|wheelUntilInView\(|scrollToTop\(/
  const DOM_CLICK = /evaluate\(\(el\) => \(el as HTMLElement\)\.click\(\)\)/

  const offendersOf = (file: string, text: string): string[] => {
    const lines = text.split('\n')
    // Whether the name holds a locator of the button, by its latest assignment above the click
    // (a helper that scrolls before it returns the locator, like whale-history's
    // loadEarlierBtn, names no button in that line and is left alone).
    const isButton = (name: string, at: number): boolean => {
      for (let j = at - 1; j >= 0; j--) {
        const m = new RegExp(`\\b(?:const|let)\\s+${name}\\s*=\\s*(.*)$`).exec(lines[j]!)
        if (m) return BUTTON.test(m[1]!)
      }
      return false
    }
    const out: string[] = []
    lines.forEach((line, i) => {
      const t = line.trim()
      if (t.startsWith('//') || t.startsWith('*') || !/\.click\(/.test(line) || DOM_CLICK.test(line)) return
      const receiver = /(\w+)(?:\.first\(\)|\.last\(\))?\.click\(/.exec(line)?.[1]
      if (!BUTTON.test(line) && !(receiver && isButton(receiver, i))) return
      if (lines.slice(Math.max(0, i - 12), i).some((l) => SCROLLS.test(l))) return
      out.push(`${file}:${i + 1}: ${t}`)
    })
    return out
  }

  it('every one wheels up to it first', () => {
    const clickers = sources.filter(({ text }) => BUTTON.test(text) && /\.click\(/.test(text)).map(({ file }) => file)
    expect(clickers).toEqual(expect.arrayContaining(['page-find-cases.ts', 'show-earlier-scroll-anchor.spec.ts']))
    expect(sources.flatMap(({ file, text }) => offendersOf(file, text))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const bare = [
      "    const loadEarlier = page.locator(historySelector).getByText('Load earlier turns').first();",
      '    await expect(loadEarlier).toBeVisible({ timeout: 10_000 });',
      '    await loadEarlier.click();',
    ].join('\n')
    expect(offendersOf('x.ts', bare)).toHaveLength(1)
    expect(offendersOf('x.ts', bare.replace('    await loadEarlier.click();', '    await readerScrollToTop(page);\n    await loadEarlier.click();'))).toEqual([])
  })
})

describe('a spec that waits for animations to finish', () => {
  // An animation's `finished` rejects with AbortError when the animation is cancelled (a menu
  // that re-renders replaces its entrance), and Promise.all over it then fails the spec on a
  // cancel that means the animation is over (2026-11-02, CI: session-background-placement,
  // "AbortError: The user aborted a request", reproduced locally). Every wait catches it.
  const UNCAUGHT = /\.finished(?!\s*\.catch\()(?!\s*\(\))/

  const offendersOf = (file: string, text: string): string[] => text.split('\n')
    .map((line, i) => ({ line, i }))
    .filter(({ line }) => /getAnimations\(|\ba\.finished\b|\banim\.finished\b/.test(line) && UNCAUGHT.test(line))
    .map(({ line, i }) => `${file}:${i + 1}: ${line.trim()}`)

  it('every one catches a cancelled animation', () => {
    expect(sources.filter(({ text }) => /getAnimations\(/.test(text)).length).toBeGreaterThan(10)
    expect(sources.flatMap(({ file, text }) => offendersOf(file, text))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(offendersOf('x.ts', '    await menu.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished)));')).toHaveLength(1)
    expect(offendersOf('x.ts', '    await menu.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished.catch(() => undefined))));')).toEqual([])
    // A Playwright Response's finished() is another thing.
    expect(offendersOf('x.ts', '    await (await response).finished()')).toEqual([])
  })
})

describe('the phone drawer on the shared fixture', () => {
  // A phone opens Home on the chat spot when the synced prefs say it is open: a layer with
  // Back where Menu was. The shared fixture's ui-prefs hold what the last spec wrote, so a
  // spec that opened the chat left every later phone spec with no Menu to tap (2026-11-04:
  // devices-ways-and-qr's two phone tests on CI, both attempts). A spec that taps Menu on the
  // shared fixture keeps its prefs to itself (isolateUiPrefs, isolateUiPrefsContext) or sets
  // the chat spot itself. Specs with their own config run on their own fixture.
  const own = new Set(fs.readdirSync(DIR).filter((f) => f.endsWith('.config.ts'))
    .flatMap((f) => testMatchNames(fs.readFileSync(path.join(DIR, f), 'utf8'))))
  const tapsMenu = /name: ['"]Menu['"]/
  const keepsPrefs = /isolateUiPrefs(Context)?\(|open-walnut-home-chat-visible/

  it('every spec that taps Menu keeps its prefs to itself', () => {
    const offenders = sources
      .filter(({ file }) => file.endsWith('.spec.ts') && !own.has(file))
      .filter(({ text }) => tapsMenu.test(text) && !keepsPrefs.test(text))
      .map(({ file }) => file)
    expect(offenders).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(tapsMenu.test("await page.getByRole('button', { name: 'Menu', exact: true }).click()")).toBe(true)
    expect(keepsPrefs.test('await isolateUiPrefs(page)')).toBe(true)
    expect(own.size).toBeGreaterThan(0)
  })
})

describe('the sidebar on the shared fixture', () => {
  // The sidebar's open or shut state is a synced layout pref (open-walnut-sidebar-collapsed),
  // so a spec that opens it leaves every later browser on the shared fixture with an open
  // sidebar: 2026-11-06, approvals and the Passwords specs opened it to reach a page, and
  // notice-full-text then laid its corner toast out beside an open sidebar, 46 px narrower,
  // and read a title cut sideways. 2026-12-19 (CI run 50467694318), permissions-session-access opened
  // it and sheet-width-edges' 1200px window booted beside it: its drag had no room to narrow and its
  // 240px slide moved nothing. A spec that opens or shuts the sidebar keeps its prefs to
  // itself (isolateUiPrefs, isolateUiPrefsContext, isolatePrefs, or its own ui-prefs route),
  // directly or through a helper it imports. Specs with their own config run on their own
  // fixture, and so does a spec that starts its own mail fixture server (MailFixtureServer: its
  // own data, port and origin, so its prefs never reach the shared one), and so does one on the
  // Apps page's own fixture (useAppsFixture: a throwaway copy per file). The specs below did it
  // before this check: the list only shrinks.
  const ownServer = /new MailFixtureServer\(|useAppsFixture\(/
  const own = new Set([
    ...fs.readdirSync(DIR).filter((f) => f.endsWith('.config.ts')).flatMap((f) => testMatchNames(fs.readFileSync(path.join(DIR, f), 'utf8'))),
    ...fs.readdirSync(DIR).filter((f) => f.endsWith('.spec.ts') && ownServer.test(fs.readFileSync(path.join(DIR, f), 'utf8'))),
  ])
  // The sidebar's own button, found by its class or its name.
  const button = /locator\(['"]\.sidebar-collapse-btn['"]\)|name: ['"](?:Expand|Collapse) sidebar['"]/
  /** Clicks that button (on the line that finds it, or through the name it is kept in), or stores the pref. */
  const togglesIn = (text: string): boolean => /setItem\(['"]open-walnut-sidebar-collapsed/.test(text) || text.split('\n').some((line) => {
    if (!button.test(line)) return false
    if (/\.click\(/.test(line)) return true
    const kept = /const (\w+) = /.exec(line)?.[1]
    return !!kept && new RegExp(String.raw`\b${kept}\.click\(`).test(text)
  })
  const toggles = { test: togglesIn }
  const keepsPrefs = /isolateUiPrefs(Context)?\(|isolatePrefs\(|\*\*\/api\/ui-prefs/
  const helpers = sources.filter(({ file }) => !file.endsWith('.spec.ts'))
  // Which helpers match is worked out once per test, as one pattern of their import paths: run per
  // spec, it was every helper read again for every spec (2026-12-19: 16.4 s on a land, timed out).
  const importPattern = new Map<{ test: (t: string) => boolean }, RegExp | null>()
  const imports = (text: string, test: { test: (t: string) => boolean }) => {
    if (!importPattern.has(test)) {
      const names = helpers.filter(({ text: h }) => test.test(h)).map(({ file }) => file.replace(/\.ts$/, '').replace(/[.]/g, '\\.'))
      importPattern.set(test, names.length ? new RegExp(String.raw`from ['"]\./(?:${names.join('|')})['"]`) : null)
    }
    return importPattern.get(test)?.test(text) ?? false
  }
  // Read once: each pass over every spec and helper costs seconds (the quick tier allows 15 s a test).
  let offenders: string[] | null = null
  const offendersNow = () => offenders ??= sources
    .filter(({ file }) => file.endsWith('.spec.ts') && !own.has(file))
    .filter(({ text }) => (toggles.test(text) || imports(text, toggles)) && !keepsPrefs.test(text) && !imports(text, keepsPrefs))
    .map(({ file }) => file)
    .sort()
  const BEFORE = [
    'companion-keep.spec.ts', 'create-plugin-page.spec.ts',
    'engine-settings-popover-fixes.spec.ts', 'engine-settings-popover-groups.spec.ts',
    'engine-settings-popover-r2.spec.ts', 'engine-settings-popover-r2.webkit.spec.ts',
    'engine-settings-popover-r3-rows.spec.ts', 'engine-settings-popover-scope.spec.ts',
    'engine-settings-popover.webkit.spec.ts', 'engine-settings-project-scope.spec.ts',
    'keep-awake-settings.spec.ts', 'mail-app-design.spec.ts', 'mail-app-filter.spec.ts',
    'mail-app-folder-fetch.spec.ts', 'mail-app-gate.spec.ts', 'mail-app-read.spec.ts',
    'mail-app-sidebar.spec.ts', 'mail-app-sidebar.webkit.spec.ts', 'mail-app-unified.spec.ts',
    'mail-app-unified.webkit.spec.ts', 'mail-app-write.spec.ts', 'mail-context-independent.spec.ts',
    'mail-grouping-bulk.spec.ts', 'mail-grouping-learn.spec.ts', 'mail-grouping-learn.webkit.spec.ts',
    'mail-grouping-live.spec.ts', 'mail-grouping-narrow.webkit.spec.ts', 'mail-grouping-panes-filter.spec.ts',
    'mail-grouping-rules-settings.spec.ts', 'mail-grouping-two-sections.spec.ts',
    'mail-grouping-unsub.spec.ts', 'mail-grouping.spec.ts', 'mail-grouping.webkit.spec.ts',
    'phone-mail-groups.spec.ts', 'plugin-app-visibility.spec.ts',
    'plugin-apps.spec.ts', 'plugin-config-card-layout.spec.ts', 'plugin-connection.spec.ts',
    'plugin-hot-reload.spec.ts', 'plugin-install-link.spec.ts', 'plugin-mcp-servers.spec.ts',
    'plugin-secret-form.spec.ts', 'plugin-store.spec.ts', 'plugin-update-layout.spec.ts',
    'plugin-update-round3.spec.ts', 'settings-claude-code-import.spec.ts', 'settings-default-engine.spec.ts',
    'settings-default-engine.webkit.spec.ts', 'settings-layout.spec.ts', 'settings-panes.spec.ts',
    'settings-triage.spec.ts', 'sidebar-declutter.spec.ts', 'sidebar-status-items.spec.ts',
  ]

  it('no new spec opens or shuts it without keeping its prefs to itself', () => {
    expect(offendersNow().filter((f) => !BEFORE.includes(f))).toEqual([])
  })

  it('a spec that keeps its prefs now leaves the list', () => {
    const now = new Set(offendersNow())
    expect(BEFORE.filter((f) => !now.has(f) && sources.some(({ file }) => file === f))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(toggles.test("if ((await page.locator('.sidebar.collapsed').count()) > 0) await page.locator('.sidebar-collapse-btn').click()")).toBe(true)
    expect(toggles.test("await page.getByRole('button', { name: 'Expand sidebar' }).click()")).toBe(true)
    expect(toggles.test("await expect(page.locator('.sidebar-collapse-btn')).toBeVisible()")).toBe(false)
    expect(keepsPrefs.test('test.beforeEach(async ({ context }) => { await isolateUiPrefsContext(context) })')).toBe(true)
    // The specs that opened it on 2026-11-06 keep their prefs now.
    for (const f of ['approvals.spec.ts', 'vault-live.spec.ts', 'passwords.spec.ts', 'passwords-hint.spec.ts', 'passwords-unlock-holds.spec.ts']) {
      expect(offendersNow(), f).not.toContain(f)
    }
  })
})

describe('a spec deleting a task it made', () => {
  // DELETE /api/tasks/:id refuses a task that still holds a session (409), and a cleanup
  // that ignores the answer leaves the task on the ONE fixture every spec shares. On
  // 2026-11-04 org-side-panel's "Side question" task (its session waiting on a question)
  // outlived its afterAll and was the only row in view of phone-home C18 at 390x844,
  // which then failed in CI twice in a row. `?force=true` stops the sessions and deletes.
  const UNFORCED = /\.delete\(`\/api\/tasks\/\$\{[^}`]+\}(?:\?(?!force=true)[^`]*)?`/

  it('every one passes force=true', () => {
    const offenders: string[] = []
    for (const { file, text } of sources) {
      text.split('\n').forEach((line, i) => {
        if (UNFORCED.test(line)) offenders.push(`${file}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(UNFORCED.test('    const res = await request.delete(`/api/tasks/${id}`)')).toBe(true)
    expect(UNFORCED.test('    await request.delete(`/api/tasks/${id}?force=true`)')).toBe(false)
    expect(UNFORCED.test('    await request.delete(`/api/tasks/folders/${gid}`)')).toBe(false)
    expect(UNFORCED.test('    await request.delete(`/api/tasks/${id}/notes/${n}`)')).toBe(false)
    expect(UNFORCED.test('    await request.delete(`/api/tasks/${id}?quiet=1`)')).toBe(true)
  })
})

describe('a wait for a quick-parse answer', () => {
  // The draft aborts a parse a newer one replaces, and a request aborted after its
  // answer arrived never finishes: waiting on `finished()` of the first parse that
  // answered waited out the 180 s test timeout (2026-11-04, draft-session-seeds twice
  // on CI). armParse (draft-outcome-helpers.ts) waits for a parse request that finished.
  const PARSE = /\/api\/tasks\/quick-parse/
  const WAITS_ON_FINISHED = /\.finished\(\)/

  it('no spec waits on finished() of a parse response', () => {
    const offenders = sources
      .filter(({ text }) => PARSE.test(text) && WAITS_ON_FINISHED.test(text))
      .map(({ file }) => file)
    expect(offenders).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const text = "const r = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/tasks/quick-parse')\nawait (await r).finished()"
    expect(PARSE.test(text) && WAITS_ON_FINISHED.test(text)).toBe(true)
  })
})

describe('a pending inbox email action ends when its spec says so', () => {
  // The inbox fixture's mail provider used to sleep 800 ms for a `delay-` email, and two specs
  // counted on that window: a second client had to click before the first read finished. On a
  // loaded CI runner the click came later (2026-11-04: human-inbox-items-concurrency and
  // reviewed-recovery failed both tries), so the provider now holds a `hold-` email until the spec
  // calls releaseHeldMail, and the specs order every step themselves.
  const fixture = sources.find(({ file }) => file === 'inbox-items-fixture.ts')!.text
  const timedDelay = /mailItem\([^)\n]*['"`]delay/

  it('the fixture provider holds an email and never sleeps for one', () => {
    expect(fixture).toContain("includes('hold-')")
    // Its one timer is the release poll.
    expect(fixture.match(/setTimeout\(/g)).toHaveLength(1)
    expect(fixture).not.toMatch(/includes\(['"]delay/)
  })

  it('no spec asks for a timed provider delay, and every held email is released', () => {
    const delayed = sources.filter(({ text }) => timedDelay.test(text)).map(({ file }) => file)
    const unreleased = sources.filter(({ text }) => /mailItem\([^)\n]*['"`]hold-/.test(text) && !text.includes('releaseHeldMail('))
      .map(({ file }) => file)
    expect({ delayed, unreleased }).toEqual({ delayed: [], unreleased: [] })
  })

  it('catches the shape it was written for', () => {
    expect(timedDelay.test("const first = mailItem('alias-first', 'delay-');")).toBe(true)
    expect(timedDelay.test("const first = mailItem('alias-first', 'hold-');")).toBe(false)
  })
})

describe('the session panel Changed chip', () => {
  // The Changed chip once carried the count its tab lists ("Changed" then "3"), so three specs
  // that found it by the exact name "Changed" timed out on CI (2026-11-04: fullscreen-is-the-tab,
  // session-scroll-boundary, session-popout-interactive). The count is gone (2026-11-05), but a
  // spec still finds the chip by its test id, `session-changed-chip`, so a word added beside it
  // never breaks them again; a substring name (`name: 'Changed'` without exact) still matches.
  const panelSource = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/sessions/SessionPanel.tsx'), 'utf8')
  const EXACT_NAME = /name:\s*(?:['"`]Changed['"`]\s*,\s*exact:\s*true|\/\^Changed\$\/)/
  // A list of tab names with Changed in it, each looked up by an exact name.
  const LOOPED = /\[[^\]\n]*['"`]Changed['"`][^\]\n]*\][\s\S]{0,400}?\{\s*name(?:\s*:\s*\w+)?\s*,\s*exact:\s*true\s*\}/
  const offendersOf = (text: string): string[] => {
    const out: string[] = []
    text.split('\n').forEach((line, i) => { if (EXACT_NAME.test(line)) out.push(`${i + 1}: ${line.trim()}`) })
    const looped = LOOPED.exec(text)
    if (looped) out.push(`loop: ${looped[0].split('\n')[0]!.trim()}`)
    return out
  }

  it('no count badge on Changed anywhere it is drawn: the header chip, "...", its menu, the phone', () => {
    // Until 2026-11-05 the chip showed a count ("611"); it must show none. Every place that drew the
    // count used the one badge class; a new place drawing it, or a count read into one of
    // the session header's files, fails here.
    expect(panelSource).toContain('data-testid="session-changed-chip"')
    const webRoot = path.resolve(__dirname, '../../web/src')
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
      .flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : /\.(tsx?|css)$/.test(e.name) ? [path.join(dir, e.name)] : [])
    const badge = walk(webRoot).filter((f) => fs.readFileSync(f, 'utf8').includes('session-chip-count'))
      .map((f) => path.relative(webRoot, f))
    const header = ['SessionPanel.tsx', 'SessionHeaderMore.tsx', 'PhoneSessionHeaderRows.tsx', 'SessionMenuOpen.tsx']
      .filter((f) => /compactCount|changedFiles/.test(fs.readFileSync(path.join(webRoot, 'components/sessions', f), 'utf8')))
    expect({ badge, header }).toEqual({ badge: [], header: [] })
  })

  it('no spec finds the chip by the exact name "Changed"', () => {
    expect(sources.flatMap(({ file, text }) => offendersOf(text).map((o) => `${file}:${o}`))).toEqual([])
  })

  it('catches the shapes it was written for', () => {
    expect(offendersOf("await panel.getByRole('button', { name: 'Changed', exact: true }).click()")).toHaveLength(1)
    expect(offendersOf("for (const tab of ['Files', 'Changed'] as const) {\n  await panel.getByRole('button', { name: tab, exact: true }).click()")).toHaveLength(1)
    expect(offendersOf("for (const name of ['Changed', 'Files']) {\n  const button = panel.getByRole('button', { name, exact: true })")).toHaveLength(1)
    expect(offendersOf("await panel.getByRole('button', { name: 'Changed' }).click()")).toEqual([])
    expect(offendersOf("await panel.getByTestId('session-changed-chip').click()")).toEqual([])
  })
})

describe('a test ends its fakes', () => {
  // A spec that drops its routes in afterEach leaves the page open a moment with nothing in front
  // of the server, and a write it still sends lands on the fixture the whole shard shares: a
  // Settings save reads before it writes, so a switch clicked as a test ends sent its PUT after
  // `unrouteAll` (2026-11-04: a fake-backed test turned the fixture's permission prompts off, and
  // C77 on the same server found the switch it needs disabled). dropFakes (route-teardown.ts)
  // drops the fakes and answers every later write itself.
  const AFTER_EACH = /test\.afterEach\(/g
  const offendersOf = (text: string): number => {
    let n = 0
    for (const m of text.matchAll(AFTER_EACH)) {
      const body = text.slice(m.index!, m.index! + 600)
      const end = /\n\s*\}\)|\}\) \}\)/.exec(body)
      if (/\.unrouteAll\(/.test(end ? body.slice(0, end.index + end[0].length) : body)) n++
    }
    return n
  }

  it('no afterEach drops the routes itself', () => {
    expect(sources.filter(({ file, text }) => file !== 'route-teardown.ts' && offendersOf(text) > 0).map(({ file }) => file)).toEqual([])
    expect(sources.find(({ file }) => file === 'route-teardown.ts')!.text).toContain("route.fulfill({ json: { ok: true } })")
  })

  it('catches the shape it was written for', () => {
    expect(offendersOf("test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: 'ignoreErrors' }) })")).toBe(1)
    expect(offendersOf("test.afterEach(async ({ page }) => {\n  await page.unrouteAll({ behavior: 'wait' })\n})")).toBe(1)
    expect(offendersOf('test.afterEach(async ({ page }) => { await dropFakes(page) })')).toBe(0)
  })
})

describe('a test that opens a threads fixture session', () => {
  // A test that only reads a fixture session is still using it, and the file-level rule above let
  // one through: session-threads-send's draft test opened the dense session with no reset (its
  // other tests reset their own session), so it held no lease while two tests on other workers
  // asked and reset questions there, and the page it asked for never came (2026-11-04, CI, both
  // tries). Every test that opens a session some spec resets resets it too: in its own body, in a
  // beforeEach or beforeAll of its file, or through a helper of its file that does.
  const RESET_OF = /resetThreadsFixture\([^,]+,\s*(\w+)/g
  const OPEN_OF = /openThreadsSession\(\s*page\s*,\s*(\w+)/g
  const namesOf = (re: RegExp, text: string) => new Set([...text.matchAll(re)].map((m) => m[1]!))
  const offendersOf = (text: string, shared: Set<string>): string[] => {
    const helpers = new Map<string, Set<string>>()
    for (const m of text.matchAll(/async function (\w+)\([^)]*\)[^{]*\{([\s\S]*?)\n\}/g)) {
      const names = namesOf(RESET_OF, m[2]!)
      if (names.size) helpers.set(m[1]!, names)
    }
    const resets = (seg: string): Set<string> => {
      const out = namesOf(RESET_OF, seg)
      for (const [name, names] of helpers) if (new RegExp(`\\b${name}\\(`).test(seg)) names.forEach((n) => out.add(n))
      return out
    }
    const hooks = new Set<string>()
    for (const m of text.matchAll(/test\.before(?:Each|All)\(/g)) resets(text.slice(m.index!, m.index! + 400)).forEach((n) => hooks.add(n))
    const out: string[] = []
    for (const body of `\n${text}`.split(/\n\s*test\((?=['"`])/).slice(1)) {
      const done = resets(body)
      const missing = [...namesOf(OPEN_OF, body)].filter((n) => shared.has(n) && !done.has(n) && !hooks.has(n))
      if (missing.length) out.push(`${body.split('\n')[0]!.slice(0, 70)}: ${missing.join(', ')}`)
    }
    return out
  }
  const specs = sources.filter(({ file }) => file.endsWith('.spec.ts'))
  const shared = new Set(specs.flatMap(({ text }) => [...namesOf(RESET_OF, text)]))

  it('every test that opens a session some spec resets resets it first', () => {
    expect(shared).toContain('DENSE_SESSION')
    expect(specs.flatMap(({ file, text }) => offendersOf(text, shared).map((o) => `${file}: ${o}`))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const one = new Set(['DENSE_SESSION'])
    const reader = "test('reads', async ({ page }) => {\n  const panel = await openThreadsSession(page, DENSE_SESSION, DENSE_TASK)\n})"
    expect(offendersOf(reader, one)).toHaveLength(1)
    expect(offendersOf(reader.replace('{\n', '{\n  await resetThreadsFixture(request, DENSE_SESSION)\n'), one)).toEqual([])
    const viaHelper = "async function resetDense(request) {\n  await resetThreadsFixture(request, DENSE_SESSION)\n}\ntest.beforeEach(async ({ request }) => { await resetDense(request) })\n" + reader
    expect(offendersOf(viaHelper, one)).toEqual([])
  })
})

describe('the shared fixture vault is opened through one helper', () => {
  // Specs that share one fixture server unlock its vault at the same moment, and the server
  // checks one master password at a time: the second is `429 unlock_busy` with a `waitMs`, and
  // a setup that lost the race is `409 vault_exists` (2026-11-05: extension-agent failed on CI
  // with unlock_busy; each spec had its own helper, most without a retry). Every route that
  // checks the master password (vault-v1.ts handlers that run under `attempt`) is busy the
  // same way, so the class is read from the routes, not listed: vault-session-helper.ts waits
  // those answers out, and a spec reaches those routes only through it. A spec may still watch
  // the unlock UI's own requests (waitForResponse, route).
  const HELPER = 'vault-session-helper.ts'
  // vault-notes-v1.ts too: the locked notes key's restore checks a master password the same way.
  const routesSrc = ['vault-v1.ts', 'vault-notes-v1.ts'].map((f) => fs.readFileSync(path.resolve(__dirname, '../../src/web/routes', f), 'utf8')).join('\n')
  const checkedRoutes = (src: string): string[] => src.split(/\n(?=vault(?:Notes)?V1Router\.)/)
    .map((part) => ({ m: /^vault(?:Notes)?V1Router\.(?:post|put|patch|delete)\('([^']+)'/.exec(part), part }))
    .filter(({ m, part }) => m && /\battempt\(/.test(part))
    .map(({ m }) => m![1]!)
  const CHECKED = checkedRoutes(routesSrc)
  const routeRe = new RegExp(`(?:${CHECKED.map((r) => r.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')})\\b`)
  const WATCHES = /waitForResponse|waitForRequest|\.route\(|\.url\(\)/
  const offendersOf = (text: string, re = routeRe): string[] => text.split('\n').flatMap((line, i) => {
    const t = line.trim()
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return []
    if (/\bvaultCheckedRequest\(/.test(line)) return []
    return re.test(line) && !WATCHES.test(line) ? [`${i + 1}: ${t.slice(0, 110)}`] : []
  })

  it('reads the password-checked routes from vault-v1.ts', () => {
    expect(CHECKED).toEqual(expect.arrayContaining(['/vault/setup', '/vault/unlock', '/vault/hint', '/vault/notes/restore-key']))
    expect(CHECKED).not.toContain('/vault/items')
    expect(CHECKED).not.toContain('/vault/lock')
  })

  it('no spec sends a password-checked vault request but through the helper', () => {
    const helper = sources.find(({ file }) => file === HELPER)
    expect(helper, `${HELPER} exists`).toBeTruthy()
    expect(helper!.text).toMatch(/export async function vaultSession\(/)
    expect(helper!.text).toMatch(/export async function vaultCheckedRequest\(/)
    // The specs that need a vault session use it (a rename that drops it shows here).
    const users = sources.filter(({ text }) => text.includes(`from './${HELPER.replace(/\.ts$/, '')}'`)).map(({ file }) => file)
    expect(users.length).toBeGreaterThanOrEqual(13)
    expect(sources.filter(({ file }) => file !== HELPER).flatMap(({ file, text }) => offendersOf(text).map((o) => `${file}:${o}`))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const direct = [
      'async function session(page: Page): Promise<string> {',
      '  const r = st.setUp',
      '    ? await page.request.post(`${base}/api/v1/vault/unlock`, { data: { password: MASTER, kdfSalt: st.kdf?.salt } })',
      '    : await page.request.post(`${base}/api/v1/vault/setup`, { data: { password: MASTER } })',
      '}',
    ].join('\n')
    expect(offendersOf(direct)).toHaveLength(2)
    expect(offendersOf('const U = `${base}/api/v1/vault/unlock`\nawait page.request.post(U, { data })')).toHaveLength(1)
    expect(offendersOf("await page.evaluate(() => fetch('/api/v1/vault/setup', { method: 'POST' }))")).toHaveLength(1)
    expect(offendersOf("const r = await p.request.put(`${base}/api/v1/vault/hint`, { data: { hint, password: MASTER } })")).toHaveLength(1)
    // A route vault-v1.ts gains under `attempt` joins the class by itself.
    const more = checkedRoutes("vaultV1Router.post('/vault/new-check', async (req, res) => {\n  const r = await attempt(res, work)\n})\nvaultV1Router.post('/vault/plain', async () => {})\n")
    expect(more).toEqual(['/vault/new-check'])
    // Through the helper, watching the UI's own unlock, a comment, other routes: fine.
    expect(offendersOf("const r = await vaultCheckedRequest(p, 'put', `${base}/api/v1/vault/hint`, { data })")).toEqual([])
    expect(offendersOf("const done = page.waitForResponse((r) => r.url().includes('/api/v1/vault/unlock'))")).toEqual([])
    expect(offendersOf('// POST /api/v1/vault/unlock answers 429 while another check runs')).toEqual([])
    expect(offendersOf('await page.request.post(`${base}/api/v1/browser/extension/setup`)')).toEqual([])
    expect(offendersOf('await page.request.get(`${base}/api/v1/vault/passwords`)')).toEqual([])
    expect(offendersOf('return vaultSession(page, base, { password: MASTER })')).toEqual([])
  })
})

describe('the quick bar switch', () => {
  // The fixture server has one config for every worker. quick-bar.spec.ts turned the server's
  // quick_bar switch on, and the rail's magnifier came up under corner-stack-room's walk of the
  // rail in another worker: the walk clicked it and the bar's scrim hid a notice's close button
  // (2026-11-20). A spec pins the switch in its own page (pinFlag in quick-bar-helpers.ts) and
  // writes the server's config only to say it changed, with nothing in it.
  const configWrite = /\.put\(\s*['"`]\/api\/config['"`]\s*(?:,\s*([^\n]*))?/g
  const writesOf = (text: string) => [...text.matchAll(configWrite)].map((m) => (m[1] ?? '').trim())

  it('no browser source that names the switch writes it to the server', () => {
    const readers = sources.filter(({ text }) => text.includes('quick_bar'))
    expect(readers.map(({ file }) => file)).toEqual(expect.arrayContaining(['quick-bar-helpers.ts']))
    const offenders = readers.flatMap(({ file, text }) => writesOf(text)
      .filter((args) => !/^\{\s*data:\s*\{\s*\}\s*\}\s*\)/.test(args)).map((args) => `${file}: put('/api/config', ${args}`))
    expect(offenders).toEqual([])
  })

  it('catches a write of the switch and accepts the empty announce', () => {
    expect(writesOf("await request.put('/api/config', { data: { experimental: { ...before, quick_bar: on } } })")).toEqual(['{ data: { experimental: { ...before, quick_bar: on } } })'])
    expect(writesOf("const res = await request.put('/api/config', { data: {} })")).toEqual(['{ data: {} })'])
  })
})

describe('a reply kept on its way by a long turn', () => {
  // threads-pop-up kept the task busy with a mock turn on a clock (`snapshot-long-turn:25000`, up
  // to 45 s) while it read that his reply had not been read yet. On a loaded machine the turn ended
  // first, the task read his words and the card left mid-check (2026-11-25, CI run 45635409311 and
  // twice here at load 65). A test that reads "not read yet" ends the turn itself: the mode's
  // ` until:<file>` (tests/providers/mock-claude.mjs), as busyUntilEnded does.
  const CLOCKED = /snapshot-long-turn:\d+(?![^'"`\n]*\suntil:)/
  const READS_UNREAD = /has not read it yet|\.not\.toBe\('delivered'\)/
  const offendersOf = (text: string): string[] => text.split(/\n(?=test\()/)
    .filter((body) => CLOCKED.test(body) && READS_UNREAD.test(body))
    .map((body) => body.split('\n')[0]!.slice(0, 90))

  it('no test reads an unread reply while a clock ends the turn that holds it', () => {
    const readers = sources.filter(({ text }) => READS_UNREAD.test(text))
    expect(readers.map(({ file }) => file)).toContain('threads-pop-up.spec.ts')
    expect(readers.flatMap(({ file, text }) => offendersOf(text).map((t) => `${file}: ${t}`))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = [
      "test('his reply stays', async ({ page, request }) => {",
      "  await request.post(url, { data: { text: 'snapshot-long-turn:25000' } })",
      "  await expect(sent).toHaveText(`Sent: ${name} has not read it yet.`)",
      '})',
    ].join('\n')
    expect(offendersOf(spec)).toHaveLength(1)
    expect(offendersOf(spec.replace("'snapshot-long-turn:25000'", '`snapshot-long-turn:300000 until:${gate}`'))).toEqual([])
  })
})

describe('a cut read once before the top has settled', () => {
  // thread-reply-entries read once whether the chat top's entries list ran over, then waited for
  // its fade mark (data-clipped). The top fits its room in the frame after a resize and marks its
  // cut blocks then (SessionActionStrip useTopRoom, TopThread useClippedWords): a read between saw
  // the old room's list run over, the new room hid it and dropped the mark, and the wait failed
  // (2026-12-05, red at 800 x 760 on a loaded host). Read the overflow and the mark together, in one
  // poll, once the top has settled.
  const onceThenMark = (text: string): number[] => {
    const lines = text.split('\n')
    return lines.flatMap((line, i) => (/\bif \(await [^\n]*\.evaluate\([^\n]*scrollHeight/.test(line)
      && lines.slice(i + 1, i + 4).some((one) => /data-clipped|top-thread-whole/.test(one)) ? [i + 1] : []))
  }

  it('no spec gates a wait for the fade mark on one overflow read', () => {
    expect(sources.flatMap(({ file, text }) => onceThenMark(text).map((line) => `${file}:${line}`))).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const spec = [
      '    if (await list.evaluate((l) => l.scrollHeight - l.clientHeight > 1)) {',
      "      await expect(list).toHaveAttribute('data-clipped', 'true')",
      '    }',
    ].join('\n')
    expect(onceThenMark(spec)).toEqual([1])
    expect(onceThenMark("    await expect.poll(async () => (words = await settledWords(top))).toMatch(/^(whole|faded|hidden)$/)")).toEqual([])
  })
})

describe('a word a spec takes from the source', () => {
  // A spec that reads a constant out of a source file with a pattern, and takes the match for
  // granted, throws while Playwright LOADS it once the constant is renamed or removed: then
  // `playwright test --list` fails and no browser spec of the run is listed, so CI loses the whole
  // tier, not one test (2026-12-08: task-threads-groups.spec.ts read a label constant a rename had
  // removed a day earlier; no land runs the list). Import the constant: a rename is then a type error.
  const takenForGranted = /\.(?:exec|match)\([^\n]*readFileSync\([^\n]*\)\s*!\s*\[|readFileSync\([^\n]*\)\s*\.match\([^\n]*\)\s*!\s*\[/

  it('no spec indexes a pattern match of a source file without checking it', () => {
    const offenders: string[] = []
    for (const { file, text } of sources) {
      text.split('\n').forEach((line, i) => {
        const t = line.trim()
        if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/**')) return
        if (takenForGranted.test(line)) offenders.push(`${file}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('catches the shape it was written for', () => {
    expect(takenForGranted.test("const WORD = /export const SHED_LABEL = '([^']+)'/.exec(fs.readFileSync('src/core/shed.ts', 'utf8'))![1]!")).toBe(true)
    expect(takenForGranted.test("const WORD = fs.readFileSync('src/core/shed.ts', 'utf8').match(/SHED_LABEL = '([^']+)'/)![1]")).toBe(true)
    expect(takenForGranted.test("import { SHED_LABEL } from '../../../src/core/shed'")).toBe(false)
    expect(takenForGranted.test("const found = /SHED_LABEL = '([^']+)'/.exec(fs.readFileSync('src/core/shed.ts', 'utf8'))")).toBe(false)
  })
})

describe('a Copy key read after its press', () => {
  // The shared Copy key (web/src/components/common/CopyButton.tsx) says "Copied" for a moment
  // after a press, and its accessible name says so too: a key given an aria-label would otherwise
  // hide the word from a screen reader. A locator bound to the resting name alone
  // (`getByRole('button', { name: 'Copy its code' })`) finds nothing while the key says "Copied",
  // then the idle key again, so `toHaveText('Copied')` reads "Copy" until it times out
  // (2026-12-14: plugin-update-layout and native-plugin, when the Apps page's hand-written Copy
  // became the shared key). Find the key by a test id, a class, or a name that also matches
  // "Copied" (`{ name: /Copy its code|Copied/ }`).
  const copiedCheck = /expect\(\s*([^\n]*?)\s*\)\.(?:toHaveText\(\s*['"`]Copied['"`]|toHaveAttribute\(\s*['"`]data-copied['"`])/
  const namedLocator = /getBy(?:Role\(\s*['"`]button['"`]\s*,\s*\{[^}]*?\bname:\s*|Label\(\s*)(['"`])((?:(?!\1).)*)\1/g

  /** A name given as words that the key no longer answers to once it says "Copied". */
  function restingNameOnly(locator: string): boolean {
    return [...locator.matchAll(namedLocator)].some((m) => !'copied'.includes(m[2]!.toLowerCase()))
  }

  function offendersIn(text: string): number[] {
    const lines = text.split('\n')
    const out: number[] = []
    lines.forEach((line, i) => {
      const m = copiedCheck.exec(line)
      if (!m) return
      let locator = m[1]!
      // A variable: its declaration, the nearest one above (three lines of it are enough).
      if (/^[A-Za-z_$][\w$]*$/.test(locator)) {
        const declared = new RegExp(`\\b(?:const|let)\\s+${locator.replace(/\$/g, '\\$')}\\s*=`)
        for (let j = i - 1; j >= 0; j--) {
          if (declared.test(lines[j]!)) { locator = lines.slice(j, j + 3).join('\n'); break }
        }
      }
      if (restingNameOnly(locator)) out.push(i + 1)
    })
    return out
  }

  it('no spec asks a Copy key found by its resting name for "Copied"', () => {
    const offenders = sources.flatMap(({ file, text }) => offendersIn(text).map((n) => `${file}:${n}`))
    expect(offenders).toEqual([])
  })

  it('catches the shape it was written for', () => {
    const bad = [
      "const copy = row.getByRole('button', { name: 'Copy its code' })",
      'await copy.click()',
      "await expect(copy).toHaveText('Copied')",
    ].join('\n')
    expect(offendersIn(bad)).toEqual([3])
    expect(offendersIn("await expect(row.getByLabel('Copy the path')).toHaveAttribute('data-copied', 'true')")).toEqual([1])
    expect(offendersIn(bad.replace("'Copy its code'", '/Copy its code|Copied/'))).toEqual([])
    expect(offendersIn(bad.replace("row.getByRole('button', { name: 'Copy its code' })", "row.getByTestId('fact-copy')"))).toEqual([])
    expect(offendersIn(bad.replace("row.getByRole('button', { name: 'Copy its code' })", "row.locator('.fact-copy')"))).toEqual([])
    // The key's words at the moment it is read are a name it answers to.
    expect(offendersIn("await expect(row.getByRole('button', { name: 'Copied' })).toHaveText('Copied')")).toEqual([])
  })
})

describe('a hook that boots a server of its own gives the boot its time', () => {
  /** The beforeAll hooks of `text` that start a mail fixture and leave the hook its default time. */
  const short = (text: string): number => [...text.matchAll(/\.beforeAll\(/g)].filter((m) => {
    let depth = 0
    let end = m.index! + m[0].length - 1
    for (; end < text.length; end++) {
      if (text[end] === '(') depth++
      else if (text[end] === ')' && --depth === 0) break
    }
    const hook = text.slice(m.index!, end)
    return /\bserver\.start\(|\bstartGroupsFixture\(/.test(hook) && !/\bsetTimeout\(/.test(hook)
  }).length

  it('every mail fixture boot sets its hook\'s time: a file-level test.setTimeout covers tests, never hooks', () => {
    const boots = sources.filter(({ text }) => /MailFixtureServer|startGroupsFixture/.test(text))
    expect(boots.length).toBeGreaterThan(30)
    expect(boots.filter(({ text }) => short(text) > 0).map(({ file }) => file)).toEqual([])
  })

  it('reads the shapes', () => {
    expect(short("test.setTimeout(240_000)\ntest.beforeAll(async () => { f = await server.start({ A: '1' }) })")).toBe(1)
    expect(short("test.beforeAll(async () => { test.setTimeout(300_000); f = await server.start() })")).toBe(0)
    expect(short("test.beforeAll(async () => { await mkdir(D) })\ntest('x', () => { setTimeout(() => {}, 1) })")).toBe(0)
  })
})
