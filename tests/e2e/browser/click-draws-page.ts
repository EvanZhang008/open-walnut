/**
 * The heavy lab page with its draw counters on, for the specs that read what a click draws
 * (click-draws-heavy.spec.ts, click-draws-random.spec.ts): Home with four long working chats,
 * about 1,200 tasks, an org of Main and six VPs with Main's chat and two chats pinned beside it
 * (heavy-page.ts), the production bundle. Beside the counts the page keeps why each chat panel's
 * body ran and what reached it from the server (watchBodyRuns), for a step that is over its limit.
 */
import { expect, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answerConfig, loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { keepTaskFramesTo } from './task-list-stub'
import { census, drawWholeChats, heavyOrg, pinBesideMain, withOrgWork } from './heavy-page'
import { HEAVY_HOME_SESSIONS, HEAVY_MAIN_SESSION, HEAVY_PIN_SESSIONS, HEAVY_SESSIONS, heavyTaskOf } from './heavy-page-fixture'
import { DENSE_SESSION } from './threads-fixture'
import { installEventStart, type EventStartFrom, type EventStartPage } from './event-start'

export type Counts = Record<string, number>

const TASKS = 1169
export const HOME_COLUMNS = [DENSE_SESSION, ...HEAVY_HOME_SESSIONS]
/** Closed chats the taskbar keeps under Recent: two pills, the third behind "1 more". */
export const RECENT = [HEAVY_MAIN_SESSION, ...HEAVY_PIN_SESSIONS]

/**
 * The panel count is answered for this page alone (answerConfig): the fixture's shared value is
 * never written, so this spec holds no panel count lock (panel-count-lock.ts).
 */
const PANEL_COUNT_KEY = 'session_panels'


/**
 * The tasks of the chats this page shows: Home's four, Main's, and the two pinned beside it (the
 * dense session's task is threads-fixture.ts's). The fixture server seeds each in progress with a
 * stopped session (threads-fixture.ts fixtureTask, fixtureRecord), and the server hands such a
 * task back by itself: ten minutes after the task's last write its reconciler moves it to
 * NEED_ACTION and unread (src/core/session-health-monitor.ts RECONCILE_GRACE_MS). Seeded when the
 * server starts, all of them change at its tenth minute, in the middle of whatever test runs then;
 * a page opened later finds its chats unread, and the first click in an unread chat marks it read
 * and draws it (web/src/components/sessions/SessionPanel.tsx markRead). By the server's age alone
 * a walk's task link step ran the body of the chat that holds the link.
 *
 * So this page answers these rows itself: as seeded, in progress and read, in every read of the
 * list and of one task, and the server's frames about them never reach it (openHeavyHome). Every
 * other task's rows and frames are the real server's. `chatTasksOffSeed` holds that this works.
 */
export const CHAT_TASKS: readonly string[] = ['pw-task-threads-dense', ...HEAVY_SESSIONS.map(heavyTaskOf)]
const CHAT_TASK_IDS: ReadonlySet<string> = new Set(CHAT_TASKS)
const SEEDED = { status: 'in_progress', phase: 'IN_PROGRESS', unread: false }
const asSeeded = <T extends { id: string }>(task: T): T => (CHAT_TASK_IDS.has(task.id) ? { ...task, ...SEEDED } : task)

/** A task of the list that a chat on Home links to (a task link is drawn for an id shaped as a real one). */
export const LINK_TASK = { id: 'gardenb1-0a01', title: 'Water the bean bed' }

/** LINK_TASK's row as the list answers it, with `change` laid over it (a frame about it carries the whole row). */
export const linkTaskRow = (change: Record<string, unknown> = {}): Record<string, unknown> & { id: string } => ({
  id: LINK_TASK.id, title: LINK_TASK.title, status: 'todo', phase: 'TODO', priority: 'none', project: 'Project 1', source: 'local',
  description: '', summary: '', note: '', subtasks: [], tags: [], session_ids: [], ...change,
})

/** A chat history's draw count key, a home column's panel body's, and a chat's message rows' (web/src/utils/render-count.ts). */
export const chatKey = (sid: string) => `SessionChatHistory@${sid}`
export const bodyKey = (sid: string) => `SessionPanelBody@home-column/${sid}`
export const ROWS_KEY = 'SessionMessageBubble@'

function denseTasks(n: number): Array<Record<string, unknown>> {
  const at = new Date().toISOString()
  return Array.from({ length: n }, (_, i) => ({
    id: `draws-${i}`, title: `Review item ${i}: ${'a deliberately long task title '.repeat(i % 6 === 0 ? 4 : 1)}`,
    status: i < n * 0.84 ? 'done' : i < n * 0.86 ? 'in_progress' : 'todo',
    phase: i < n * 0.84 ? 'COMPLETE' : i < n * 0.86 ? 'IN_PROGRESS' : 'TODO',
    priority: 'none', project: i % 61 === 60 ? '' : `Project ${i % 61}`,
    source: 'local', created_at: at, updated_at: at,
    description: 'x'.repeat(i % 7 === 0 ? 1200 : 80), summary: 's'.repeat(200), note: 'n'.repeat(i % 5 === 0 ? 3000 : 100),
    subtasks: [], tags: ['a', 'b'], session_ids: [],
  }))
}

/** One trusted click as the page timed it (`instrument`). */
export interface ClickRecord {
  at: number
  /** Its first frame drawn, then its work settled: ms from the click, -1 until then. */
  paint: number
  settled: number
  /** Where the click's time was read (event-start.ts): from 'listener' the two are lower bounds. */
  from: EventStartFrom
  /** The first frame on the page's clock, for an upper bound in a spec that sends the click itself (event-start.ts upperFromAnchor). */
  paintAt: number
  before: Record<string, number>
}

/** The draw counters on, and each trusted click timed in the page: its first frame, then its work settled. */
export async function instrument(page: Page): Promise<void> {
  await installEventStart(page)
  await page.addInitScript(() => {
    const w = window as unknown as EventStartPage & { __walnutRenderCounts: Record<string, number>; __clicks: ClickRecord[]; __hear?: (what: string) => void }
    w.__walnutRenderCounts = {}
    w.__clicks = []
    const task = (cb: () => void) => { const c = new MessageChannel(); c.port1.onmessage = () => cb(); c.port2.postMessage(0) }
    document.addEventListener('click', (e) => {
      if (!e.isTrusted) return
      const { t0, from } = w.__walnutEventStart(e)
      const out: ClickRecord = { at: performance.now(), paint: -1, settled: -1, from, paintAt: -1, before: { ...w.__walnutRenderCounts } }
      w.__clicks.push(out)
      requestAnimationFrame(() => task(() => {
        const painted = performance.now()
        out.paint = Math.round(painted - t0)
        out.paintAt = painted
        let prev = painted
        let busy = painted
        const frame = () => {
          const at = performance.now()
          if (at - prev > 50) busy = at
          prev = at
          if (at - busy >= 150 || at - t0 > 5_000) { out.settled = Math.round(busy - t0); return }
          requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
      }))
    }, true)

    // The app's socket, kept for a frame the spec plays as the server's (`frameRead`). Subclassed
    // before any route is set: Playwright's route then opens its server side through this class,
    // so a frame dispatched on it goes the way a server's does (task-list-stub.ts).
    const Native = window.WebSocket
    let socket: WebSocket | null = null
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        if (new URL(String(url), window.location.href).pathname !== '/ws') return
        socket = this
        // Each frame of the server's by its name, for the record of what reached the page (watchBodyRuns).
        this.addEventListener('message', (ev) => {
          const text = typeof ev.data === 'string' ? ev.data.slice(0, 240) : ''
          const type = /"type":"([^"]+)"/.exec(text)?.[1]
          const name = type === 'event' ? /"name":"([^"]+)"/.exec(text)?.[1] : undefined
          w.__hear?.(name ? `push ${name}` : `socket ${type ?? 'frame'}`)
        })
      }
    }
    // The frame played, then every animation frame watched until the page is at rest again.
    ;(window as unknown as { __play: (name: string, data: Record<string, unknown>) => Promise<unknown> }).__play = (name, data) => new Promise((done) => {
      if (!socket) { done({ error: 'the app opened no socket' }); return }
      const before = { ...w.__walnutRenderCounts }
      const moved = () => Object.entries(w.__walnutRenderCounts).some(([k, v]) => v !== (before[k] ?? 0))
      const t0 = performance.now()
      socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name, seq: 1, data }) }))
      let prev = t0
      let busy = t0
      let block = 0
      let drew = -1
      const frame = () => {
        const at = performance.now()
        block = Math.max(block, at - prev)
        if (at - prev > 50) busy = at
        if (drew < 0 && moved()) drew = at
        prev = at
        // At rest: no block for 150 ms, a second after the frame was played (it reaches the app through the route).
        if ((at - busy >= 150 && at - t0 >= 1_000) || at - t0 > 8_000) {
          const draws: Record<string, number> = {}
          for (const [k, v] of Object.entries(w.__walnutRenderCounts)) { const d = v - (before[k] ?? 0); if (d > 0) draws[k] = d }
          done({ shown: drew < 0 ? -1 : Math.round(drew - t0), settled: Math.round(busy - t0), block: Math.round(block), draws })
          return
        }
        requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
  })
}

