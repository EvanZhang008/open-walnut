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
 * project is open in the home list, and a tier's list is drawn above the projects (a pinned task of the
 * spec's own). Pushes of six kinds, each the server's own push of a write made
 * through its API to a task of its own (its frames about its other tasks are dropped): first, with
 * the list off its top and the tier's row held at the top of its view, a row of that project renamed
 * (no sortable list's order changes, so no row's inline style is written and the keeper owes no
 * read); then a row of that project renamed (it draws anew), the same task with nothing its row
 * draws changed, and a task of a folded project, drawn nowhere on Home, changed, all with the list
 * at its top; then with the list
 * scrolled so that a row of that project is held at the top of the view (useScrollAnchor.ts), the
 * row after it renamed (the held row stays exactly where it was), then the row before it, above the
 * view, renamed to a title several lines longer or back to one line each push: there the keeper
 * keeps, as what is above the row it holds can move it, and the held row stays at its place in the
 * view, the list's scroll moving by the renamed row's change of height where the engine lays that row
 * out (Chromium; WebKit skips its layout off screen and nothing moves).
 *
 * Each place of the list is the spec's own, not one it takes for granted: it writes the list's scroll
 * off its top for the first kind and to its top for the next three (a write with no mark of the
 * page's, which the keeper takes as it takes the person's own scroll) and reads that back before the
 * pushes.
 *
 * PUSH_READERS is what still forces a layout per push, by kind, named as the switch's count names a
 * reader (the read and the element): a reader not on it fails, and so does a push with more than a
 * reader's `most`; an `exact` one made fewer times in any push fails (lowered, or the keeper skipped a
 * keep it owed). The list may only shrink.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { idle, openHeavyHome } from './home-to-org-commit-reads'
import { paintPhaseOf, timedOutSays, type Counted } from './forced-layout-count'

type Kind = 'row drawn anew, the list off its top' | 'row drawn anew' | 'row unchanged' | 'task drawn nowhere' | 'row below the one held' | 'row above the one held'
type Reader = { at: string; most: number; exact?: boolean }
/**
 * Per push, by kind (2026-12-14, the production build, 30 pushes of each kind in each engine): none,
 * but for the row above the one held (2026-12-15, below).
 * Before, every push laid the page out once in its commit, 120 of 120 in each engine: the home list's
 * scroll keeper read its scroll there ('scrollTop div.home-navigation-scroll', useScrollAnchor.ts),
 * or with a row held looked at that row ('getClientRects div.todo-panel-item'), whether or not the
 * commit moved what it held. With that read gone the layout fell to the next readers, the filter bar's
 * look for the list's scroller in its effect (FilterBar.tsx listScroller) and a renamed row's title
 * putting its scroll back (useInlineTitleEdit.ts). Now the keeper reads only where a commit can have
 * moved its row, the filter bar looks for the scroller only in a commit that changed its row's
 * height, and the title puts its scroll back only as an edit ends. A row above the one held renamed
 * is the one kind the keeper keeps for: a change there can move the row it holds, and it cannot tell
 * one that does not without a read, its look at the row it holds. Measured (2026-12-15, the
 * production build, 30 pushes in each engine): that one read every push in both. In Chromium the
 * row above grew or shrank each push and the list's scroll moved by it; in WebKit its layout was
 * skipped off screen (content-visibility) in all 30, and nothing moved.
 * A tier's list is drawn in the home list for every push (a pinned task of the spec's own), with a
 * keeper of its own in a child component. That keeper took the home list's correction for a scroll
 * that could have moved its own rows (the page's scrolls were counted page-wide) and read its scroll
 * in the next push's commit, 'scrollTop div.todo-pinned-list-scroll', in place of the one read owed
 * (2026-12-19, CI, where another spec's pinned task had drawn that list; a server of its own drew
 * none). A scroll the page makes now names its box (web/src/utils/programmatic-scroll.ts), and only
 * the keepers of that box and of the boxes around it keep for it.
 * A sortable list handed dnd-kit a new array of its ids when the tasks changed (a tier's) or on every
 * draw (the main list's), the ids and their order the same. dnd-kit takes a new array for changed
 * items and gave each row the inline style `transition: transform 0ms linear`; with the list off its
 * top and a tier's card held, that style written on the card had the keeper look at the rows it holds
 * by in the commit, 'getClientRects div.todo-panel-item' (2026-12-19, the first kind below: 7 rows'
 * styles written and that one read in its first push). Each list now keeps its array while its order
 * is the same (web/src/components/common/SameOrderSortableContext.tsx): a push that changes no order
 * writes no such style on anything in the list, a project's group or a tier's line as well as a row,
 * and leaves none standing; that kind's list is empty.
 */
