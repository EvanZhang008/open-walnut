/**
 * A second that turns while a page switch renders starts that render no second time: Home > Org on
 * the heavy lab page (click-draws-page.ts) with its four chats working, each with its working line
 * and its clock, and one of them streaming.
 *
 * The router renders a switch in a transition, and React starts that render again for any update of
 * higher priority that lands in it. A working line's second was such an update: state committed at
 * once (flushSync), once a second for each line. Measured on this page before the fix (2026-12-21,
 * three runs), in the switches clicked just before the seconds turn, as every switch here now is:
 *  - Chromium, where frames keep coming while React renders: 6 of 8, 9 of 12 and 9 of 12 were
 *    rendered again, each line's commit starting the render anew; Org's page drew 2 to 5 times up
 *    to its mount in the first two runs and up to 15 times in the third (the host's load 14 to 16,
 *    98 to 113 and 125 to 144, on 48 processors);
 *  - WebKit, where few frames come while React renders and a line is told in a frame: none of 4 on
 *    a quiet host (load 14 to 45), 6 of 8 and 7 of 8 on a loaded one (69 to 97 and 120 to 150),
 *    each of those with a line's commit inside. The slowest of them mounted after 3.6 s and 4.6 s;
 *    the three drawn once in those two runs took 1.5 to 1.7 s. The quiet run clicked its other 20
 *    switches just after the seconds had turned, and 2 of those were rendered again.
 * The seconds are now written into the line's own text node
 * (web/src/components/sessions/StreamingBlockView.tsx WorkingIndicator), and the page's clocks sleep
 * while a switch is in flight (web/src/utils/working-clock.ts, minute-clock.ts).
 *
 * The four lines start together here (their streams are answered in one task), so their seconds
 * turn in one short burst each second. Each click is made just before that burst, so the seconds
 * come due inside the switch's render, and the switch is then sorted by what its own times say
 * (turning: a second came due well inside its render).
 *
 * The server's own pushes are held away from the page while the switches are read (as
 * heavy-working-home.ts holds them for a page read at rest), and the held ones are printed by name.
 * A switch was also seen drawn twice with no line's second in it (2026-12-21: the lab server
 * folders a session a minute and a half after it starts, the page asks for the folders again, and
 * the answer arrived 22 ms into one switch of 80, the one that drew Org twice; how it does so is
 * not read yet). News from the server is not this guard's subject.
 *
 * Held, by counts alone:
 *  - every switch runs the task provider and Org's page once each from the click up to the commit
 *    that mounts Org: a render started again runs the provider again, and Org's page too once it
 *    had got that far (one of WebKit's six above ran the provider twice and Org's page once). Red
 *    with what reached the page in that switch;
 *  - at least TURNING_MIN of the switches had a second come due inside, else the lab put too few
 *    there to judge by and the test fails;
 *  - back on Home each line's seconds turn again (the clocks woke);
 *  - the task that mounts Org holds no more than MOUNT_TASK says, and Org's chats run their bodies
 *    once each on the way to the mount (the next paragraph).
 * No time is compared. A comparison of one run's switches with and without a second inside was
 * tried here and was no guard: never red on the front end as it was, and on a loaded machine it
 * mostly could not judge. Nothing holds this switch's times in either engine.
 *
 * The task that mounts Org. React commits the switch in one scheduler task, and what that commit's
 * layout phase and effects set is rendered and committed again in the same task, before any frame:
 * the first frame that can show Org comes after the last of them. Read on this page in both
 * engines (2026-12-22, 21 switches of two runs), from the commit that puts Org's page in the
 * document to the end of its task: four commits; 411, 305 and 3 components that were there before
 * render again in the three after the mount; each of Org's three chats draws its body twice more
 * and its history twice more, and 27 or 28 message rows draw again; and the home page's function
 * ran once more, for calls of its keyboard hook that set the value held
 * (web/src/hooks/useSetOnChange.ts). On the way to the mount each of Org's chats ran its body
 * twice, for a state set while rendering (web/src/components/sessions/useTaskControlSlot.ts).
 * Those 27 or 28 message rows were no second draw. Read fiber by fiber (2027-01-01): every one but
 * the streaming reply's was MOUNTED in the commit after the mount, and none had been drawn before
 * it, for a chat was mounted empty and its history hook handed it the messages the page holds from
 * an effect. So the count was the number of rows the chats show, and it went from 27 to 39 when the
 * folds left four more rows on screen in each chat, with nothing drawn twice. The hook now starts
 * from the copy held (web/src/hooks/useSessionHistory.ts): the 39 rows are drawn on the way to the
 * mount, and a row that draws after it is a row drawn again, however many a chat shows
 * (tests/web/history-first-draw.test.ts holds the same with no browser).
 * MOUNT_TASK and BODIES_TO_MOUNT say where that stands now. Each is a ceiling: the change that
 * lowers a count lowers its ceiling with it, and none is ever raised.
 *
 * What the page is left holding. A state set to the value it already holds starts no render, but
 * React keeps the call in the hook's queue, and the component's next draw at another priority runs
 * once more for it alone (web/src/hooks/useSetOnChange.ts tells the rule): what a page at rest
 * holds this way it pays at its next click. Read on this page in both engines (2026-12-22), on
 * Org once the switch is over, as the hook queues that hold such a call and the calls in them:
 *  - on the front end as it was: 840 to 858 queues in Chromium and 875 to 887 in WebKit, holding
 *    955 calls after the first switch and over a thousand after the twelfth. 770 of the queues
 *    were the message rows', two a row, for the two switches of Settings a row reads
 *    (web/src/hooks/ui-flag.ts); two queues of each chat's selection bar took six more calls at
 *    every switch and back (web/src/components/sessions/QuotePinSelectionBar.tsx);
 *  - with those switches read as a store: 49 queues at most in either engine, their calls still
 *    growing (144 to 264 over Chromium's twelve switches);
 *  - with the selection bar, the browser chip, the workflow progress, the dialog resize layer and
 *    the cursor flyouts setting only what changes: 26 queues at most in Chromium, with one call
 *    each, and 34 in WebKit with 36 calls, the same from the first switch to the last.
 * HELD_AT_REST is the ceiling now, by engine, on the queues and on the calls (a queue that takes
 * one more at every switch shows in the second): lowered with each change that takes some away
 * and never raised. What is left, each a single queue of one mounted part: the mic button 6
 * (web/src/components/common/MicButton.tsx), Org's settings menu 6, its threads 5, its page 3, its
 * channel list 3 and its thread list bar 2 (web/src/components/org/, web/src/pages/OrgPage.tsx);
 * in WebKit also one queue of a part the bundle leaves no name for. The title row's two states in
 * each of Home's three chats are gone since 2026-12-23
 * (web/src/components/sessions/useTitleRowTight.ts), and WebKit's ceiling stands all the same: in
 * eight switches read that day it held 27 queues and 29 calls at most in seven, and 33 and 35 in
 * the last, with five queues of a composer's row and one of a chat's history. Chromium held up to
 * 28 in two runs of three (2027-01-01: one or two queues of the question map's width and two of the
 * stream's flag, in chats of Home, each handed the value it held:
 * web/src/hooks/useThreadMapLayout.ts, useSessionStream.ts); with those gone, and the fade of the
 * Org rail's list (web/src/hooks/useMoreBelow.ts) no longer one in sixty, 24 at most, and 25 when a
 * streamed word lands as it is read.
 *
 * How often it is red on the front end as it was. Chromium: in all three runs made, three switches
 * in four clicked this way being rendered again (twelve all drawn once: about 1 in 17 million). The
 * WebKit twin: in the two runs made on a loaded host, by 6 and by 7 switches of 8. On a quiet host
 * it is not measured: only 4 switches were clicked this way there, none rendered again, and a
 * line's second landed in few of WebKit's switches however they were clicked, so the twin may pass
 * there. So the Chromium spec is the one that goes red when a line commits its second again, and
 * the twin says WebKit runs the same code clean.
 */
