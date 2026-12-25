/**
 * Browser specs share one fixture server, and spec files run in parallel workers. Two
 * classes of cross-spec interference reached CI on 2026-11-07:
 *
 * 1. A fixture task one spec writes (renames, completes, resets) was written by a second
 *    spec too: task-store-detail-popup-instant reused pw-task-store-sync, which
 *    task-store-same-browser-instant renames and completes mid-run, and opened on the other
 *    spec's title with its row Done. A fixture task a spec writes belongs to that spec alone;
 *    another spec makes its own task.
 * 2. A kanban spec read every worker's notices in the window's one corner: another team's
 *    seeded Bash prompts held the corner, the full-screen sheet moved past it, the board pane
 *    fell under 600px and the lane strip (wide mode only) was gone mid-test
 *    (board-kanban-controls C53). Every kanban spec keeps the corner to the board's own toasts
 *    (keepCornerToBoard), as the others already did.
 * 3. A Home side bar one spec opened stayed open for the specs after it (2026-11-18): the
 *    notes stress spec opened the Scratchpad, the page wrote it to the shared server's UI
 *    prefs, and every later page booted with it open over its session column's composer, so
 *    the drawing and Latest update specs timed out on the "+" button and the narrow header
 *    spec measured a squeezed "wide" column. Every file that opens a side bar (Agenda,
 *    Scratchpad, Routines) keeps it to its own page with isolateUiPrefs.
 *    The same leak came back through the files that set Home's row in localStorage, which
 *    the ui-prefs sync mirrors to the server just the same (2026-11-30 to 12-01, 4 of 8 CI
 *    runs): home-column-floors opened the Scratchpad, Quick question and a wider task panel
 *    that way, and selection-menu-one-layer, which sizes its window to its column, found its
 *    column pushed past the window's edge (the Comment box off screen, Tree Mode's left half
 *    under the task panel). Any write of Home's row counts: a side bar, Quick question open,
 *    the task panel's width (set or dragged), the columns and the taskbar.
 * 4. Two specs moved the server's one tunnel under each other's phones (2026-11-18):
 *    phone-settings turned the tunnel on again (a new address) and off while
 *    browser-access-tunnel's phones were open through it, so its removed-phone test reloaded
 *    into ERR_CONNECTION_REFUSED and phone-settings C75 timed out; each also took "the newest
 *    browser" as its own phone. Every file that drives the tunnel or signs a browser in does
 *    it through sign-in-state.ts, whose calls put it in the one-at-a-time sign-in group
 *    (one-at-a-time-specs.ts), and names its phone by its own sign-in.
 * 5. A page that shows a phone link hears every browser sign-in on the server (2026-11-19):
 *    browser-access-addresses served its own links and counted them, and a phone that
 *    browser-access-tunnel signed in beside it made its page ask for a third. Every file that
 *    serves its page's links does it with sign-in-state.ts's serveBrowserCodes, which puts it
 *    in the sign-in group too.
 * 6. A draft started on a fixture folder runs the engine the last start there used (the
 *    folder's launch memory, frequent-dirs lastLaunch), not Claude (2026-12-01): after
 *    notification-center-redesign's Codex start on projects/walnut, the narrow header spec's
 *    start answered with no session id, as an ACP start always does, and its panel was looked
 *    for as data-session-id="undefined" (CI, both twins, every attempt). Every file that reads
 *    the session id a draft start answers with names the draft's engine.
 * 7. A width one test dragged was the next test's starting width (2026-12-07, CI runs
 *    47730415796, 47753775895, 47823519915): panel-resize-drag released the Files tree at
 *    320px, the page mirrored that ui-pref to the shared server once the runner was slow
 *    enough for its debounce to flush, and the next test (and its retry) booted with the tree
 *    at its 45% cap, where a drag cannot widen it. session-panel-count's column weights went
 *    the same way. Every file that drags a divider whose size is a synced ui-pref keeps it
 *    to its own page with isolateUiPrefs.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { SIGN_IN_CALL } from '../e2e/browser/one-at-a-time-specs'
import { syncable } from '../../web/src/utils/ui-prefs-sync'

const DIR = path.resolve(import.meta.dirname, '../e2e/browser')
const specs = fs.readdirSync(DIR).filter((f) => f.endsWith('.spec.ts'))
const read = (f: string) => fs.readFileSync(path.join(DIR, f), 'utf-8')
/** Specs and their helpers: a helper that opens a side bar leaks it for every spec calling it. */
const sources = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts'))

/** Pairs that write different fields of one fixture task and read neither field of the other's. */
const SHARED_WRITERS: Record<string, { files: string[]; why: string }> = {
  'pw-task-vscode': {
    files: ['kebab-menu-viewport-fit.spec.ts', 'session-header-title-row.spec.ts'],
    why: 'kebab-menu-viewport-fit only resets the phase to IN_PROGRESS and finds the row by id; session-header-title-row only sets the title it then reads',
  },
}