const PUSH_READERS: Record<Kind, Record<string, Reader>> = {
  'row drawn anew, the list off its top': {},
  'row drawn anew': {},
  'row unchanged': {},
  'task drawn nowhere': {},
  'row below the one held': {},
  'row above the one held': { 'getClientRects div.todo-panel-item': { at: 'useScrollAnchor.ts', most: 1, exact: true } },
}

const PUSHES = 3
/** The home list's one scroll box in the view the page opens in (All: the stacked view). */
const LIST = '.home-navigation-scroll'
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
    const make = async (title: string, project: string, pinned = false) => {
      const res = await page.request.post('/api/tasks', { data: { title: `${title} ${tag}`, project, source: 'local', pinned } })
      expect(res.ok()).toBe(true)
      const id = (await res.json()).task.id as string
      made.push(id)
      return id
    }
    const shown = await make('Push reads row', OPEN)
    const second = await make('Push reads next row', OPEN)
    const third = await make('Push reads third row', OPEN)
    const nowhere = await make('Push reads folded', FOLDED)
    // A pinned task of its own (of the folded project, so the open one's rows stay the three): Home
    // then draws a tier's list above the projects, with its own scroll keeper in a child component
    // (TodoPanel.tsx TierNavigationGroup), whatever the server holds. Without it the page had a tier's
    // list only where another spec had left a pinned task on the worker's server (CI), and none on a
    // server of its own, where this guard then never saw that keeper (2026-12-19).
    const pinned = await make('Push reads pinned row', FOLDED, true)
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
    const { homeNodes } = await openHeavyHome(page, { serverFramesOf: [shown, second, third, nowhere, pinned], framesPassed })
    // The window's own work is marked as such: a posted task, a microtask after it, a timer and a frame
    // it asked for; not a timer set before it, one that timer set, nor one an earlier window's own work
    // asked for (forced-layout-count.ts).
    expect(await page.evaluate(() => (window as unknown as { __commitReadsSelfTestOwn: () => Promise<string[]> }).__commitReadsSelfTestOwn()), 'the window\'s own work marked')
      .toEqual(['clientWidth own', 'offsetHeight own', 'offsetLeft not own timer', 'offsetTop not own timer', 'offsetWidth own', 'scrollHeight not own timer', 'scrollWidth own'])
    // A window that starts while the last one's frame tick is still to run (a push within a frame of
    // the last count's end) still ends: the probe is resized every frame after, one tick a frame. At
    // least 4 of the 5 frames, one frame's slack.
    expect(await page.evaluate(() => (window as unknown as { __commitReadsSelfTestTick: () => Promise<number> }).__commitReadsSelfTestTick()), 'the probe\'s deliveries in the 5 frames after a window started with a tick still to run (two ticks a frame: none; -1: a window was armed)')
      .toBeGreaterThanOrEqual(4)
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
    const project = page.locator(LIST).getByRole('button', { name: new RegExp(`^${OPEN} \\d+ `) })
    await project.getByRole('button', { name: 'Collapse/Expand' }).click()
    const rowOf = (id: string) => page.locator(`${LIST} [data-task-id="${id}"]`)
    await expect(rowOf(shown)).toBeVisible({ timeout: 30_000 })
    await expect(rowOf(second)).toBeVisible({ timeout: 30_000 })
    await expect(rowOf(third)).toBeVisible({ timeout: 30_000 })
    expect(await page.locator(`[data-task-id="${nowhere}"]`).count(), 'the task of the folded project is drawn nowhere').toBe(0)
    // The tier's list, drawn in the home list with the pinned row in it: its keeper is on the page
    // for every push below.
    const tierLists = page.locator(`${LIST} .todo-pinned-subgroup > .todo-pinned-list-scroll`)
    await expect(tierLists.locator(`[data-task-id="${pinned}"]`), 'the pinned task\'s row in a tier\'s list of the home list').toBeVisible({ timeout: 30_000 })
    const pinnedRow = tierLists.locator(`[data-task-id="${pinned}"]`)
    // A row's place in the home list's view (its top less the list's) and the list's scroll.
    const placeOf = (row: Locator) => row.evaluate((el, sel) => {
      const box = el.closest(sel) as HTMLElement
      return { top: Math.round((el.getBoundingClientRect().top - box.getBoundingClientRect().top) * 10) / 10, scrollTop: box.scrollTop }
    }, LIST)
    // First, the list off its top with the tier's row at the top of its view, cut by a few pixels:
    // the first row reaching below that edge, which the list's keeper holds (pickAnchor). Its scroll
    // is written there once every press is done, and read back.
    await pinnedRow.evaluate((el, sel) => { const box = el.closest(sel) as HTMLElement; box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top + 4 }, LIST)
    await idle(page)
    const off = await placeOf(pinnedRow)
    expect(off.scrollTop, 'the home list off its top').toBeGreaterThan(0)
    expect(off.top, 'the tier\'s row cut by the top of the view').toBeLessThan(0)
    expect(off.top, 'by a few pixels').toBeGreaterThan(-8)
    const over: string[] = []
    const seen = { framesAt }
    // What a sortable hook writes on its element, a transition and a transform in its inline style,
    // on whatever stands in the list: a row or a card, a project's group, a tier's line, its project
    // label or a folder's chip. Each such write during a push, as `from > to`, and after the push
    // every element that carries an inline transition of its transform. A push that changes no order
    // of a sortable list writes none and leaves none standing
    // (components/common/SameOrderSortableContext.tsx). Standing is looked for as well as written: a
    // list handed a new array on every draw (the projects and their rows were) had the style on its
    // elements from their second draw on, which no later push wrote.
    const watchStyles = () => page.evaluate((sel) => {
      const w = window as unknown as { __listStyles: string[]; __listStylesStop?: () => string[] }
      const box = document.querySelector(sel) as HTMLElement
      w.__listStylesStop?.()
      w.__listStyles = []
      const name = (el: Element) => `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}${el.closest('.todo-pinned-subgroup') ? ' of a tier' : ''}`
      const moves = (style: string) => { const probe = document.createElement('div'); probe.setAttribute('style', style); return `${probe.style.transition}|${probe.style.transform}` }
      // The records of one delivery: each element's style before the first of them against its style now.
      const note = (rs: MutationRecord[]) => {
        const before = new Map<Element, string>()
        for (const r of rs) if (!before.has(r.target as Element)) before.set(r.target as Element, r.oldValue ?? '')
        for (const [el, was] of before) {
          const now = el.getAttribute('style') ?? ''
          if (moves(was) !== moves(now)) w.__listStyles.push(`${name(el)}: "${was}" > "${now}"`)
        }
      }
      const o = new MutationObserver(note)
      o.observe(box, { subtree: true, attributes: true, attributeFilter: ['style'], attributeOldValue: true })
      w.__listStylesStop = () => {
        note(o.takeRecords())
        o.disconnect()
        delete w.__listStylesStop
        return [...box.querySelectorAll<HTMLElement>('[style]')].filter((el) => /\btransform\b/.test(el.style.transition)).map((el) => `${name(el)}: "${el.getAttribute('style') ?? ''}"`)
      }
    }, LIST)
    const stylesAfter = () => page.evaluate(() => {
      const w = window as unknown as { __listStyles: string[]; __listStylesStop?: () => string[] }
      const standing = w.__listStylesStop?.() ?? ['the watch was not on']
      return { written: w.__listStyles, standing }
    })
    // A row of the open project, after the row held, drawn anew: nothing at or above the row held
    // changes, the keeper owes no read, and the row held stays where it was.
    await countPushes(page, browserName, pushes, seen, {
      'row drawn anew, the list off its top': {
        id: shown, write: (n) => ({ title: `Push reads row ${tag} (renamed off its top ${n})` }), row: rowOf(shown),
        prior: watchStyles,
        still: async () => {
          expect(await placeOf(pinnedRow), 'the row held where it was').toEqual(off)
          const { written, standing } = await stylesAfter()
          console.log(`PUSH-READS ${browserName} sortable styles in this push: ${written.length} written${written.length ? ` (${written.join(' | ')})` : ''}, ${standing.length} standing after it${standing.length ? ` (${standing.join(' | ')})` : ''}`)
          // Said with the push's reads at the end, not here: the log then has both.
          for (const w of written) over.push(`row drawn anew, the list off its top: an inline style written by a push that changed no order of a sortable list (${w})`)
          for (const st of standing) over.push(`row drawn anew, the list off its top: an inline transition standing on an element of the list at rest (${st})`)
        },
      },
    }, over)
    // The list at its top for the three kinds counted there: its scroll written to 0 once every
    // press is done, and read back two frames later. Not taken for granted: nothing is held at
    // the very top, and off it the keeper holds a row, which those kinds do not count.
    const listAt = () => project.evaluate((el, sel) => {
      const box = el.closest(sel) as HTMLElement
      const edge = box.getBoundingClientRect().top
      const r = el.getBoundingClientRect()
      return { heading: [Math.round(r.top - edge), Math.round(r.bottom - edge)], view: box.clientHeight, scrollTop: box.scrollTop, range: box.scrollHeight - box.clientHeight }
    }, LIST)
    const was = await listAt()
    await page.evaluate((sel) => new Promise<void>((done) => {
      (document.querySelector(sel) as HTMLElement).scrollTop = 0
      requestAnimationFrame(() => requestAnimationFrame(() => done()))
    }), LIST)
    await idle(page)
    const atTop = await listAt()
    console.log(`PUSH-READS ${browserName} census: Home ${homeNodes} nodes, ${await tierLists.count()} tier lists, the home list scrolled ${atTop.scrollTop} px of ${atTop.range} (${was.scrollTop} px before it was put at its top)`)
    expect(atTop.scrollTop, `the home list at its top (the open project's heading at ${atTop.heading[0]} to ${atTop.heading[1]} px of a view of ${atTop.view}, the list scrolled ${atTop.scrollTop} px of ${atTop.range}, ${was.scrollTop} px before it was put there, Home ${homeNodes} nodes)`).toBe(0)
    await countPushes(page, browserName, pushes, seen, {
      'row drawn anew': { id: shown, write: (n) => ({ title: `Push reads row ${tag} (renamed ${n})` }), row: rowOf(shown) },
      'row unchanged': { id: shown, write: (n) => ({ description: `Not drawn in its row, ${n}` }) },
      'task drawn nowhere': { id: nowhere, write: (n) => ({ description: `Its project is folded, ${n}` }) },
    }, over)
    // The list scrolled so the middle one of the three rows is held at the top of the view, cut by a
    // few pixels: its keeper holds it from the scroll event on, one row drawn before it (above the
    // view) and one after it. `order` gives the three in the list's order (null for one not drawn).
    const order = (ids: string[]) => page.evaluate((all) => {
      const rows = all.map((id) => document.querySelector(`.home-navigation-scroll [data-task-id="${id}"]`))
      if (rows.some((r) => !r)) return null
      return all.map((id, i) => ({ id, row: rows[i]! }))
        .sort((a, b) => (a.row.compareDocumentPosition(b.row) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)).map((r) => r.id)
    }, ids)
    const three = await order([shown, second, third])
    expect(three, 'the three rows drawn').not.toBeNull()
    const [before, middle, after] = three!
    const heldAt = () => rowOf(middle!).evaluate((el) => {
      let box: HTMLElement | null = el.parentElement
      while (box && !(box.scrollHeight > box.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(box).overflowY))) box = box.parentElement
      if (!box) return null
      return { top: Math.round((el.getBoundingClientRect().top - box.getBoundingClientRect().top) * 10) / 10, scrollTop: box.scrollTop }
    })
    await rowOf(middle!).evaluate((el) => {
      let box: HTMLElement | null = el.parentElement
      while (box && !(box.scrollHeight > box.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(box).overflowY))) box = box.parentElement
      if (box) box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top + 4
    })
    await idle(page)
    const held = await heldAt()
    expect(held, 'the list scrolls, the middle row at the top of its view').not.toBeNull()
    expect(held!.scrollTop, 'the list scrolled off its top').toBeGreaterThan(0)
    expect(held!.top, 'the middle row cut by the top of the view').toBeLessThan(0)
    expect(held!.top, 'by a few pixels').toBeGreaterThan(-8)
    // The row above renamed each push to a title several lines longer or back to one line (a row's
    // title wraps):
    // what is above the held row moves it, and its keeper puts it back. A row off screen whose layout
    // the engine skips (content-visibility: auto, the rows' own) keeps its remembered height, and
    // nothing moves: its height is judged only while its title is laid out.
    const LONG = 'with words enough to wrap onto a line of its own below the first one in any column this list is drawn in, and more'
    const heightOf = (id: string) => rowOf(id).evaluate((el) => {
      const title = el.querySelector('.todo-item-title') as (Element & { checkVisibility?: (o: object) => boolean }) | null
      return { h: el.getBoundingClientRect().height, laid: title?.checkVisibility?.({ contentVisibilityAuto: true }) ?? true }
    })
    let pre: { row: { h: number; laid: boolean }; at: { top: number; scrollTop: number } } | null = null
    let grown = 0
    await countPushes(page, browserName, pushes, seen, {
      'row below the one held': {
        id: after!, write: (n) => ({ title: `Push reads next row ${tag} (renamed ${n})` }), row: rowOf(after!),
        still: async () => {
          expect(await heldAt(), 'the row held where it was').toEqual(held)
          expect(await order([before!, middle!, after!]), 'the rows in their order, the one renamed still after the row held').toEqual([before, middle, after])
        },
      },
      'row above the one held': {
        id: before!, write: (n) => ({ title: `Push reads row before ${tag} (renamed ${n})${n % 2 === 0 ? ` ${LONG}` : ''}` }), row: rowOf(before!),
        prior: async () => {
          const at = await heldAt()
          expect(at, 'the list scrolls, its held row in it').not.toBeNull()
          pre = { row: await heightOf(before!), at: at! }
        },
        still: async () => {
          const row = await heightOf(before!)
          const now = await heldAt()
          expect(now, 'the list scrolls, its held row in it').not.toBeNull()
          const at = now!
          const dh = row.h - pre!.row.h
          // Laid out before and after: it grew or shrank. Skipped both times: it kept its height.
          if (pre!.row.laid && row.laid) { expect(Math.abs(dh), 'the row above, laid out, grew or shrank by a line or more').toBeGreaterThan(8); grown++ }
          else if (!pre!.row.laid && !row.laid) expect(dh, 'the row above, its layout skipped off screen, kept its height').toBe(0)
          expect(Math.abs(at.top - pre!.at.top), `the row held at its place in the view (${pre!.at.top} then ${at.top})`).toBeLessThanOrEqual(1)
          expect(Math.abs(at.scrollTop - pre!.at.scrollTop - dh), `the list's scroll moved by the row's change of height (${dh} px; ${pre!.at.scrollTop} then ${at.scrollTop})`).toBeLessThanOrEqual(1)
          expect(await order([before!, middle!, after!]), 'the rows in their order, the one renamed still before the row held').toEqual([before, middle, after])
        },
      },
    }, over)
    console.log(`PUSH-READS ${browserName} row above the one held: laid out and grown or shrunk in ${grown} of ${pushes} pushes`)
    // Chromium lays the row above out every push (30 of 30, 2026-12-15): the place check above is real there.
    if (browserName === 'chromium') expect(grown, 'the row above laid out, and its change of height held for, every push').toBe(pushes)
    expect(over, 'forced layouts in a push\'s window beyond PUSH_READERS: hold nothing a commit did not move (scroll-anchor-changes.ts), read after the frame\'s layout (after-layout.ts), or start from what was kept (kept-fit.ts)').toEqual([])
  })
}