/**
 * One commit after a chat panel's body ran: which chat, how often, and what the body holds that
 * differs from its commit before. All of `props`, `hooks`, `ctx` empty and `memos` 0: the body ran
 * and holds what it held (a value set again as it was, or a run React threw away unfinished).
 */
export interface BodyRun {
  /** The body's place and session, as in its count key (`bodyKey`): `home-column/<session>`. */
  chat: string
  /** The chat's body count at this commit, and how many of those runs are new since its commit before. */
  count: number
  runs: number
  /** The page's clock at the commit, ms. */
  at: number
  /** No commit before to compare with: the body was mounted. */
  mounted: boolean
  /** The props that are another value. */
  props: string[]
  /** The hook slots that are another value (a state, a store's snapshot), by their place in the body's
   *  hooks in call order, with the two slots before and after each: what tells which hook it is. */
  hooks: string[]
  /** The contexts read whose value is another, and the keys that differ in it. */
  ctx: string[]
  /** Memos that gave another value: they follow a change, they are not one. */
  memos: number
  /** The read itself failed. */
  error?: string
}

/** An answer or a push that reached the page: when (the page's clock, ms) and what. */
export interface Heard { at: number; what: string }

/**
 * Why a chat panel's body ran, kept in the page for `bodyRuns`; and every answer to a request of
 * the page and every frame of its socket, for `heardSince`.
 *
 * A count says a body ran, not what for. React calls a page's `__REACT_DEVTOOLS_GLOBAL_HOOK__` at
 * every commit, in the production bundle too. At a commit after any chat panel's body ran, each
 * body's fiber is read (its props, the value of every hook in call order, every context it reads)
 * and compared with the read before: what differs is what the run was for. A body is known by its
 * own source (the name it counts itself under, web/src/utils/render-count.ts), and one chat's from
 * the next by the place and the session in its props.
 *
 * It adds a walk of the page's fibers to each commit a body ran in: the times a spec prints for
 * such a step hold it. Its counts do not move.
 */
