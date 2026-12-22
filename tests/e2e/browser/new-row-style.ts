/**
 * The first style of new chat rows on a heavy page, measured by the work the engine does.
 *
 * A row that joins a chat (a turn streamed, a history read again) is styled for the first time,
 * and for each of its elements the engine tries every rule filed under that element's id, classes,
 * attributes and tag, plus every rule filed under none of those (web/css-subject-keys.ts).
 * `insertClonedRows` puts a copy of every row of one open chat into that chat's own history, has
 * the engine style them, and takes them out again in the same task (nothing is drawn): the same
 * elements, under the same ancestors, against the same style sheets as a real arrival, with no
 * server and no React in the way. `insertMessageRow` has one message enter, where the chat draws
 * its next row. `traceSelectorStats` reads Chrome's own count of the rules it tried for them
 * (DevTools' selector stats), so a guard can judge work, not time.
 */
import type { Page } from '@playwright/test'

export interface InsertCost {
  /** Rows put in, and the elements in them. */
  rows: number
  elements: number
  /** Wall ms: the DOM insertion, the style of the new elements, then their layout. */
  insertMs: number
  styleMs: number
  layoutMs: number
}

/** The trace marks around the style of the new rows (console.timeStamp: a devtools.timeline TimeStamp). */
export const ROWS_IN = 'new-rows-in'
export const ROWS_STYLED = 'new-rows-styled'

/**
 * Copies of every child of the history of the chat in `panel` join that history, at its end,
 * `copies` times over and are styled and laid out, timed in the page; then they are taken out.
 * Children holding a frame are left out (a copied frame would load its page). `last`: copies of
 * the history's last `last` children only. The history's children are its rows and what it draws
 * around them: with `last` 1 what enters is its last child, the key that scrolls to the bottom
 * where a chat draws one, not a message (`insertMessageRow` is that step).
 */
export async function insertClonedRows(page: Page, panel: string, copies = 1, last?: number): Promise<InsertCost> {
  return insertCopies(page, panel, { copies, last })
}

/**
 * One message enters the chat in `panel` as the app has it enter: a copy of the chat's last
 * message row (`[data-msg-role]`, SessionChatHistory) is put right after that row, which is where
 * the chat draws its next one, before what the history draws under its rows (the key that scrolls
 * to the bottom). Styled, laid out and taken out as `insertClonedRows` does it.
 */
export async function insertMessageRow(page: Page, panel: string): Promise<InsertCost> {
  return insertCopies(page, panel, { copies: 1, messageRow: true })
}

async function insertCopies(page: Page, panel: string, how: { copies: number; last?: number; messageRow?: boolean }): Promise<InsertCost> {
  return page.evaluate(({ panel, how, marks }) => {
    const { copies, last } = how
    const history = document.querySelector<HTMLElement>(`${panel} .session-history`)
    if (!history) throw new Error(`no chat history under ${panel}`)
    const drawn = [...history.children].filter((r) => r.tagName !== 'IFRAME' && !r.querySelector('iframe'))
    const message = how.messageRow ? drawn.filter((r) => r.hasAttribute('data-msg-role')).pop() : undefined
    if (how.messageRow && !message) throw new Error(`the chat under ${panel} has no message row to copy`)
    const rows = message ? [message] : last === undefined ? drawn : drawn.slice(-last)
    const frag = document.createDocumentFragment()
    for (let c = 0; c < copies; c++) for (const r of rows) frag.append(r.cloneNode(true))
    const added = [...frag.children]
    const elements = added.reduce((n, r) => n + 1 + r.getElementsByTagName('*').length, 0)
    if (added.length === 0) throw new Error(`the chat under ${panel} has no rows to copy`)
    // The page's own pending style and layout first, outside the timing.
    void document.body.offsetHeight
    const t0 = performance.now()
    if (message) message.after(frag)
    else history.append(frag)
    const t1 = performance.now()
    console.timeStamp(marks[0])
    // A computed value of a new row: the engine styles every element that has no style yet.
    void getComputedStyle(added[added.length - 1]!).color
    console.timeStamp(marks[1])
    const t2 = performance.now()
    void history.offsetHeight
    const t3 = performance.now()
    for (const r of added) r.remove()
    void document.body.offsetHeight
    return { rows: added.length, elements, insertMs: t1 - t0, styleMs: t2 - t1, layoutMs: t3 - t2 }
  }, { panel, how, marks: [ROWS_IN, ROWS_STYLED] as const })
}