import { test, expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { HOME_COLUMNS, ROWS_KEY, heardLine, openHeavyHome, rest, type ClickRecord, type Heard } from './click-draws-page'
import { anchorSend, COARSE_MS, upperFromAnchor, type EventStartFrom } from './event-start'

const ORG_SHOWN = '[data-testid="org-page"]'
const HOME_SHOWN = '.main-page-wrapper:not(.main-page-wrapper-hidden) .main-page-session-column .session-panel'
const LINE = '.main-page-session-column .session-panel .session-working-meta'
/** The page's top components, counted up to the commit that mounts Org. */
const TOP = ['OrgPage', 'MainPage', 'TasksProvider']

/**
 * The most the task that mounts Org may hold, from the commit that puts Org's page in the document
 * to the end of that task (the header says what was read). Ceilings: lowered with the change that
 * lowers a count, never raised.
 */
const MOUNT_TASK = {
  /** React's commits in the task, the mount's own among them. */
  commits: 4,
  /** Components that were there before the switch and render again, in the commits after the mount (2026-12-24: 411, 305 and 3
   *  before; the line at the end of a chat is drawn for what it says, not for each draw of the chat, SessionWorkingIndicator.tsx.
   *  2027-01-01: 409, 302 and 3 before; the chats are mounted with their rows. Six runs of twelve switches read 364 or 436
   *  (a word of the streaming chat lands in the task), 120 and 0, and once 442: the 20 over the
   *  most usual sum are for such small parts, and one chat's 13 rows drawn again are 26 parts at least.
   *  2027-01-02: with Home's chats read through before the switches (heavy-page.ts drawWholeChats) the chat the word is for
   *  shows 80 folds, not 15, and the word drew each one's line and chevron again: 633 and 122. A shut fold's line is drawn for
   *  what it says (web/src/components/sessions/TurnFolds.tsx): 36 switches read 288 or 395, 122 and 0. */
  rendered: 395 + 122 + 20,
  /** Draws after the mount: Org's three chats' bodies, their histories and the streaming chat's on Home, the message rows of every
   *  chat (a name ending in @ counts every instance under it), the home page. The rows: none of a chat's own. The streaming
   *  reply's may draw for its words, once in each of the three commits after the mount at most; 0 or 1 in the 72 switches
   *  read (2027-01-01). One chat's rows drawn again are 13. */
  draws: { SessionPanelBody: 6, SessionChatHistory: 4, [ROWS_KEY]: 3, MainPage: 0 } as Record<string, number>,
}
/**
 * The most the whole page may hold on Org once a switch is over (the header says what this is):
 * hook queues with an update React has not rendered, and the updates in them, by engine.
 */
const HELD_AT_REST: Record<string, { queues: number; updates: number }> = {
  chromium: { queues: 25, updates: 25 },
  webkit: { queues: 33, updates: 35 },
}
/** The chats Org's page shows on this page, and the runs of their bodies from the click to the mount: once each. */
const ORG_CHATS = 3
const BODIES_TO_MOUNT = ORG_CHATS

/** The fewest switches that must have had a second come due inside their render. */
const TURNING_MIN = 4
/** A streamed word every STREAM_MS once the frame before it is drawn, from STREAM_LEAD_MS before the click. */
const STREAM_MS = 120
const STREAM_LEAD_MS = 700
/** A line is told in the frame after its second turns, and one line a frame: how far behind its second a write may be. */
const TOLD_LATE_MS = 60

/** What a switch's own times say: a second came due well inside its render, none near it, or neither. */
type Sort = 'turning' | 'quiet' | 'neither'
interface Steered { error?: string; base: number[]; gap: number }
interface Switched {
  /** The click and the commit that mounted Org, on the page's clock, ms. */
  at: number
  commitAt: number
  /** Each top component's draws from the click up to that commit. */
  draws: Record<string, number>
  /** The click's first frame and its work settled, ms from the click (click-draws-page.ts instrument). */
  paint: number
  settled: number
  /** Where the click's time was read (event-start.ts): from 'listener', paint and settled are lower bounds. */
  from: EventStartFrom
  /** The click's first frame on the page's clock. */
  paintAt: number
  /** The lines whose seconds were written after the click and before that commit (not in it: the
   *  streaming chat's line is drawn with the switch for its tokens, and reads its second anew),
   *  each with how many ms after the click. */
  wrote: Array<{ line: number; ms: number }>
  heard: Heard[]
  /** The counted draws (MOUNT_TASK.draws' names) from the click to the commit that mounts Org. */
  toMount: Record<string, number>
  /**
   * The task that commit is made in: React's commits in it (the mount's own first; 0 when the
   * mount was not heard), the components that were there before and rendered in each commit after
   * the mount (-1 for a commit whose read failed), and the counted draws after the mount.
   */
  task: { commits: number; rendered: number[]; by: Record<string, number>; draws: Record<string, number> }
  /**
   * What the page holds on Org once the switch is over: the hook queues with an update React has
   * not rendered, the updates in them, and both by component and hook place (`Name#place`: the
   * queues, the updates). Null when the lab heard no commit to read a tree from.
   */
  held: { queues: number; updates: number; by: Record<string, [number, number]> } | null
}

/**
 * Before the app: each working chat's stream answered in the page (as heavy-working-home.ts does),
 * all of them in one task once each has asked, so their lines start within one draw of each other;
 * a stream of words for one chat; and each marked click watched to the commit that mounts Org and
 * on to the end of that commit's task.
 */
function installLab({ streams, top, after, period }: { streams: Record<string, unknown>; top: string[]; after: string[]; period: number }): void {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const w = window as any
  const Native = window.WebSocket
  let socket: WebSocket | null = null
  const held = new Map<string, () => void>()
  let together = true
  const release = () => { together = false; for (const answer of held.values()) answer(); held.clear() }
  // The frames this spec plays itself: they pass while the server's pushes are held.
  const mine = new WeakSet<Event>()
  w.__heldPushes = {} as Record<string, number>
  window.WebSocket = class extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols)
      if (new URL(String(url), window.location.href).pathname !== '/ws') return
      socket = this
      // Registered first, so it runs before the app's own handler and can stop it.
      this.addEventListener('message', (e) => {
        if (!w.__holdPushes || mine.has(e)) return
        try {
          const m = JSON.parse(e.data as string)
          if (m.type !== 'event') return
          w.__heldPushes[m.name] = (w.__heldPushes[m.name] ?? 0) + 1
          e.stopImmediatePropagation()
        } catch { /* not JSON */ }
      })
      const send = this.send.bind(this)
      this.send = (data: string | ArrayBufferLike | Blob | ArrayBufferView) => {
        try {
          const m = JSON.parse(data as string)
          const sid = m.type === 'req' && m.method === 'session:stream-subscribe' ? m.payload?.sessionId as string : ''
          const snapshot = sid ? streams[sid] : undefined
          if (snapshot) {
            const answer = () => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'res', id: m.id, ok: true, payload: snapshot }) }))
            if (!together) { setTimeout(answer, 10); return }
            // The first one waits at most 5 s for the others.
            if (held.size === 0) setTimeout(() => { if (together) release() }, 5_000)
            held.set(sid, answer)
            if (held.size === Object.keys(streams).length) setTimeout(release, 10)
            return
          }
        } catch { /* not JSON */ }
        send(data)
      }
    }
  } as typeof WebSocket

  // One chat's stream: a word once the frame before it was drawn, then the delay.
  let streaming: object | null = null
  w.__stream = (feed: { sid: string; msgId: string } | null) => {
    streaming = feed
    if (!feed) return
    let n = 0
    const word = () => {
      if (streaming !== feed || !socket) return false
      const frame = new MessageEvent('message', { data: JSON.stringify({ type: 'event', name: 'session:text-delta', seq: 1, data: { sessionId: feed.sid, delta: `word ${++n} of the answer, `, msgId: feed.msgId } }) })
      mine.add(frame)
      socket.dispatchEvent(frame)
      return true
    }
    const next = () => requestAnimationFrame(() => setTimeout(() => { if (word()) next() }, period))
    if (word()) next()
  }

  // A marked click, watched to the commit that puts Org's page in the document and on to the end
  // of the task that commit is made in: the observer's callback runs once that task's own work is
  // done, after every commit React makes in it and before any other task.
  let watched: { out: { task: { commits: number; rendered: number[]; by: Record<string, number> } }; atMount: Record<string, number> | null } | null = null
  document.addEventListener('click', (e) => {
    if (!e.isTrusted || !w.__switchMarked) return
    w.__switchMarked = false
    const counts = w.__walnutRenderCounts as Record<string, number>
    const before = { ...counts }
    const out = {
      at: performance.now(), commitAt: -1, draws: {} as Record<string, number>, toMount: {} as Record<string, number>,
      task: { commits: 0, rendered: [] as number[], by: {} as Record<string, number>, draws: {} as Record<string, number> },
    }
    w.__switch = out
    const mine = { out, atMount: null as Record<string, number> | null }
    watched = mine
    const watch = new MutationObserver(() => {
      if (!document.querySelector('[data-testid="org-page"]')) return
      watch.disconnect()
      if (watched === mine) watched = null
      out.commitAt = performance.now()
      for (const k of top) out.draws[k] = (counts[k] ?? 0) - (before[k] ?? 0)
      const atMount = mine.atMount
      if (!atMount) return
      // A name ending in @ is every instance counted under it (the rows of every chat).
      const of = (c: Record<string, number>, k: string): number => {
        if (!k.endsWith('@')) return c[k] ?? 0
        let n = 0
        for (const key in c) if (key.startsWith(k)) n += c[key] ?? 0
        return n
      }
      for (const k of after) {
        out.toMount[k] = of(atMount, k) - of(before, k)
        out.task.draws[k] = of(counts, k) - of(atMount, k)
      }
    })
    watch.observe(document.documentElement, { subtree: true, childList: true })
  }, true)

  /**
   * The components that were there before and rendered in the commit `root` holds now: React
   * leaves a flag on a fiber whose body it ran. A fiber is reached only through a parent whose
   * child list was made anew for this commit, so each one seen was worked on in it.
   */
  const renderedIn = (root: any, by: Record<string, number>): number => {
    let n = 0
    const stack: any[] = [root.current]
    for (let i = 0; stack.length && i < 400_000; i++) {
      const next = stack.pop()
      const prev = next?.alternate
      // No fiber before: mounted in this commit.
      if (!next || !prev) continue
      if ((next.tag === 0 || next.tag === 11 || next.tag === 15) && (next.flags & 1) !== 0) {
        n++
        const name = nameOf(next.type)
        by[name] = (by[name] ?? 0) + 1
      }
      if (next.child !== prev.child) for (let c = next.child; c; c = c.sibling) stack.push(c)
    }
    return n
  }
  // Every tree React committed, to walk when the page is at rest.
  const roots = new Set<any>()
  // A component by name. A production bundle names one by a letter or two: said with words of its own source.
  const named = new Map<unknown, string>()
  const nameOf = (type: any): string => {
    const known = named.get(type)
    if (known !== undefined) return known
    // The function the component is: `body`, its source read for its words.
    const body = typeof type === 'function' ? type : type?.render
    let name = typeof body === 'function' ? String(body.displayName || body.name || '') : ''
    if (name.length <= 3 && typeof body === 'function') {
      const words = [...new Set((String(body).match(/"[a-z][a-z0-9]*(?:-[a-z0-9]+)+"/g) ?? []).map((q) => q.slice(1, -1)))].slice(0, 3)
      name = `${name || '?'}(${words.join(' ')})`
    }
    named.set(type, name)
    return name
  }
  // The updates of one of React's rings that it has not rendered (it keeps the last one, whose
  // `next` is the first). Lane 0 is its copy of an update it rendered, kept behind one it passed
  // over so that one can be worked in before it later: rendered, so not counted.
  const ringOf = (last: any): number => {
    if (!last) return 0
    let n = 0
    for (let u = last.next, seen = 0; u && seen < 10_000; u = u.next, seen++) { if (u.lane !== 0) n++; if (u === last) break }
    return n
  }
  /** The hook queues of every committed tree that hold an update React has not rendered (tests/web/helpers/queued-updates.ts reads the same). */
  w.__held = (): { queues: number; updates: number; by: Record<string, [number, number]> } | null => {
    if (!roots.size) return null
    const out = { queues: 0, updates: 0, by: {} as Record<string, [number, number]> }
    for (const root of roots) {
      const stack: any[] = [root.current]
      for (let i = 0; stack.length && i < 2_000_000; i++) {
        const fiber = stack.pop()
        if (!fiber) continue
        if (fiber.tag === 0 || fiber.tag === 11 || fiber.tag === 15) {
          let place = 0
          for (let hook = fiber.memoizedState; hook && place < 10_000; hook = hook.next, place++) {
            const queue = hook.queue
            if (!queue || typeof queue !== 'object' || !('pending' in queue)) continue
            const updates = ringOf(queue.pending) + ringOf(hook.baseQueue)
            if (!updates) continue
            const key = `${nameOf(fiber.type)}#${place}`
            const was = out.by[key] ?? [0, 0]
            out.by[key] = [was[0] + 1, was[1] + updates]
            out.queues++
            out.updates += updates
          }
        }
        if (fiber.sibling) stack.push(fiber.sibling)
        if (fiber.child) stack.push(fiber.child)
      }
    }
    return out
  }
  // React's commits, heard as its developer tools hear them (the lab's own reader sets the hook
  // React looks for, click-draws-page.ts): the first one of a watched switch that finds Org's page
  // in the document is the mount, where the counted draws so far are kept; each one after it, up
  // to the observer's callback, is a commit of the same task.
  const onCommit = (root: any) => {
    roots.add(root)
    const mine = watched
    if (!mine) return
    if (!mine.atMount) {
      if (!document.querySelector('[data-testid="org-page"]')) return
      mine.atMount = { ...(w.__walnutRenderCounts as Record<string, number>) }
      mine.out.task.commits = 1
      return
    }
    mine.out.task.commits++
    try { mine.out.task.rendered.push(renderedIn(root, mine.out.task.by)) } catch { mine.out.task.rendered.push(-1) }
  }
  let hook: any
  Object.defineProperty(window, '__REACT_DEVTOOLS_GLOBAL_HOOK__', {
    configurable: true,
    get: () => hook,
    set: (v: any) => {
      const inner = v?.onCommitFiberRoot
      if (v && typeof inner === 'function') v.onCommitFiberRoot = (id: number, root: any, ...more: any[]) => { onCommit(root); return inner.call(v, id, root, ...more) }
      hook = v
    },
  })
  /* eslint-enable @typescript-eslint/no-explicit-any */
}