async function watchBodyRuns(page: Page): Promise<void> {
  await page.addInitScript(() => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const w = window as any
    const RUNS: any[] = []
    const HEARD: Array<{ at: number; what: string }> = []
    w.__bodyRuns = RUNS
    w.__heard = HEARD
    const now = () => Math.round(performance.now() * 10) / 10
    w.__hear = (what: string) => { HEARD.push({ at: now(), what }); if (HEARD.length > 400) HEARD.splice(0, 100) }

    // Every answer to a request of the page, when its head arrives (the socket's frames: instrument).
    const nativeFetch = window.fetch.bind(window)
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      let what = ''
      try {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href)
        const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase()
        what = `${method} ${url.pathname}${url.search.slice(0, 60)}`
      } catch { /* not a URL */ }
      const answer = nativeFetch(input, init)
      if (what) answer.then((res) => w.__hear(`answer ${res.status} to ${what}`), () => w.__hear(`no answer to ${what}`))
      return answer
    }) as typeof window.fetch

    const NAME = 'SessionPanelBody'
    const named = new WeakMap<object, boolean>()
    /** A function component (plain, or under a plain memo) whose source counts itself as a chat panel's body. */
    const isBody = (fiber: any): boolean => {
      if (fiber.tag !== 0 && fiber.tag !== 15) return false
      const fn = fiber.type
      if (typeof fn !== 'function') return false
      let hit = named.get(fn)
      if (hit === undefined) {
        let src = ''
        try { src = Function.prototype.toString.call(fn) } catch { /* no source */ }
        hit = src.includes(`"${NAME}"`) || src.includes(`'${NAME}'`)
        named.set(fn, hit)
      }
      return hit && typeof fiber.memoizedProps?.sessionId === 'string' && typeof fiber.memoizedProps?.viewPlace === 'string'
    }
    const bodies = (root: any): any[] => {
      const out: any[] = []
      const stack = [root.current]
      for (let n = 0; stack.length && n < 900_000; n++) {
        const f = stack.pop()
        if (!f) continue
        if (isBody(f)) out.push(f)
        if (f.sibling) stack.push(f.sibling)
        if (f.child) stack.push(f.child)
      }
      return out
    }
    const brief = (v: any): string => {
      if (v === null || v === undefined) return String(v)
      const t = typeof v
      if (t === 'string') return JSON.stringify(v.length > 48 ? `${v.slice(0, 48)}...` : v)
      if (t === 'number' || t === 'boolean') return String(v)
      if (t === 'function') return 'fn'
      if (Array.isArray(v)) return `array(${v.length})`
      if (v instanceof Map || v instanceof Set) return `${v.constructor.name}(${v.size})`
      if (v instanceof Element) return `<${v.tagName.toLowerCase()}${typeof v.className === 'string' && v.className.trim() ? `.${v.className.trim().split(/\s+/).slice(0, 2).join('.')}` : ''}>`
      try { return `{${Object.keys(v).slice(0, 8).join(',')}}` } catch { return 'object' }
    }
    const read = (fiber: any) => {
      const hooks: any[] = []
      for (let h = fiber.memoizedState, i = 0; h && i < 3000; h = h.next, i++) hooks.push(h.memoizedState)
      const ctx: any[] = []
      for (let d = fiber.dependencies?.firstContext, i = 0; d && i < 300; d = d.next, i++) ctx.push(d.memoizedValue)
      return { props: fiber.memoizedProps ?? {}, hooks, ctx }
    }
    // An effect's record and a memo's [value, deps] are new on most draws: they follow a change, they are not one.
    const isEffect = (v: any) => !!v && typeof v === 'object' && 'create' in v && 'deps' in v
    const isMemo = (v: any) => Array.isArray(v) && v.length === 2 && (v[1] === null || Array.isArray(v[1]))
    /** A slot beside a changed one, by its kind: a ref reads `{current}`, a state its value. */
    const slot = (hooks: any[], i: number): string => {
      if (i < 0 || i >= hooks.length) return 'none'
      const v = hooks[i]
      return isEffect(v) ? 'effect' : isMemo(v) ? `memo ${brief(v[0])}` : brief(v)
    }
    /** The keys of two objects (or the places of two lists) whose values are not the same one. */
    const differing = (a: any, b: any): string => {
      const keyed = (v: any) => !!v && typeof v === 'object' && !(v instanceof Map || v instanceof Set || v instanceof Element)
      if (!keyed(a) || !keyed(b)) return ''
      const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k])
      return keys.length ? `, differs in ${keys.slice(0, 10).join(',')}${keys.length > 10 ? ` and ${keys.length - 10} more` : ''}` : ', the same in every key'
    }
    type Read = ReturnType<typeof read>
    const why = (was: Read | undefined, cur: Read) => {
      if (!was) return { mounted: true, props: [], hooks: [], ctx: [], memos: 0 }
      const props = Object.keys({ ...was.props, ...cur.props }).filter((k) => was.props[k] !== cur.props[k])
      const hooks: string[] = []
      let memos = 0
      let more = 0
      for (let i = 0; i < Math.max(was.hooks.length, cur.hooks.length); i++) {
        const a = was.hooks[i]
        const b = cur.hooks[i]
        if (a === b || isEffect(a) || isEffect(b)) continue
        if (isMemo(a) || isMemo(b)) { if (a?.[0] !== b?.[0]) memos++; continue }
        if (hooks.length >= 12) { more++; continue }
        hooks.push(`#${i} of ${cur.hooks.length} ${brief(a)} -> ${brief(b)}${differing(a, b)} [before it: ${slot(cur.hooks, i - 2)}, ${slot(cur.hooks, i - 1)}; after it: ${slot(cur.hooks, i + 1)}, ${slot(cur.hooks, i + 2)}]`)
      }
      if (more) hooks.push(`and ${more} more`)
      const ctx: string[] = []
      for (let i = 0; i < Math.max(was.ctx.length, cur.ctx.length); i++) {
        const a = was.ctx[i]
        const b = cur.ctx[i]
        if (a !== b) ctx.push(`#${i} ${brief(a)} -> ${brief(b)}${differing(a, b)}`)
      }
      return { mounted: false, props, hooks, ctx, memos }
    }
    /** The read before, by fiber (either of its two), and each chat's body count at its commit before. */
    const held = new WeakMap<object, Read>()
    const counted = new Map<string, number>()
    let walkedAt = 0
    const roots = new Set<any>()
    // What each chat panel's body holds of its task now (chatTasksHeld): the rows among its hooks'
    // values that name the chat's session. Read from the body, so it is what the chat draws from.
    w.__bodyTasks = () => {
      const out: Array<{ chat: string; rows: Array<{ id: string; phase: string; status: string; unread: boolean }> }> = []
      for (const root of roots) for (const f of bodies(root)) {
        const sid = f.memoizedProps.sessionId
        const rows = read(f).hooks.filter((v) => !!v && typeof v === 'object' && typeof v.id === 'string' && typeof v.phase === 'string'
          && (v.session_id === sid || (Array.isArray(v.session_ids) && v.session_ids.includes(sid))))
        out.push({ chat: `${f.memoizedProps.viewPlace}/${sid}`, rows: rows.map((v) => ({ id: v.id, phase: v.phase, status: String(v.status), unread: !!v.unread })) })
      }
      return out
    }
    const hook = {
      supportsFiber: true, renderers: new Map(), inject: () => 1, checkDCE: () => {}, onScheduleFiberRoot: () => {},
      onCommitFiberUnmount: () => {}, onPostCommitFiberRoot: () => {}, setStrictMode: () => {},
      onCommitFiberRoot: (_id: number, root: any) => {
        roots.add(root)
        const counts = w.__walnutRenderCounts ?? {}
        const total = counts[NAME] ?? 0
        if (total === walkedAt) return
        try {
          const found = bodies(root)
          // Another root's commit (a widget of its own): the bodies that ran wait for their own.
          if (!found.length) return
          walkedAt = total
          for (const f of found) {
            const chat = `${f.memoizedProps.viewPlace}/${f.memoizedProps.sessionId}`
            const cur = read(f)
            const was = held.get(f) ?? (f.alternate ? held.get(f.alternate) : undefined)
            held.set(f, cur)
            if (f.alternate) held.set(f.alternate, cur)
            const count = counts[`${NAME}@${chat}`] ?? 0
            const before = counted.get(chat) ?? 0
            counted.set(chat, count)
            if (count !== before) RUNS.push({ chat, count, runs: count - before, at: now(), ...why(was, cur) })
          }
        } catch (e) { RUNS.push({ chat: '', count: 0, runs: 0, at: now(), mounted: false, props: [], hooks: [], ctx: [], memos: 0, error: String(e) }) }
        if (RUNS.length > 400) RUNS.splice(0, 100)
      },
    }
    if (!w.__REACT_DEVTOOLS_GLOBAL_HOOK__) w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook
    /* eslint-enable @typescript-eslint/no-explicit-any */
  })
}