export interface SelectorCost {
  selector: string
  /** Times the engine tried the rule, of them rejected at once by the ancestor filter, and matched. */
  attempts: number
  fastRejects: number
  matches: number
  /** Time Chrome charged to it, in ms (with the statistics on every recalc is several times slower: a share, not a cost). */
  ms: number
}

export interface SelectorStats {
  /** Elements whose style the recalcs between the marks computed (UpdateLayoutTree elementCount). */
  elements: number
  /** Style recalcs between the marks, and their length in ms (inflated by the statistics). */
  recalcs: number
  recalcMs: number
  /** Rules tried in them, over all selectors. */
  attempts: number
  selectors: SelectorCost[]
}

interface TraceEvent {
  ph: string; name: string; pid: number; tid: number; ts?: number; dur?: number
  args?: {
    name?: string; elementCount?: number; data?: { message?: string }
    selector_stats?: { selector_timings?: Array<Record<string, unknown> & { selector: string; match_attempts?: number; match_count?: number; fast_reject_count?: number }> }
  }
}

/**
 * Chrome's selector statistics for the style recalcs between the `from` and `to` marks of the page
 * (Chromium only). Call the returned function after the marks to stop the trace and read it.
 * `perSelector` false: only how many styles the recalcs resolved (`elements`), with no selector list.
 */
export async function traceSelectorStats(page: Page, from = ROWS_IN, to = ROWS_STYLED, perSelector = true): Promise<() => Promise<SelectorStats>> {
  const browser = page.context().browser()
  if (!browser) throw new Error('traceSelectorStats needs a launched browser')
  // Without the per-selector statistics the trace costs the recalc next to nothing: the styles it resolved are still counted.
  await browser.startTracing(undefined, { categories: perSelector ? ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.selector-stats', 'disabled-by-default-blink.debug'] : ['devtools.timeline'] })
  return async () => {
    const { traceEvents } = JSON.parse((await browser.stopTracing()).toString('utf8')) as { traceEvents: TraceEvent[] }
    const mark = (name: string) => traceEvents.find((e) => e.name === 'TimeStamp' && e.args?.data?.message === name)
    const a = mark(from)
    const b = mark(to)
    if (!a || !b) throw new Error(`the trace holds no ${!a ? from : to} mark`)
    const thread = `${a.pid}:${a.tid}`
    const inWindow = (e: TraceEvent) => `${e.pid}:${e.tid}` === thread && (e.ts ?? 0) >= (a.ts ?? 0) && (e.ts ?? 0) <= (b.ts ?? 0)
    const recalcs = traceEvents.filter((e) => e.ph === 'X' && e.name === 'UpdateLayoutTree' && inWindow(e))
    const by = new Map<string, SelectorCost>()
    for (const e of traceEvents) {
      const timings = e.args?.selector_stats?.selector_timings
      if (!timings || !inWindow(e)) continue
      for (const t of timings) {
        const r = by.get(t.selector) ?? { selector: t.selector, attempts: 0, fastRejects: 0, matches: 0, ms: 0 }
        // Chrome names the field "elapsed (us)": any elapsed field counts, so a rename still reads.
        for (const [k, v] of Object.entries(t)) if (/elapsed/i.test(k) && typeof v === 'number') r.ms += v / 1000
        r.attempts += t.match_attempts ?? 0
        r.fastRejects += t.fast_reject_count ?? 0
        r.matches += t.match_count ?? 0
        by.set(t.selector, r)
      }
    }
    const selectors = [...by.values()].sort((x, y) => y.ms - x.ms)
    return {
      elements: recalcs.reduce((n, e) => n + (e.args?.elementCount ?? 0), 0),
      recalcs: recalcs.length,
      recalcMs: Math.round(recalcs.reduce((n, e) => n + (e.dur ?? 0), 0) / 1000),
      attempts: selectors.reduce((n, s) => n + s.attempts, 0),
      selectors,
    }
  }
}