describe('browser specs keep out of each other\'s data', () => {
  it('a fixture task a spec writes is written by no other spec', () => {
    const writers = new Map<string, string[]>()
    for (const f of specs) {
      const src = read(f)
      const id = /const TASK_ID = '([^']+)'/.exec(src)?.[1]
      if (!id) continue
      const writes = /\.patch\(\s*`\/api\/(v1\/)?tasks\/\$\{TASK_ID\}`/.test(src) || /\/api\/(v1\/)?tasks\/\$\{TASK_ID\}\/toggle-complete/.test(src)
      if (writes) writers.set(id, [...(writers.get(id) ?? []), f])
    }
    expect(writers.size).toBeGreaterThan(0)
    const shared = [...writers].filter(([id, files]) => files.length > 1
      && !(SHARED_WRITERS[id] && files.every((f) => SHARED_WRITERS[id].files.includes(f))))
    expect(shared, 'give the second spec a task of its own (create it in the test, delete it after)').toEqual([])
  })

  it('every kanban spec keeps the notice corner to the board', () => {
    const kanban = specs.filter((f) => f.startsWith('board-kanban-'))
    expect(kanban.length).toBeGreaterThan(5)
    const missing = kanban.filter((f) => !/await keepCornerToBoard\(/.test(read(f)))
    expect(missing, 'call keepCornerToBoard(context) in the spec\'s beforeEach').toEqual([])
  })

  it('a file that changes Home\'s row keeps it out of the shared UI prefs', () => {
    // todo-panel-helpers defines both openScratchpad and isolateUiPrefs. A spec on a server of
    // its own (the Apps page's useAppsFixture, a throwaway copy per file) shares no prefs at all.
    const ownServer = /useAppsFixture\(|new MailFixtureServer\(/
    // A side bar opened by its key or by storage, Quick question opened ('false' and '0' are the
    // fixture's own closed state), the task panel's width set or dragged, the columns, the taskbar.
    const changesRow = new RegExp([
      /openScratchpad\(|sidebar-toggle-(scratchpad|calendar|routines)|todo-resize-handle/.source,
      /localStorage\.setItem\(\s*['"`](open-walnut-home-(scratchpad|calendar|routines)-visible|open-walnut-todo-width|open-walnut-layout:home-(columns|taskbar))/.source,
      /localStorage\.setItem\(\s*['"`]open-walnut-home-chat-visible['"`],(?!\s*['"`](false|0)['"`])/.source,
    ].join('|'))
    const opens = sources.filter((f) => f !== 'todo-panel-helpers.ts' && !ownServer.test(read(f)) && changesRow.test(read(f)))
    expect(opens.length).toBeGreaterThan(20)
    // isolateUiPrefs, or the file's own route of the prefs (a string or a RegExp literal).
    const missing = opens.filter((f) => !/isolateUiPrefs\(|\/api\/ui-prefs|\\\/api\\\/ui-prefs/.test(read(f)))
    expect(missing, 'call isolateUiPrefs(page) before the page opens Home').toEqual([])
  })

  it('a file that drags a divider whose size is a synced ui-pref keeps it out of the shared UI prefs', () => {
    const WEB = path.resolve(import.meta.dirname, '../../web/src')
    const webFiles = (fs.readdirSync(WEB, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    const web = new Map(webFiles.map((f) => [f, fs.readFileSync(path.join(WEB, f), 'utf-8')]))
    const inWeb = (needle: string) => [...web.values()].some((src) => src.includes(needle))
    const quoted = (text: string) => ["'", '"', '`'].some((q) => inWeb(`${q}${text}`))
    // Each divider's handle class and the ui-pref key its release writes. Home's task panel
    // (todo-resize-handle) is the row test's above.
    const DIVIDERS: Record<string, string> = {
      'sfe-divider': 'open-walnut-file-explorer-tree-width2',
      'session-col-resize-handle': 'open-walnut-col-weights',
      'session-panel-chat-resize': 'open-walnut-split-chat-w3',
      'session-diff-tree-resize': 'open-walnut-diff-tree-w',
      'notes-chat-divider': 'open-walnut-notes-chat-width',
      'notes-resize-handle': 'open-walnut-notes-tree-width',
      'global-notes-resize-handle': 'open-walnut-global-notes-height',
      'todo-tier-resize-handle': 'open-walnut-focus-tier-height-recent',
      'cal-allday-resize-handle': 'open-walnut-home-calendar-all-day-height',
      'org-list-handle': 'open-walnut-org-list-w',
      'org-side-handle': 'open-walnut-org-side-w',
      'org-rail-handle': 'open-walnut-org-rail-w-',
    }
    for (const [cls, key] of Object.entries(DIVIDERS)) {
      expect(quoted(cls), `the handle .${cls} is still in web/src`).toBe(true)
      expect(quoted(key), `${key} is still the key .${cls} writes`).toBe(true)
      expect(syncable(key), `${key} still syncs to the server`).toBe(true)
    }
    // A new resizable panel or height whose key syncs joins the table, with its handle.
    const listed = new Set(Object.values(DIVIDERS))
    const HOME_ROW = new Set(['open-walnut-todo-width', 'open-walnut-todo-width-alone'])
    const unlisted: string[] = []
    for (const [file, src] of web) {
      for (const [, arg] of src.matchAll(/(?<!function )\buseResizable(?:Panel|Height)\(\s*([^,)]+)/g)) {
        const a = arg.trim()
        // A string, a const of the same file, or the Org rail's key function.
        const literal = /^['"`]([^'"`$]+)/.exec(a)?.[1]
          ?? (/^[A-Za-z_$][\w$]*$/.test(a) ? new RegExp(`\\b${a}\\s*=\\s*['"]([^'"]+)['"]`).exec(src)?.[1] : undefined)
          ?? (/^railWidthKey\(/.test(a) ? 'open-walnut-org-rail-w-' : undefined)
        if (!literal) { unlisted.push(`${file}: ${a} (a key this test cannot read)`); continue }
        if (!syncable(literal) || HOME_ROW.has(literal)) continue
        if (![...listed].some((k) => literal === k || literal.startsWith(k))) unlisted.push(`${file}: ${literal}`)
      }
    }
    expect(unlisted, 'add the divider (its handle class and key) to DIVIDERS').toEqual([])
    const handle = new RegExp(Object.keys(DIVIDERS).map((c) => `\\b${c}\\b`).join('|'))
    // A press by hand or a locator's dragTo; a file on a server of its own shares no prefs.
    const drags = sources.filter((f) => /\.mouse\.down\(|\.dragTo\(/.test(read(f)) && handle.test(read(f)) && !/useAppsFixture\(|new MailFixtureServer\(/.test(read(f)))
    expect(drags.length).toBeGreaterThan(3)
    // isolateUiPrefs (preparePage of thread-leave-stay-helpers.ts calls it), or a route of the prefs of the file's own (a read of them is not one). Drags
    // found by a mouse press only; a hand-rolled divider joins DIVIDERS by hand, as the Files tree's.
    const missing = drags.filter((f) => !/isolateUiPrefs\(|\bpreparePage\(|\.route\(\s*(?:['"`][^'"`]*\/api\/ui-prefs|\/[^\n]*ui-prefs)/.test(read(f)))
    expect(missing, 'call isolateUiPrefs(page) before the page opens').toEqual([])
  })

  it('a draft start whose session id a file reads names its engine', () => {
    // A draft opened with openDraftOnCwd and no engine launches the folder's last engine.
    const DRAFT_CALL = /openDraftOnCwd\((?:[^()]|\([^()]*\))*\)/g
    const READS_ID = /\.json\(\)[^\n]*sessionId/
    // It reads the folder's remembered pick on purpose.
    const ON_PURPOSE = new Set(['engine-fallback.spec.ts'])
    const readers = sources.filter((f) => read(f).includes('/api/sessions/quick-start') && READS_ID.test(read(f)))
    expect(readers.length).toBeGreaterThan(5)
    const unnamed = readers.filter((f) => !ON_PURPOSE.has(f)
      && [...read(f).matchAll(DRAFT_CALL)].some(([call]) => !/\bengine\b/.test(call)))
    expect(unnamed, "open the draft with openDraftOnCwd(page, cwd, { engine: 'Claude' }) (or the engine it means)").toEqual([])
  })

  it('a file that drives the tunnel, signs a browser in or serves the phone links does it through sign-in-state', () => {
    // A direct write of the server's tunnel (config.yaml's expose, PUT /api/expose) or of its
    // browser sign-ins (a code, a code traded, a browser record made or removed).
    const WRITES = /\.(?:put|post)\(\s*[`'"]\/api\/(?:expose|devices\/browser-code|v1\/browser-pair)\b|\.delete\(\s*[`'"]\/api\/devices\/|\bready_pattern\b|putExactSection\([^)]*['"]expose['"]|name:\s*`browser-/
    expect(WRITES.test(read('sign-in-state.ts')), 'the pattern still finds the helper\'s own writes').toBe(true)
    // A spec that writes it must call the helpers, so playwright.config.ts puts it in the group.
    const writers = specs.filter((f) => WRITES.test(read(f)) && !SIGN_IN_CALL.test(read(f)))
    expect(writers, 'drive the tunnel and sign browsers in with tests/e2e/browser/sign-in-state.ts').toEqual([])
    // A page answered with links of the spec's own still makes a new one when any browser signs
    // in on the server, so the spec reads that state: it serves them with serveBrowserCodes.
    const SERVES = /\.route\(\s*[`'"][^`'"]*\/api\/devices\/browser-code/
    expect(SERVES.test(read('sign-in-state.ts')), 'the pattern still finds the helper\'s own route').toBe(true)
    const readers = specs.filter((f) => SERVES.test(read(f)))
    expect(readers, 'serve the page\'s phone links with serveBrowserCodes (tests/e2e/browser/sign-in-state.ts)').toEqual([])
    // The group is found in spec files only: a shared helper that writes it would take its callers out.
    const helpers = sources.filter((f) => !f.endsWith('.spec.ts') && f !== 'sign-in-state.ts' && (WRITES.test(read(f)) || SERVES.test(read(f)) || SIGN_IN_CALL.test(read(f))))
    expect(helpers, 'call sign-in-state.ts from the spec itself').toEqual([])
  })
})