type Push = { id: string; write: (n: number) => Record<string, unknown>; row?: Locator; prior?: () => Promise<void>; still?: () => Promise<void> }

/** Each kind's pushes, one at a time, against PUSH_READERS: what goes over goes to `over`. */
async function countPushes(page: Page, browserName: string, pushes: number, seen: { framesAt: Map<string, number[]> }, kinds: Partial<Record<Kind, Push>>, over: string[]): Promise<void> {
  for (const [kind, { id, write, row, prior, still }] of Object.entries(kinds) as Array<[Kind, Push]>) {
    const most = new Map<string, number>()
    // The fewest times an `exact` reader read in a push.
    const least = new Map<string, number>()
    for (let n = 0; n < pushes; n++) {
      await prior?.()
      const wrotePageAt = await page.evaluate(([sel, task]) => { (window as unknown as { __counted: Promise<Counted> }).__counted = (window as unknown as { __commitReads: (s: string, from: string, id: string) => Promise<Counted> }).__commitReads(sel, 'push', task); return performance.now() }, [HOME_SHOWN, id])
      const change = write(n)
      const wroteAt = Date.now()
      expect((await page.request.patch(`/api/tasks/${id}`, { data: change })).ok(), `${kind} push ${n}: the write`).toBe(true)
      const { forced, paint, dirtyAtPaint, all, neverDrawn, noCommit, commits, pressAt, commitAt, drawnAt, armedBy, timedOut } = await page.evaluate(() => (window as unknown as { __counted: Promise<Counted> }).__counted)
      const reached = (seen.framesAt.get(id) ?? []).filter((t) => t >= wroteAt).map((t) => `${t - wroteAt} ms`)
      const reopened = neverDrawn ? await page.evaluate((from) => (window as unknown as { __socketsOpened: number[] }).__socketsOpened.filter((t) => t >= from).map((t) => `${Math.round(t - from)} ms`), wrotePageAt) : []
      expect(neverDrawn, `${kind} push ${n}: its window did not end within 30 s (${timedOutSays(timedOut)}; the task's frames through the test's socket since the write: ${reached.join(', ') || 'none'}; sockets the page opened since: ${reopened.join(', ') || 'none'})`).toBeFalsy()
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
      for (const [k, r] of Object.entries(PUSH_READERS[kind])) if (r.exact) least.set(k, Math.min(least.get(k) ?? Infinity, here.get(k) ?? 0))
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
      const fewest = least.get(k) ?? 0
      if (c > r.most || (r.exact && fewest < r.most)) over.push(`${kind} ${k}: ${c} at most and ${r.exact ? fewest : '-'} at least in a push (PUSH_READERS: ${r.exact ? 'exactly' : 'at most'} ${r.most}${r.exact && fewest < r.most ? ': lower it, or take it off at 0; or a push skipped a read the keeper owed' : ''})`)
    }
  }
}