/** Every write of a working line's seconds from now on: which line, when (the page's clock), the second. The lines on the page are found anew. */
async function watchLines(page: Page): Promise<number> {
  return page.evaluate((sel) => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const w = window as any
    w.__lineWatch?.disconnect()
    const lines = [...document.querySelectorAll(sel)]
    const seconds = (el: Element) => { for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3) return n.nodeValue ?? ''; return '' }
    const last = lines.map(seconds)
    const wrote: Array<{ line: number; at: number; second: string }> = (w.__lineWrote ??= [])
    const watch = new MutationObserver((records) => {
      const at = performance.now()
      const touched = new Set<number>()
      for (const r of records) {
        const el = r.target.nodeType === 3 ? r.target.parentElement : r.target as Element
        const line = lines.indexOf(el?.closest(sel) as Element)
        if (line >= 0) touched.add(line)
      }
      for (const line of touched) {
        const second = seconds(lines[line]!)
        if (second === last[line]) continue
        last[line] = second
        wrote.push({ line, at, second })
      }
      if (wrote.length > 600) wrote.splice(0, 200)
    })
    for (const el of lines) watch.observe(el, { characterData: true, childList: true, subtree: true })
    w.__lineWatch = watch
    return lines.length
    /* eslint-enable @typescript-eslint/no-explicit-any */
  }, LINE)
}