/** Every commit recorded since the last call, in order; the record is emptied. */
export const bodyRuns = (page: Page): Promise<BodyRun[]> => page.evaluate(() => (window as unknown as { __bodyRuns: BodyRun[] }).__bodyRuns.splice(0))

/** What reached the page from `since` on (the page's clock, ms). */
export const heardSince = (page: Page, since: number): Promise<Heard[]> => page.evaluate((t) => (window as unknown as { __heard: Heard[] }).__heard.filter((h) => h.at >= t), since)

/** The page's clock, ms: what `BodyRun.at` and `Heard.at` are read on. */
export const pageClock = (page: Page): Promise<number> => page.evaluate(() => performance.now())

/** One recorded commit as a line: the chat, its runs, when from `since` (the page's clock, ms), and what it ran for. */
export function ranLine(r: BodyRun, since: number): string {
  if (r.error) return `the read of the bodies failed: ${r.error}`
  const what = r.mounted ? ['mounted'] : [
    r.props.length ? `props ${r.props.join(', ')}` : '',
    r.hooks.length ? `hooks ${r.hooks.join(' | ')}` : '',
    r.ctx.length ? `contexts ${r.ctx.join(' | ')}` : '',
    r.memos ? `${r.memos} memo(s) gave another value` : '',
  ].filter(Boolean)
  return `${r.chat} ran its body ${r.runs} time(s), committed at ${Math.round(r.at - since)} ms: ${what.join('; ') || 'nothing it holds differs (a value set again as it was, or a run thrown away unfinished)'}`
}

