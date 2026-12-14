/**
 * No forced layout in the commit of a task:updated push on Home, on a page as heavy as the user's, in
 * both engines.
 *
 * A push sets the task list (web/src/hooks/useTasks.ts, in a transition) and Home's list is drawn
 * again. A read of a box made in that commit after its writes lays the whole page out right then,
 * before the frame does, and a push can land at any moment, a press's too (2026-12-14, WebKit, Home >
 * Org: a push that came as he pressed for Org had the home list's scroll keeper read its scroll in the
 * push's commit, twice, inside the switch; tests/e2e/browser/home-to-org-commit-reads.ts). Pushes come
 * all day (a session's status, its last update), so each such read is paid again and again.
 *
 * What is judged (tests/e2e/browser/forced-layout-count.ts, from the push to the first frame after
 * its own commit, every commit before it too): each layout read made while the page holds a change no
 * layout has seen yet, in the push's own work: the push frame's handler, React's commits and the
 * microtasks right after them, React's scheduler tasks (a render's slices, a transition's passive
 * effects in a task of their own) and the microtasks right after those, and the callback of a timer
 * or a frame any of these asked for. The window's other reads, in tasks (a chat's own 2 Hz check, a
 * motion library's position check after an awaited animation) and in the frames up to the paint (the
 * page's other frame callbacks, scroll events, observers), are logged with the judged ones, and judged
 * by their own guards. One
 * project is open in the home list. Pushes of four kinds, each the server's own push of a write made
 * through its API to a task of its own (its frames about its other tasks are dropped): a row of that
 * project renamed (it draws anew), the same task with nothing its row draws changed, and a task of a
 * folded project, drawn nowhere on Home, changed, all with the list at its top; then with the list
 * scrolled so that a row of that project is held at the top of the view (useScrollAnchor.ts), the
 * row after it renamed, the held row staying exactly where it was.
 *
 * PUSH_READERS is what still forces a layout per push, by kind, named as the switch's count names a
 * reader (the read and the element): a reader not on it fails, and so does a push with more than a
 * reader's `most`; an `exact` one made fewer times fails until it is lowered. The list may only shrink.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { idle, openHeavyHome } from './home-to-org-commit-reads'
import { paintPhaseOf, type Counted } from './forced-layout-count'

type Kind = 'row drawn anew' | 'row unchanged' | 'task drawn nowhere' | 'row below the one held'
type Reader = { at: string; most: number; exact?: boolean }
/**
 * Per push, by kind (2026-12-14, the production build, 30 pushes of each kind in each engine): none.
 * Before, every push laid the page out once in its commit, 120 of 120 in each engine: the home list's
 * scroll keeper read its scroll there ('scrollTop div.home-navigation-scroll', useScrollAnchor.ts),
 * or with a row held looked at that row ('getClientRects div.todo-panel-item'), whether or not the
 * commit moved what it held. With that read gone the layout fell to the next readers, the filter bar's
 * look for the list's scroller in its effect (FilterBar.tsx listScroller) and a renamed row's title
 * putting its scroll back (useInlineTitleEdit.ts). Now the keeper reads only where a commit can have
 * moved its row, the filter bar looks for the scroller only in a commit that changed its row's
 * height, and the title puts its scroll back only as an edit ends.
 */
const PUSH_READERS: Record<Kind, Record<string, Reader>> = {
  'row drawn anew': {},
  'row unchanged': {},
  'task drawn nowhere': {},
  'row below the one held': {},
}

const PUSHES = 3
const HOME_SHOWN = '.main-page-wrapper:not(.main-page-wrapper-hidden) .main-page-session-column .session-panel'
/** The project of the row renamed (opened in the home list) and the folded one of the task drawn nowhere. */
const OPEN = 'Project 0'
const FOLDED = 'Project 1'

/**
 * The guard, defined in the spec file that calls this: home-task-push-reads.spec.ts, in the engine of
 * the project that runs it (CI's: Chromium; PW_WEBKIT=1 --project webkit for WebKit).
 */