/**
 * In the page: waits until every line wrote its second once since `since` (the page at rest, so
 * each write is within a few frames of its second), then until the instant to click at. The lines'
 * seconds turn at `base` plus whole seconds; the longest stretch of a second with none turning is
 * the quiet one, and the burst is the rest. The instant is `lead` ms before the burst begins.
 */
async function steer(page: Page, since: number, lead: number, count: number): Promise<Steered> {
  return page.evaluate(({ since, lead, count, notBefore }) => new Promise<{ error?: string; base: number[]; gap: number }>((done) => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const wrote = (window as any).__lineWrote as Array<{ line: number; at: number }>
    /* eslint-enable @typescript-eslint/no-explicit-any */
    const gaveUp = performance.now() + 4_000
    const earliest = performance.now() + notBefore
    const ready = () => {
      const base: number[] = []
      for (const x of wrote) if (x.at >= since) base[x.line] = x.at
      if (base.filter((at) => at !== undefined).length < count) {
        if (performance.now() > gaveUp) { done({ error: `only ${base.filter((at) => at !== undefined).length} of ${count} working lines wrote a second in 4 s at rest`, base, gap: 0 }); return }
        setTimeout(ready, 20)
        return
      }
      const phases = base.map((at) => at % 1000).sort((a, b) => a - b)
      // The longest stretch between two lines' seconds, around the second: the burst begins where it ends.
      let gap = -1
      let begins = 0
      phases.forEach((p, i) => {
        const prev = phases[(i + phases.length - 1) % phases.length]!
        const g = i === 0 ? p + 1000 - prev : p - prev
        if (g > gap) { gap = g; begins = p }
      })
      const phase = (begins - lead + 2000) % 1000
      const from = Math.max(performance.now(), earliest)
      const aim = from + ((phase - (from % 1000) + 1000) % 1000)
      const wait = () => {
        const left = aim - performance.now()
        if (left <= 0) { done({ base, gap: Math.round(gap) }); return }
        setTimeout(wait, Math.min(left, 40))
      }
      wait()
    }
    ready()
  }), { since, lead, count, notBefore: STREAM_LEAD_MS })
}