/** What reached the page, as one line: each with how long after `since`. */
export const heardLine = (heard: Heard[], since: number): string => heard.map((h) => `${Math.round(h.at - since)} ms ${h.what}`).join(' | ') || 'nothing'

/** A chat panel on the page and the task rows its body holds: see `chatTasksHeld`. */
export interface ChatTask { chat: string; rows: Array<{ id: string; phase: string; status: string; unread: boolean }> }

/** Every chat panel on the page with the rows of its task that its body holds (watchBodyRuns reads them from the body). */
export const chatTasksHeld = (page: Page): Promise<ChatTask[]> => page.evaluate(() => (window as unknown as { __bodyTasks: () => ChatTask[] }).__bodyTasks())

/** What `chatTasksOffSeed` must answer, as a spec says it. */
export const CHAT_TASKS_RULE = 'every chat on the lab page holds its task as seeded, in progress and read, whatever the server made of it (click-draws-page.ts CHAT_TASKS)'

/**
 * The check of this page's hold on its chats' tasks (CHAT_TASKS): what is wrong with it, nothing
 * when it holds. Every chat panel on the page must hold its task as seeded, in progress and read.
 * Beside it the same tasks are read straight from the server (not through this page's routes) and
 * printed: past the server's tenth minute they say NEED_ACTION and unread there, and a page that
 * shows that has lost its isolation. It is red here, by name, and not in a step that reads a
 * chat's draws. Home's four chats must be among those read: a check that reads nothing holds
 * nothing.
 */
