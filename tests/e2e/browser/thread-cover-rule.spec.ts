/**
 * What a covering copy stands over takes no click, on a live page, in the engine.
 *
 * When another card takes a card's place, the close motion puts the old card back as a copy that
 * fades over the new one, and marks it (components/org/leave-motion.ts, COVERS_ATTR). One rule then
 * takes the clicks of everything that follows the copy in its list, so no press lands on a card he
 * cannot see (styles/thread-close-motion.css):
 *
 *     [data-leaving][data-covers] ~ :where([data-cover-list] > *) { pointer-events: none }
 *
 * The rule reads two marks written at run time, on a page that is already drawn: the copy's, and
 * its list's (COVER_LIST_ATTR: a list of thread cards is drawn with it, any other list gets it with
 * its first such copy). The unit tests drive the motion on a page with no engine
 * (tests/web/leave-motion-hold.test.ts); here the built page's own motion writes the marks and the
 * engine is asked what it then makes of the elements around the copy, in a list the page drew and
 * in one it never saw before:
 *  - what follows the copy takes no click, what stands before it does;
 *  - with the rule taken out of the page's style sheets, what follows takes clicks again: it is
 *    that rule and nothing else that took them;
 *  - once the copy is gone, everything takes clicks again.
 *
 * The cards swapped are the test's own, put into the Threads list of an Org node by hand, so React
 * never loses a node it drew. Both engines, and both ways a Threads list is drawn (VIEWS).
 */
import { test, expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answerTaskList } from './task-list-stub'
import { DENSE_SESSION } from './threads-fixture'
import { pinPageFlags } from './page-flags'
import { VIEW_CHANGE_MS } from '../../../web/src/components/org/leave-motion-names'

test.use({ viewport: { width: 1600, height: 900 } })
test.setTimeout(240_000)

/** The fixture server's own task of the dense session, drawn as the org's Main. */
const MAIN_TASK = 'pw-task-threads-dense'

/**
 * The two ways a Threads list is drawn, by the switches of core/experimental.ts, pinned on the page.
 * The close motion is a switch itself (threads_close_motion): off, nothing writes the marks, so it is
 * on in both.
 *  - grouped by state (OrgThreadsByState.tsx), with the switches a Threads list was built up with on;
 *  - one flat list (OrgThreadsFlat.tsx), as a page draws it with the grouping off.
 */
const VIEWS = [
  {
    name: 'grouped by state', grouped: true, off: [] as string[],
    on: ['threads_close_motion', 'threads_leave_at_once', 'threads_ack_stays', 'threads_ack_clear', 'threads_ack_every_card', 'threads_fold_by_state', 'threads_conversation_status', 'threads_chat_cards', 'thread_id_links', 'top_thread', 'threads_sweep'],
  },
  { name: 'one flat list', grouped: false, on: ['threads_close_motion'], off: ['threads_fold_by_state', 'brief_off'] },
]

function orgTasks(): Array<Record<string, unknown> & { id: string }> {
  const at = new Date(Date.now() - 7 * 60_000).toISOString()
  const base = (id: string, title: string, project: string) => ({
    id, title, project, phase: 'IN_PROGRESS', status: 'in_progress', priority: 'none', source: 'local', created_at: at, updated_at: at,
    description: '', summary: '', note: '', subtasks: [], tags: [], session_ids: [] as string[],
  })
  return [
    { ...base(MAIN_TASK, 'Main', 'Inbox'), org_role: 'main', session_id: DENSE_SESSION, session_ids: [DENSE_SESSION] },
    { ...base('org-vp-atlas', 'Atlas VP', 'Atlas'), org_role: 'lead' },
    { ...base('org-work-1', 'Work item 1 of Atlas', 'Atlas') },
  ]
}

/** Six threads the node works on, each with words of its own, so one group's list holds them all. */
function threads(): Array<Record<string, unknown>> {
  const at = (ago: number) => new Date(Date.now() - ago * 60_000).toISOString()
  return Array.from({ length: 6 }, (_, i) => ({
    id: `th-pw-cover-${i}`, title: `Shelf notes part ${i}`, titled: true, state: 'working', createdAt: at(40 + i * 10), updatedAt: at(30 + i * 10), by: 'user',
    messages: [{ id: `th-pw-cover-${i}-m1`, at: at(40 + i * 10), text: `Please look at shelf ${i}.`, via: 'chat' }],
    reply: `Shelf ${i} is sorted and the labels agree with the list.`, replyAt: at(20 + i * 10),
  }))
}