export function defineTaskPushReadsTest({ pushes = PUSHES }: { pushes?: number } = {}): void {
  test.use({ viewport: { width: 1312, height: 790 } })
  test.setTimeout(600_000)
  // The server's own tasks, written through its API: each write is pushed to the page as the server
  // pushes any change (a session's status, its last update). Taken away after, a test that timed
  // out too.
  const made: string[] = []
  test.afterEach(async ({ request }) => {
    for (const id of made.splice(0)) {
      const res = await request.delete(`/api/tasks/${id}?force=true`).catch((e: unknown) => String(e))
      if (typeof res === 'string' || !res.ok()) console.log(`PUSH-READS cleanup: task ${id} not deleted (${typeof res === 'string' ? res : res.status()})`)
    }
  })
  test('a task:updated push forces no layout in its commit on Home', async ({ page, browserName }) => {
    const tag = `${test.info().project.name}-${Date.now()}`
    const make = async (title: string, project: string) => {
      const res = await page.request.post('/api/tasks', { data: { title: `${title} ${tag}`, project, source: 'local', pinned: false } })
      expect(res.ok()).toBe(true)
      const id = (await res.json()).task.id as string
      made.push(id)
      return id
    }
    const shown = await make('Push reads row', OPEN)
    const second = await make('Push reads next row', OPEN)
    const nowhere = await make('Push reads folded', FOLDED)
    // The open project in its own order by creation (its right-click "Sort tasks by"), which a write
    // leaves as it was: by last update (Home's default) a renamed row moves up 3 s later, a commit of
    // its own that would put it above the row held.
    await page.addInitScript((project) => { localStorage.setItem('walnut-todo-project-sort', JSON.stringify({ [project]: 'date' })) }, OPEN)
    // Each task:updated frame of these tasks as it reached the page (for a push the page never got).
    const framesAt = new Map<string, number[]>()
    const framesPassed = (text: string) => {
      if (!text.includes('"task:updated"')) return
      let id: string | undefined
      try { const m = JSON.parse(text) as { name?: string; data?: { task?: { id?: string } } }; id = m.name === 'task:updated' ? m.data?.task?.id : undefined } catch { return }
      if (id) framesAt.set(id, [...(framesAt.get(id) ?? []), Date.now()])
    }
    // Each socket opened to the server (a reconnect, or one closed to resync its frames: web/src/api/ws.ts;
    // under the test's socket route, the route's own connection, one per socket of the page and a
    // little after it), through a proxy of the native one: its prototype stays the one the count hooks.
    await page.addInitScript(() => {
      const opened: number[] = []
      ;(window as unknown as { __socketsOpened: number[] }).__socketsOpened = opened
      window.WebSocket = new Proxy(window.WebSocket, { construct(t, a, nt) { const ws = Reflect.construct(t, a, nt) as WebSocket; opened.push(performance.now()); return ws } })
    })
    const { homeNodes } = await openHeavyHome(page, { serverFramesOf: [shown, second, nowhere], framesPassed })
    // The window's own work is marked as such: a posted task, a microtask after it, a timer and a frame
    // it asked for; not a timer set before it, one that timer set, nor one an earlier window's own work
    // asked for (forced-layout-count.ts).
    expect(await page.evaluate(() => (window as unknown as { __commitReadsSelfTestOwn: () => Promise<string[]> }).__commitReadsSelfTestOwn()), 'the window\'s own work marked')
      .toEqual(['clientWidth own', 'offsetHeight own', 'offsetLeft not own timer', 'offsetTop not own timer', 'offsetWidth own', 'scrollHeight not own timer', 'scrollWidth own'])
    // A fold's hold of the list (useFoldAnchor.ts: a click's, a fold its clock folds) stands its keeper
    // down, its commits then keeping nothing: when one comes in a push's window, the log says so.
    await page.evaluate(() => {
      const w = window as unknown as { __folds: Array<[number, string, string]> }
      w.__folds = []
      const what = (t: EventTarget | null) => (t instanceof Element ? `${t.tagName.toLowerCase()}.${String(t.className).split(' ')[0]}` : '?')
      for (const type of ['click', 'walnut-fold-pin', 'walnut-fold-settle', 'walnut-scroll-released']) document.addEventListener(type, (e) => { w.__folds.push([performance.now(), type, what(e.target)]) }, true)
    })
    // The push's own commit is told by React's transition lanes (forced-layout-count.ts), as react-dom
    // 19.2 lays them out: another version is checked there first.
    expect(await page.evaluate(() => (window as unknown as { __commitReadsReact?: string }).__commitReadsReact ?? ''), 'the React the count knows the lanes of').toMatch(/^19\.2\./)
    // One project open in the home list, its rows drawn (the rest folded, as the page opens).
    const project = page.locator('.home-navigation-scroll').getByRole('button', { name: new RegExp(`^${OPEN} \\d+ `) })
    await project.getByRole('button', { name: 'Collapse/Expand' }).click()
    const rowOf = (id: string) => page.locator(`.home-navigation-scroll [data-task-id="${id}"]`)
    await expect(rowOf(shown)).toBeVisible({ timeout: 30_000 })
    await expect(rowOf(second)).toBeVisible({ timeout: 30_000 })
    expect(await page.locator(`[data-task-id="${nowhere}"]`).count(), 'the task of the folded project is drawn nowhere').toBe(0)
    console.log(`PUSH-READS ${browserName} census: Home ${homeNodes} nodes`)
    await idle(page)
    const over: string[] = []
    const seen = { framesAt }
    await countPushes(page, browserName, pushes, seen, {
      'row drawn anew': { id: shown, write: (n) => ({ title: `Push reads row ${tag} (renamed ${n})` }), row: rowOf(shown) },
      'row unchanged': { id: shown, write: (n) => ({ description: `Not drawn in its row, ${n}` }) },
      'task drawn nowhere': { id: nowhere, write: (n) => ({ description: `Its project is folded, ${n}` }) },
    }, over)
    // The list scrolled so the first of the two rows is held at the top of the view, cut by a few
    // pixels: its keeper holds it from the scroll event on, and the other one is drawn after it.
    const [first, after] = await page.evaluate(([a, b]) => {
      const ra = document.querySelector(`.home-navigation-scroll [data-task-id="${a}"]`)!
      const rb = document.querySelector(`.home-navigation-scroll [data-task-id="${b}"]`)!
      return ra.compareDocumentPosition(rb) & Node.DOCUMENT_POSITION_FOLLOWING ? [a, b] : [b, a]
    }, [shown, second])
    const heldAt = () => rowOf(first!).evaluate((el) => {
      let box: HTMLElement | null = el.parentElement
      while (box && !(box.scrollHeight > box.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(box).overflowY))) box = box.parentElement
      if (!box) return null
      return { top: Math.round((el.getBoundingClientRect().top - box.getBoundingClientRect().top) * 10) / 10, scrollTop: box.scrollTop }
    })
    await rowOf(first!).evaluate((el) => {
      let box: HTMLElement | null = el.parentElement
      while (box && !(box.scrollHeight > box.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(box).overflowY))) box = box.parentElement
      if (box) box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top + 4
    })
    await idle(page)
    const held = await heldAt()
    expect(held, 'the list scrolls, the first row at the top of its view').not.toBeNull()
    expect(held!.scrollTop, 'the list scrolled off its top').toBeGreaterThan(0)
    expect(held!.top, 'the first row cut by the top of the view').toBeLessThan(0)
    expect(held!.top, 'by a few pixels').toBeGreaterThan(-8)
    await countPushes(page, browserName, pushes, seen, {
      'row below the one held': {
        id: after!, write: (n) => ({ title: `Push reads next row ${tag} (renamed ${n})` }), row: rowOf(after!),
        still: async () => {
          expect(await heldAt(), 'the row held where it was').toEqual(held)
          expect(await page.evaluate(([a, b]) => !!(document.querySelector(`.home-navigation-scroll [data-task-id="${a}"]`)!.compareDocumentPosition(document.querySelector(`.home-navigation-scroll [data-task-id="${b}"]`)!) & Node.DOCUMENT_POSITION_FOLLOWING), [first, after]), 'the row renamed still after the row held').toBe(true)
        },
      },
    }, over)
    expect(over, 'forced layouts in a push\'s window beyond PUSH_READERS: hold nothing a commit did not move (scroll-anchor-changes.ts), read after the frame\'s layout (after-layout.ts), or start from what was kept (kept-fit.ts)').toEqual([])
  })
}