export async function chatTasksOffSeed(page: Page, when: string): Promise<string[]> {
  const held = await chatTasksHeld(page)
  const server = await Promise.all(CHAT_TASKS.map(async (id) => {
    const res = await page.request.get(`/api/tasks/${id}`)
    const task = res.ok() ? (await res.json() as { task?: { phase?: string; unread?: boolean } }).task : undefined
    return { id, phase: task?.phase ?? `no answer (${res.status()})`, unread: !!task?.unread }
  }))
  const moved = server.filter((t) => t.phase !== SEEDED.phase || t.unread)
  const wrong: string[] = []
  const home = held.filter((c) => c.chat.startsWith('home-column/'))
  if (home.length < HOME_COLUMNS.length) wrong.push(`${home.length} chat(s) of Home were read, of ${HOME_COLUMNS.length}`)
  for (const c of held) {
    if (c.rows.length === 0) wrong.push(`${c.chat} holds no row of its task`)
    for (const r of c.rows) if (r.phase !== SEEDED.phase || r.unread) wrong.push(`${c.chat} holds ${r.id} as ${r.phase}${r.unread ? ', unread' : ''}`)
  }
  console.log(`CLICK-DRAWS-PINNED ${when} | the server holds ${moved.length} of ${server.length} of the chats' tasks no longer as seeded ${JSON.stringify(moved)} | the page: ${held.length} chat(s) read, ${wrong.length} wrong ${JSON.stringify(wrong)}`)
  return wrong
}

/** What a frame from the server costs the page: see `frameRead`. */
export interface FrameRead { shown: number; settled: number; block: number; draws: Counts }

/**
 * One event frame played as the server's (`task:updated` for a task renamed on another device),
 * and what the page did for it, read in the page from every animation frame until it is at rest:
 *  - `draws`: how often each counted component's body ran;
 *  - `block`: the longest time between two frames, ms: how long the page stood still for it
 *    (about 16 when it did not);
 *  - `shown`: ms from the frame played to the first frame after anything counted drew (-1: nothing
 *    drew), and `settled`: to the end of the last block over 50 ms. Both hold the frame's way
 *    through the route, a few ms.
 */
export async function frameRead(page: Page, name: string, data: Record<string, unknown>): Promise<FrameRead> {
  await idle(page)
  const read = await page.evaluate(([n, d]) => (window as unknown as { __play: (name: string, data: unknown) => Promise<FrameRead & { error?: string }> }).__play(n as string, d), [name, data] as const)
  if (read.error) throw new Error(read.error)
  await idle(page)
  return read
}

/** Until the main thread has been free of blocks over 50 ms for 600 ms (cap 10 s). */
export async function idle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((done) => {
    const until = performance.now() + 10_000
    let free = performance.now()
    let last = performance.now()
    const tick = () => {
      const now = performance.now()
      if (now - last > 50) free = now
      last = now
      if (now - free >= 600 || now > until) { done(); return }
      setTimeout(tick, 0)
    }
    setTimeout(tick, 0)
  }))
}


/**
 * At rest: idle, and then no counted component drew while three frames and 500 ms went by (cap
 * 10 s). A step's draws are read here, never at idle alone: a size observer reads a frame after the
 * layout it follows, and what it then sets is drawn after the main thread went quiet. Read at
 * idle, such a draw fell into the next step and was held against a click that had no part in it
 * (WebKit, 2026-12-18: a chat's second draw for the task panel hidden, counted under the Back
 * that followed).
 */