/** A switch sorted by its own times. */
function sortOf(s: Switched, base: number[]): Sort {
  let inside = false
  let near = false
  for (const at of base) {
    for (let due = at; due <= s.commitAt + TOLD_LATE_MS; due += 1000) {
      // `due` is when the line was written at rest: its second turned up to TOLD_LATE_MS before.
      if (due < s.at) continue
      near = true
      if (due > s.at + 25 && due < s.commitAt - 10) inside = true
    }
  }
  return inside ? 'turning' : near ? 'neither' : 'quiet'
}

/**
 * The guard, in the engine of whoever defines it (page-switch-working-draws.spec.ts and its WebKit
 * twin), over `switches` switches (the header says how many each engine reads, and why).
 */
export function defineSwitchWorkingDrawsTest({ switches }: { switches: number }): void {
  test.use({ viewport: { width: 1312, height: 790 } })
  // Measured on a dev host shared with other runs (load 60 to 131 on 48 processors): Chromium takes
  // 10 to 17 s a switch, WebKit 30 to 42 s; the slowest run read here, WebKit's 9 switches, took 6.3 min.
  test.setTimeout(600_000)

  test('Home > Org with four chats working and one streaming: the task provider and Org\'s page draw once up to Org\'s mount, and the task that mounts Org holds no more than it may', async ({ page, browserName }) => {
    // Each Home chat mid turn: words and two calls still out, its session running.
    const streams: Record<string, unknown> = {}
    for (const sid of HOME_COLUMNS) {
      streams[sid] = { isStreaming: true, blocks: [
        { type: 'text', content: 'Working through the queue now. ', msgId: `${sid}-live-0` },
        { type: 'tool_call', toolUseId: `${sid}-running-0`, name: 'Bash', status: 'calling', msgId: `${sid}-live-10`, input: { command: 'sleep 600 # worker 0' } },
        { type: 'tool_call', toolUseId: `${sid}-running-1`, name: 'Agent', status: 'calling', msgId: `${sid}-live-11`, input: { description: 'Worker 1', prompt: 'Look at the queue' } },
      ] }
    }
    const working = new Set<string>(HOME_COLUMNS)
    await page.route('**/api/sessions/*', async (route) => {
      const sid = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() ?? '')
      if (!working.has(sid) || route.request().method() !== 'GET') return route.fallback()
      const real = await (await route.fetch()).json() as { session: Record<string, unknown> }
      await route.fulfill({ json: { ...real, session: { ...real.session, process_status: 'running' } } })
    })
    await page.addInitScript(installLab, { streams, top: TOP, after: Object.keys(MOUNT_TASK.draws), period: STREAM_MS })
    await serveProductionBundle(page)
    await openHeavyHome(page)
    await expect(page.locator(LINE), 'each Home chat shows its working line with its clock').toHaveCount(HOME_COLUMNS.length, { timeout: 60_000 })

    const home = page.locator('.sidebar-home-group a[href="/"]')
    const org = page.locator('[data-testid="sidebar-org"]').first()
    const atOrg = () => expect(page.locator(ORG_SHOWN)).toBeVisible({ timeout: 30_000 })
    const atHome = () => expect(page.locator(HOME_SHOWN).first()).toBeVisible({ timeout: 30_000 })
    const backHome = async () => { await home.click({ timeout: 20_000 }); await atHome(); await rest(page) }

    // The first visit: Org's node, its chats' data and its code, as for a person who has been there.
    await org.click({ timeout: 20_000 })
    await page.getByRole('option', { name: 'CEO' }).click({ timeout: 20_000 })
    await atOrg()
    await rest(page)
    await backHome()
    // From here on the server's pushes stay away from the page (the header says why).
    await page.evaluate(() => { (window as unknown as { __holdPushes: boolean }).__holdPushes = true })

    /** One switch to Org, clicked `lead` ms before the lines' seconds turn, read once the page rests. */
    const stream = { sid: HOME_COLUMNS[1]!, msgId: 'switch-working-live' }
    const switchTo = async (lead: number): Promise<{ read: Switched; steered: Steered; sentAt: number }> => {
      await rest(page)
      expect(await watchLines(page), 'the working lines on Home').toBe(HOME_COLUMNS.length)
      const box = await org.boundingBox()
      if (!box) throw new Error('the rail shows no Org button')
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      await page.mouse.move(x, y)
      const mark = await page.evaluate((feed) => {
        /* eslint-disable @typescript-eslint/no-explicit-any */
        const w = window as any
        w.__stream(feed)
        w.__switchMarked = true
        return { clicks: w.__clicks.length as number, since: performance.now() }
        /* eslint-enable @typescript-eslint/no-explicit-any */
      }, stream)
      const steered = await steer(page, mark.since, lead, HOME_COLUMNS.length)
      if (steered.error) throw new Error(steered.error)
      // The page's clock read just before the click is sent: to its first frame on the same clock,
      // an upper bound of the click's time (event-start.ts), printed beside the listener's lower one.
      const sentAt = await anchorSend(page)
      await page.mouse.click(x, y)
      await atOrg()
      await page.waitForFunction((i) => (((window as unknown as { __clicks: Array<{ settled: number }> }).__clicks[i]?.settled) ?? -1) >= 0, mark.clicks, { timeout: 30_000 })
      await page.evaluate(() => (window as unknown as { __stream: (feed: null) => void }).__stream(null))
      await rest(page)
      const read = await page.evaluate((i) => {
        /* eslint-disable @typescript-eslint/no-explicit-any */
        const w = window as any
        const z = w.__switch as { at: number; commitAt: number; draws: Record<string, number>; toMount: Record<string, number>; task: { commits: number; rendered: number[]; by: Record<string, number>; draws: Record<string, number> } }
        const c = w.__clicks[i] as ClickRecord
        return {
          ...z, paint: c.paint, settled: c.settled, from: c.from, paintAt: c.paintAt,
          wrote: (w.__lineWrote as Array<{ line: number; at: number }>).filter((x) => x.at > z.at && x.at < z.commitAt - 3).map((x) => ({ line: x.line, ms: Math.round(x.at - z.at) })),
          heard: (w.__heard as Array<{ at: number; what: string }>).filter((h) => h.at >= z.at && h.at <= z.commitAt),
          held: (w.__held as () => Switched['held'])(),
        }
        /* eslint-enable @typescript-eslint/no-explicit-any */
      }, mark.clicks)
      return { read, steered, sentAt }
    }

    // One switch for the lab alone: how long this machine's render is, to aim a second inside it.
    const first = await switchTo(45)
    expect(first.read.commitAt, 'the commit that mounts Org was seen').toBeGreaterThan(first.read.at)
    let render = first.read.commitAt - first.read.at
    await backHome()

    const sorted: Record<Sort, number> = { turning: 0, quiet: 0, neither: 0 }
    const redone: string[] = []
    const unread: string[] = []
    const over: string[] = []
    let partsSaid = false
    const holding: string[] = []
    const mayHold = HELD_AT_REST[browserName]
    if (!mayHold) throw new Error(`no ceiling of what the page may hold for ${browserName}`)
    // The read switches: each printed, counted by what its times say, and held to one draw of the
    // task provider and of Org's page, and to what the task that mounts Org may hold.
    for (let n = 0; n < switches; n++) {
      // The burst begins a third into the render: past its start, and with most of it still to come.
      const { read, steered, sentAt } = await switchTo(Math.max(45, Math.round(render * 0.35)))
      const as = sortOf(read, steered.base)
      sorted[as]++
      render = (render + (read.commitAt - read.at)) / 2
      const mount = Math.round(read.commitAt - read.at)
      console.log(`SWITCH-WORKING ${browserName} ${JSON.stringify({ n, sort: as, mount, paint: read.paint, settled: read.settled, from: read.from, draws: read.draws, toMount: read.toMount, task: read.task, wrote: read.wrote, quietMs: steered.gap, held: read.held })}`)
      // Not judged: with the click's time from the listener, the one other reading of its first frame.
      if (read.from === 'listener') console.log(`SWITCH-WORKING ${browserName} ${n} click to first frame: lower bound ${read.paint} ms (from the listener, without the wait before the handler), upper bound ${Math.round(upperFromAnchor(read.paintAt, sentAt))} ms (from the page's performance.now() read just before page.mouse.click, so it counts that read's way back to the test and the tool's dispatch; both ends on the page's clock, within ${COARSE_MS} ms of its rounding)`)
      if (read.draws.TasksProvider !== 1 || read.draws.OrgPage !== 1) {
        const wrote = read.wrote.map((x) => `line ${x.line} at ${x.ms} ms`).join(', ') || 'none'
        redone.push(`switch ${n} (${as}): the task provider drew ${read.draws.TasksProvider} times and Org's page ${read.draws.OrgPage} times up to Org's mount at ${mount} ms; lines' seconds written before it: ${wrote}; reached the page: ${heardLine(read.heard, read.at)}`)
      }
      // The task that mounts Org. First that it was read at all: the mount heard, every commit
      // after it walked, and the counters alive (each of Org's chats ran its body to mount).
      const { task, toMount } = read
      const bodies = toMount.SessionPanelBody ?? 0
      if (task.commits < 1 || task.rendered.length !== task.commits - 1 || task.rendered.includes(-1) || bodies < ORG_CHATS) {
        unread.push(`switch ${n}: ${task.commits} commits heard from the mount on, ${task.rendered.length} of them read (${task.rendered.join(', ')}), ${bodies} runs of the panel bodies up to the mount`)
      } else {
        const held: Array<[string, number, number]> = [
          ['commits in the task that mounts Org', task.commits, MOUNT_TASK.commits],
          ['components rendered again after the mount, in its task', task.rendered.reduce((a, b) => a + b, 0), MOUNT_TASK.rendered],
          ...Object.entries(MOUNT_TASK.draws).map(([name, most]): [string, number, number] => [`draws of ${name} after the mount, in its task`, task.draws[name] ?? 0, most]),
          ['runs of the panel bodies from the click to the mount', bodies, BODIES_TO_MOUNT],
        ]
        for (const [what, got, most] of held) if (got > most) over.push(`switch ${n}: ${what}: ${got}, at most ${most}`)
        // Which components they are, once a run: the sum alone names no change that added some.
        if (held[1]![1] > held[1]![2] && !partsSaid) {
          partsSaid = true
          over.push(`switch ${n}: rendered again after the mount, by part: ${Object.entries(task.by).sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([name, k]) => `${name} ${k}`).join(', ')}`)
        }
      }
      // What the page holds on Org now the switch is over.
      const left = read.held
      if (!left) unread.push(`switch ${n}: no commit was heard to read the page's hook queues from`)
      else if (left.queues > mayHold.queues || left.updates > mayHold.updates) {
        const places = Object.entries(left.by).sort(([a, x], [b, y]) => y[0] - x[0] || y[1] - x[1] || a.localeCompare(b)).slice(0, 40)
          .map(([place, [queues, updates]]) => `${place} ${queues}${updates > queues ? ` (${updates} updates)` : ''}`).join(', ')
        holding.push(`switch ${n}: ${left.queues} hook queues hold ${left.updates} updates React has not rendered (at most ${mayHold.queues} and ${mayHold.updates}); by part and hook place: ${places}`)
      }
      await backHome()
    }

    const heldPushes = await page.evaluate(() => (window as unknown as { __heldPushes: Record<string, number> }).__heldPushes)
    console.log(`SWITCH-WORKING ${browserName} sum ${JSON.stringify({ switches, sorted, redone: redone.length, unread: unread.length, over: over.length, holding: holding.length, heldPushes })}`)

    // Soft: a red here still lets the checks below say what they found in the same run.
    expect.soft(unread, 'every switch\'s mount is heard, each later commit of its task is read, and Org\'s chats\' bodies are counted').toEqual([])
    expect.soft(over, 'the task that mounts Org holds no more than MOUNT_TASK, and Org\'s chats run their bodies once each on the way to the mount').toEqual([])
    expect.soft(holding, 'on Org once a switch is over, the page holds no more unrendered updates in its hook queues than HELD_AT_REST').toEqual([])
    expect(sorted.turning, 'switches with a line\'s second due inside their render: the lab put too few there to judge by').toBeGreaterThanOrEqual(TURNING_MIN)
    expect(redone, 'the task provider and Org\'s page draw once each from the click to the commit that mounts Org, whatever second turns meanwhile').toEqual([])

    // The clocks woke: back on Home every line's second turns again.
    expect(await watchLines(page), 'the working lines on Home').toBe(HOME_COLUMNS.length)
    const since = await page.evaluate(() => performance.now())
    await expect.poll(() => page.evaluate((t) => {
      const wrote = (window as unknown as { __lineWrote: Array<{ line: number; at: number }> }).__lineWrote.filter((x) => x.at >= t)
      return new Set(wrote.filter((x) => wrote.filter((y) => y.line === x.line).length >= 2).map((x) => x.line)).size
    }, since), { timeout: 15_000, message: 'working lines whose second turned twice once the switches were over' }).toBe(HOME_COLUMNS.length)
    for (const text of await page.locator(LINE).allTextContents()) expect(text, 'a working line reads its seconds, then its tokens').toMatch(/^(· )?\d+s( · \S+ tokens)?$/)
  })
}