type Push = { id: string; write: (n: number) => Record<string, unknown>; row?: Locator; still?: () => Promise<void> }

/** Each kind's pushes, one at a time, against PUSH_READERS: what goes over goes to `over`. */
async function countPushes(page: Page, browserName: string, pushes: number, seen: { framesAt: Map<string, number[]> }, kinds: Partial<Record<Kind, Push>>, over: string[]): Promise<void> {
  for (const [kind, { id, write, row, still }] of Object.entries(kinds) as Array<[Kind, Push]>) {
    const most = new Map<string, number>()
    for (let n = 0; n < pushes; n++) {
      const wrotePageAt = await page.evaluate(([sel, task]) => { (window as unknown as { __counted: Promise<Counted> }).__counted = (window as unknown as { __commitReads: (s: string, from: string, id: string) => Promise<Counted> }).__commitReads(sel, 'push', task); return performance.now() }, [HOME_SHOWN, id])
      const change = write(n)
      const wroteAt = Date.now()
      expect((await page.request.patch(`/api/tasks/${id}`, { data: change })).ok(), `${kind} push ${n}: the write`).toBe(true)
      const { forced, paint, dirtyAtPaint, all, neverDrawn, noCommit, commits, pressAt, commitAt, drawnAt, armedBy } = await page.evaluate(() => (window as unknown as { __counted: Promise<Counted> }).__counted)
      const reached = (seen.framesAt.get(id) ?? []).filter((t) => t >= wroteAt).map((t) => `${t - wroteAt} ms`)
      const reopened = neverDrawn ? await page.evaluate((from) => (window as unknown as { __socketsOpened: number[] }).__socketsOpened.filter((t) => t >= from).map((t) => `${Math.round(t - from)} ms`), wrotePageAt) : []
      expect(neverDrawn, `${kind} push ${n}: never counted (no task:updated of the task reached the page's socket within 30 s; its frames through the test's socket since the write: ${reached.join(', ') || 'none'}; sockets the page opened since: ${reopened.join(', ') || 'none'})`).toBeFalsy()
      // Under the test's socket route the page's socket is the route's mock, and the window starts at
      // its message listener, where the page gets the frame (forced-layout-count.ts).
      expect(armedBy, `${kind} push ${n}: counted from where the page got the frame`).toBe('listener')
      const folds = await page.evaluate(([from, to]) => (window as unknown as { __folds: Array<[number, string, string]> }).__folds.filter(([t]) => t >= from! && t <= to!).map(([t, type, el]) => `${type} on ${el} at ${Math.round(t - from!)} ms`), [pressAt, drawnAt])
      // A push that draws something commits (one that draws nothing may rightly commit nothing).
      if (row) {
        expect(noCommit, `${kind} push ${n}: the row renamed was drawn in a commit (${commits} commits in the window)`).toBeFalsy()
        await expect(row, `${kind} push ${n}: the row shows its new title`).toContainText(change.title as string)
      }
      await still?.()
      // The push's own work (see the header): React's commits and the microtasks right after them, and
      // the reads marked `own`, in tasks and in the frames up to the paint. The rest of the window (a
      // timer that came due, a motion library's position check after an awaited animation, the page's
      // other frame callbacks and observers) is logged, not judged here.
      const inFrames = paint.filter((r) => paintPhaseOf(r) !== 'task')
      const own = [...forced.filter((r) => r.phase === 'commit' || r.phase === 'after-commit' || r.own), ...inFrames.filter((r) => r.own)]
      const judged = new Set(own)
      const tally = (rs: typeof forced) => { const m = new Map<string, number>(); for (const r of rs) m.set(r.reader, (m.get(r.reader) ?? 0) + 1); return m }
      const here = tally(own)
      for (const [k, c] of here) most.set(k, Math.max(most.get(k) ?? 0, c))
      const others = forced.filter((r) => !judged.has(r))
      const named = others.map((r) => ({ ...r, reader: `${r.timer ? 'timer' : 'task'} ${r.reader}` }))
      const frameOthers = inFrames.filter((r) => !judged.has(r)).map((r) => ({ ...r, reader: `${paintPhaseOf(r)} ${r.reader}` }))
      const total = forced.length + inFrames.length
      console.log(`PUSH-READS ${browserName} ${kind} push ${n}: ${own.length} forced ${JSON.stringify(Object.fromEntries(here))}, ${others.length} in the window's other tasks ${JSON.stringify(Object.fromEntries(tally(named)))}, ${frameOthers.length} in its other frame work ${JSON.stringify(Object.fromEntries(tally(frameOthers)))}, ${total} forced in all${dirtyAtPaint ? ', a change left for the paint' : ''}, of ${all} reads; ${commits} commits, ${noCommit ? 'none its own' : `its own ${Math.round(commitAt! - pressAt!)} ms`} and drawn ${Math.round(drawnAt! - pressAt!)} ms after the push${folds.length ? `; folds in the window: ${folds.join(', ')}` : ''}${own.length ? `; ${own.map((r) => `${r.reader} @ ${r.where} (${r.phase}) ${r.stack.slice(0, 400)}`).join(', ')}` : ''}`)
      for (const r of own) if (!(r.reader in PUSH_READERS[kind])) over.push(`${kind} push ${n} ${r.reader}: not on PUSH_READERS (${r.where}, ${r.phase}) ${r.stack}`)
      await idle(page)
    }
    for (const [k, r] of Object.entries(PUSH_READERS[kind])) {
      const c = most.get(k) ?? 0
      if (c > r.most || (r.exact && c < r.most)) over.push(`${kind} ${k}: ${c} at most in a push (PUSH_READERS: ${r.exact ? 'exactly' : 'at most'} ${r.most}${c < r.most ? ': lower it, or take it off at 0' : ''})`)
    }
  }
}