export async function rest(page: Page): Promise<void> {
  await idle(page)
  await page.evaluate(() => new Promise<void>((done) => {
    const counts = (window as unknown as { __walnutRenderCounts: Record<string, number> }).__walnutRenderCounts
    const total = () => Object.values(counts).reduce((a, b) => a + b, 0)
    const until = performance.now() + 10_000
    let last = total()
    let since = performance.now()
    let frames = 0
    const tick = () => {
      const now = performance.now()
      const n = total()
      if (n !== last) { last = n; since = now; frames = 0 }
      if ((now - since >= 500 && frames >= 3) || now > until) { done(); return }
      // A frame, then a task of its own: what the frame's observers set has been drawn by then.
      requestAnimationFrame(() => { frames++; setTimeout(tick, 0) })
    }
    tick()
  }))
}

/**
 * What the task panel shown or hidden draws in each chat on Home, at most. The chats get wider or
 * narrower and their title wraps or fits again, so it is theirs to draw for (the body holds the
 * title row's band, useTitleRowTight.ts); that it takes a body run and two of the history is not
 * fixed yet. A ratchet at what each engine was measured to do on 2026-12-18, the same before and
 * after the change these specs came with: more fails, and the numbers come down with the fix.
 *  - Chromium: the body once, the history twice, shown or hidden.
 *  - WebKit: the same when the panel is shown; hidden, the body twice (4 hides of 4 on the front
 *    end as it was before this branch, 3 of 4 after). A record of how it is, not a number to keep:
 *    the aim is once, as in Chromium, and it belongs to the work on the task panel's toggle.
 */
export const toggleDraws = (browserName: string, hides: boolean): { body: number; history: number } =>
  ({ body: browserName === 'webkit' && hides ? 2 : 1, history: 2 })

/** One chat's title row as the page held it at some moment: the attributes the panel's body sets from what it measured. */
export interface HeaderSeen { chat: number; fit: string; band: string; bandPx: string }

/**
 * Starts a record of every state each Home chat's title row goes through (its fit and its band,
 * web/src/components/sessions/useTitleRowTight.ts); `headersSeen` ends it and gives the record, in
 * order. Two states of one chat for one click are two runs of its body.
 */
export async function watchHeaders(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __headerTrail?: Array<{ chat: number; fit: string; band: string; bandPx: string }>; __headerWatch?: MutationObserver }
    w.__headerWatch?.disconnect()
    const trail: Array<{ chat: number; fit: string; band: string; bandPx: string }> = []
    w.__headerTrail = trail
    const rows = [...document.querySelectorAll<HTMLElement>('.main-page-session-column .session-panel .session-panel-header-top')]
    const state = (row: HTMLElement, chat: number) => ({ chat, fit: row.getAttribute('data-header-fit') ?? '', band: row.getAttribute('data-title-band') ?? '', bandPx: row.style.getPropertyValue('--title-band') })
    const last = rows.map((row, chat) => JSON.stringify(state(row, chat)))
    const watch = new MutationObserver(() => {
      rows.forEach((row, chat) => {
        const now = state(row, chat)
        const text = JSON.stringify(now)
        if (text !== last[chat]) { last[chat] = text; trail.push(now) }
      })
    })
    for (const row of rows) watch.observe(row, { attributes: true, attributeFilter: ['data-header-fit', 'data-title-band', 'style'] })
    w.__headerWatch = watch
  })
}

export async function headersSeen(page: Page): Promise<HeaderSeen[]> {
  return page.evaluate(() => {
    const w = window as unknown as { __headerTrail?: Array<{ chat: number; fit: string; band: string; bandPx: string }>; __headerWatch?: MutationObserver }
    w.__headerWatch?.disconnect()
    return w.__headerTrail ?? []
  })
}

/** Every counted draw so far. */
export const countsNow = (page: Page): Promise<Counts> => page.evaluate(() => ({ ...(window as unknown as { __walnutRenderCounts: Record<string, number> }).__walnutRenderCounts }))

/** The counted draws an action makes, from before it until the page is at rest again. */
export async function drawsDuring(page: Page, act: () => Promise<void>): Promise<Counts> {
  await rest(page)
  const before = await countsNow(page)
  await act()
  await rest(page)
  const after = await countsNow(page)
  const out: Counts = {}
  for (const [k, v] of Object.entries(after)) { const d = v - (before[k] ?? 0); if (d > 0) out[k] = d }
  return out
}