interface Read {
  /** The list carried the list mark before the swap, and after it. */
  listMarkedBefore: boolean
  listMarked: boolean
  /** The copy the motion put back: there, and marked as covering. */
  copy: boolean
  copyCovers: boolean
  /** pointer-events of the card before the copy, of each element after it, then the same with the rule out of the sheets. */
  before: string
  after: string[]
  afterWithNoRule: string[]
  rulesTakenOut: number
  /** After the copy is gone (or 8 s): the copy still there, and pointer-events of what followed it. */
  copyLeft: boolean
  afterGone: string[]
}

/**
 * Four cards of the test's own at the end of `list`; a fifth takes the second one's place in one
 * task, as a commit that swaps a card does. Read in the page, with no frame between the swap and
 * the first read.
 */
async function swapIn(page: Page, list: string, tag: string): Promise<Read> {
  return page.evaluate(async ({ list, tag }) => {
    const ul = document.querySelector<HTMLElement>(list)
    if (!ul) throw new Error(`no list ${list}`)
    const card = (id: string): HTMLElement => {
      const li = document.createElement('li')
      li.className = 'org-thread'
      li.setAttribute('data-testid', 'org-thread')
      li.setAttribute('data-thread-id', `pw-${tag}-${id}`)
      li.setAttribute('data-state', 'working')
      li.textContent = `A card of the test, ${tag} ${id}`
      return li
    }
    const frame = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    const mine = ['a', 'b', 'c', 'd'].map((id) => card(id))
    ul.append(...mine)
    // The page's motion takes them for cards of the list before one of them goes.
    await frame()
    const listMarkedBefore = ul.hasAttribute('data-cover-list')
    const next = card('next')
    mine[1]!.after(next)
    mine[1]!.remove()
    // The motion hears of it in the microtask after this one, and has put the card back as a copy by a task later.
    await new Promise<void>((done) => setTimeout(done, 0))
    // A copy no longer answers to its card's id: the motion moves it to data-leaving-id (markLeaving).
    const copy = ul.querySelector<HTMLElement>(`[data-leaving][data-leaving-id="pw-${tag}-b"], [data-leaving] [data-leaving-id="pw-${tag}-b"]`)
    const marked = copy?.closest<HTMLElement>('[data-leaving]') ?? null
    const pe = (el: Element) => getComputedStyle(el).pointerEvents
    const following = (): string[] => {
      const out: string[] = []
      for (let el = marked?.nextElementSibling ?? null; el; el = el.nextElementSibling) out.push(pe(el))
      return out
    }
    const before = pe(mine[0]!)
    const after = following()
    // The rule out of every sheet of the page: what it took comes back.
    const out: Array<{ parent: CSSStyleSheet | CSSGroupingRule; index: number; text: string }> = []
    const walk = (parent: CSSStyleSheet | CSSGroupingRule): void => {
      let rules: CSSRuleList
      try { rules = parent.cssRules } catch { return }
      for (let i = rules.length - 1; i >= 0; i--) {
        const r = rules[i]!
        if (r instanceof CSSStyleRule) { if (/\[data-covers\]/.test(r.selectorText)) { out.push({ parent, index: i, text: r.cssText }); parent.deleteRule(i) } }
        else if ('cssRules' in r) walk(r as CSSGroupingRule)
      }
    }
    for (const sheet of document.styleSheets) walk(sheet)
    const afterWithNoRule = following()
    // Put back where each stood, the last taken out first.
    for (const r of out.reverse()) r.parent.insertRule(r.text, r.index)
    const read = { listMarkedBefore, listMarked: ul.hasAttribute('data-cover-list'), copy: !!marked, copyCovers: !!marked?.hasAttribute('data-covers'), before, after, afterWithNoRule, rulesTakenOut: out.length }
    const until = performance.now() + 8_000
    while (marked?.isConnected && performance.now() < until) await frame()
    const afterGone = [next, mine[2]!, mine[3]!].map((el) => pe(el))
    const copyLeft = !!marked?.isConnected
    for (const el of [...mine, next]) el.remove()
    return { ...read, copyLeft, afterGone }
  }, { list, tag })
}