/**
 * Home of the heavy page, open and at rest, with the counters on. The first home column's chat
 * ends with a link to LINK_TASK (its history answer is given one more sentence).
 * The spec serves the production bundle first (`await serveProductionBundle(page)`, in its own
 * text: tests/scripts/browser-spec-ratchets.test.ts reads it there for a spec that judges time).
 */
export async function openHeavyHome(page: Page, flags?: Record<string, boolean>): Promise<void> {
  const mode = { flags }
  const at = new Date().toISOString()
  const linked = linkTaskRow({ created_at: at, updated_at: at })
  const tasks = withOrgWork([...denseTasks(TASKS), linked, ...heavyOrg()])
  await isolateUiPrefs(page)
  await instrument(page)
  await watchBodyRuns(page)
  // One route for the panel count, the experiments and the taskbar's switch (answerConfig: a second
  // config route would answer instead of this one). Recent alone draws a taskbar only with it off.
  await answerConfig(page, { ui: { [PANEL_COUNT_KEY]: '4', taskbar_hide_recent_only: false }, ...(mode.flags ? { experimental: mode.flags } : {}) })
  await page.addInitScript((recent) => {
    if (sessionStorage.getItem('pw-click-draws-seeded')) return
    sessionStorage.setItem('pw-click-draws-seeded', '1')
    localStorage.setItem('walnut:taskbar-settings', JSON.stringify({ hideRecentOnly: false }))
    localStorage.setItem('open-walnut-layout:home-minimized', JSON.stringify({ v: 1, value: [] }))
    localStorage.setItem('open-walnut-layout:home-recent', JSON.stringify({ v: 1, value: recent }))
  }, RECENT)
  const ours = new Set<string>()
  await page.route('**/api/tasks?*', async (route) => {
    if (new URL(route.request().url()).pathname !== '/api/tasks') return route.continue()
    const real = await (await route.fetch()).json() as { tasks: Array<{ id: string }> }
    // The chats' own tasks as seeded, whatever the server made of them since (CHAT_TASKS).
    const list = [...real.tasks.map(asSeeded), ...tasks] as Array<{ id: string }>
    // And no frame about them reaches the page: keepTaskFramesTo drops a frame about a task outside `ours`.
    for (const t of list) if (!CHAT_TASK_IDS.has(t.id)) ours.add(t.id)
    await route.fulfill({ json: { ...real, tasks: list } })
  })
  // One of them read alone (a panel reads its task's heavy fields so): the same row.
  await page.route(/\/api\/tasks\/[^/?]+(\?|$)/, async (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() ?? '')
    if (route.request().method() !== 'GET' || !CHAT_TASK_IDS.has(id)) return route.continue()
    const res = await route.fetch()
    const body = await res.json() as { task?: { id: string } }
    await route.fulfill({ response: res, json: body.task ? { ...body, task: asSeeded(body.task) } : body })
  })
  await keepTaskFramesTo(page, ours)
  // One more sentence at the end of the first heavy chat: a link to LINK_TASK.
  await page.route(new RegExp(`/api/sessions/${HEAVY_HOME_SESSIONS[0]}/history(\\?|$)`), async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const body = await res.json() as { messages?: Array<{ role?: string; text?: unknown }> }
    const last = [...(body.messages ?? [])].reverse().find((m) => m.role === 'assistant' && typeof m.text === 'string' && m.text.length > 0)
    if (last) last.text = `${last.text as string}\n\nSee <task-ref id="${LINK_TASK.id}" label="${LINK_TASK.title}"/>.`
    await route.fulfill({ response: res, json: body })
  })
  await seedColumns(page, HOME_COLUMNS)
  await pinBesideMain(page)
  await loadHome(page)
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(REAL_PANEL)).toHaveCount(4, { timeout: 30_000 })
  await drawWholeChats(page)
  await expect.poll(async () => {
    const a = (await census(page)).nodes
    await page.waitForTimeout(1_500)
    return (await census(page)).nodes - a
  }, { timeout: 90_000, intervals: [500], message: 'Home stopped growing' }).toBe(0)
  // The page's opening is no step's: the record of the bodies' runs starts here.
  await bodyRuns(page)
  // A page that opens with a chat's task not as seeded reads another page than these specs describe.
  expect(await chatTasksOffSeed(page, 'Home open'), CHAT_TASKS_RULE).toEqual([])
}