for (const view of VIEWS) test(`what follows a covering copy takes no click, by the rule on the two marks the motion writes (${view.name})`, async ({ page }) => {
  const tasks = orgTasks()
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await pinPageFlags(page, view.on, view.off)
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  await answerTaskList(page, () => tasks)
  await page.route(`**/api/v1/tasks/${MAIN_TASK}/threads*`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    await route.fulfill({ json: { threads: threads() } })
  })
  await page.goto('/org')
  await page.getByTestId('org-channel-main').click()
  await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'threads', { timeout: 30_000 })
  const root = page.getByTestId('org-threads')
  await expect(root).toBeVisible({ timeout: 30_000 })
  // Threads he is not asked about are folded at first, in either view: a group by its head
  // (OrgThreadsByState.tsx), the flat list's line of what is in progress by its key
  // (OrgThreadsFlat.tsx). Each is opened, so the list of the six cards is drawn.
  if (view.grouped) {
    await expect(root.getByTestId('org-thread-group').first(), 'the lists are drawn grouped by state').toBeVisible({ timeout: 30_000 })
  } else {
    await expect(root.getByTestId('org-threads-hidden'), 'the lists are drawn as one flat list').toBeVisible({ timeout: 30_000 })
    await expect(root.getByTestId('org-thread-group'), 'the lists are drawn as one flat list').toHaveCount(0)
  }
  const folded = root.locator('[data-testid="org-thread-group"][data-open="false"] [data-testid="org-thread-group-head"], [data-testid="org-threads-hidden"][aria-expanded="false"]')
  for (let left = await folded.count(); left > 0; left = await folded.count()) await folded.first().click()
  const clickedBy = await page.evaluate(() => performance.now())
  await expect(root.locator('[data-testid="org-thread"][data-thread-id^="th-pw-cover-"]').first()).toBeVisible({ timeout: 30_000 })
  // A card that goes right after a click outside every card is his own change of the view, and the
  // motion plays nothing for it: the click that opened this view is older than that before a card goes.
  await page.waitForFunction(({ by, ms }) => performance.now() - by > ms, { by: clickedBy, ms: VIEW_CHANGE_MS })

  // 1. In a list of thread cards the page drew: it carries the list mark from the start.
  const drawn = await root.locator('ul.org-thread-list').evaluateAll((lists) => {
    const best = lists.map((ul, i) => ({ i, cards: ul.querySelectorAll(':scope > [data-testid="org-thread"]').length })).sort((a, b) => b.cards - a.cards)[0]
    if (best) lists[best.i]!.setAttribute('data-pw-list', 'drawn')
    return best?.cards ?? 0
  })
  expect(drawn, 'the page drew a list of thread cards').toBeGreaterThan(0)
  const inDrawn = await swapIn(page, '[data-pw-list="drawn"]', 'drawn')
  const said = (r: Read) => JSON.stringify(r)
  expect(inDrawn.listMarkedBefore, `a list of thread cards is drawn with the list mark: ${said(inDrawn)}`).toBe(true)
  expect({ copy: inDrawn.copy, covers: inDrawn.copyCovers }, `the motion put the card back as a copy that covers: ${said(inDrawn)}`).toEqual({ copy: true, covers: true })
  expect(inDrawn.before, `a card before the copy takes clicks: ${said(inDrawn)}`).not.toBe('none')
  expect(inDrawn.after.length, said(inDrawn)).toBeGreaterThanOrEqual(3)
  expect(inDrawn.after, `everything after the copy takes no click: ${said(inDrawn)}`).toEqual(inDrawn.after.map(() => 'none'))
  expect(inDrawn.rulesTakenOut, `the rule is in the page's sheets: ${said(inDrawn)}`).toBeGreaterThan(0)
  expect(inDrawn.afterWithNoRule.filter((p) => p === 'none'), `with the rule out of the sheets nothing else takes those clicks: ${said(inDrawn)}`).toEqual([])
  expect({ left: inDrawn.copyLeft, after: inDrawn.afterGone.filter((p) => p === 'none') }, `the copy gone, they take clicks again: ${said(inDrawn)}`).toEqual({ left: false, after: [] })

  // 2. In a list the page never drew, under the same root: the motion marks it as its first copy covers.
  await root.evaluate((el) => {
    const ul = document.createElement('ul')
    ul.setAttribute('data-pw-list', 'made')
    el.append(ul)
  })
  const inMade = await swapIn(page, '[data-pw-list="made"]', 'made')
  expect({ before: inMade.listMarkedBefore, now: inMade.listMarked }, `the motion marks a list with its first copy that covers: ${said(inMade)}`).toEqual({ before: false, now: true })
  expect({ copy: inMade.copy, covers: inMade.copyCovers }, said(inMade)).toEqual({ copy: true, covers: true })
  expect(inMade.before, said(inMade)).not.toBe('none')
  expect(inMade.after.length, said(inMade)).toBeGreaterThanOrEqual(3)
  expect(inMade.after, `everything after the copy takes no click, the marks written on a page already drawn: ${said(inMade)}`).toEqual(inMade.after.map(() => 'none'))
  expect(inMade.afterWithNoRule.filter((p) => p === 'none'), said(inMade)).toEqual([])
  expect({ left: inMade.copyLeft, after: inMade.afterGone.filter((p) => p === 'none') }, said(inMade)).toEqual({ left: false, after: [] })
  await page.evaluate(() => document.querySelector('[data-pw-list="made"]')?.remove())
})
