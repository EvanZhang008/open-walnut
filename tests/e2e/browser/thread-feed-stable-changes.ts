/**
 * The changes the feed probe makes while he reads a Threads list (thread-feed-stable.spec.ts): each
 * as the server would make it (an agent's write, his Acknowledge from another screen, a read after
 * a reconnect). `drives` names the thread change events (core/event-types.ts OrgThreadsChangedEvent
 * `kind`) whose writer the change calls through the server's own route: a new thread (`opened`), his
 * message filed (`filed`), a split (`split`), a move from another node (`moved`), a merge (`merged`),
 * a write to a card (`updated`). tests/web/thread-feed-stable-guard.test.ts reads them from source and
 * checks each change calls its kind's writer, so a new kind of write fails until the probe drives it
 * (or the guard names the kind it stands in for). `onScreen` says what a change is when the card it acts on is on screen
 * at the start: a row's own move to another group, a card's own growth (measured only, S5), or a
 * close (the close motion's). Invented garden data.
 */
import { expect, type Page } from '@playwright/test'
import { NEEDS, NET_ASK, STAMP, call, longReply, nodeThread, patchThread, sel, type Ctx, type Node } from './threads-hold-changes'

export interface Pick { id: string; group: string | null; top: number; height: number; above: string | null; aboveGroup: string | null; above2: string | null; open: string | null; openGroup: string | null; offMid: number }
/** `shown`: the card the change brought in (the probe checks where it is drawn: entersAbove). */
export interface Run { done: () => Promise<boolean>; cleanup?: () => Promise<void>; note?: () => string; shown?: string }
export type Kind = 'filed' | 'opened' | 'updated' | 'merged' | 'split' | 'answered' | 'swept' | 'moved' | 'below' | 'cards-read' | 'marked'
/** A change's context: the node read, and the other node of the probe's project (a move comes from it). */
export type FeedCtx = Ctx & { other: Node }
export interface Change {
  name: string
  drives: readonly Kind[]
  on: ReadonlyArray<'only' | 'pane' | 'org'>
  /** The card it acts on: the one above the middle row, the nearest tall card above it, the middle row itself, or a new one. */
  who: 'above' | 'open' | 'self' | 'any'
  onScreen?: 'own-move' | 'growth' | 'close'
  /** Where the view stands for it (default: the usual top and middle). */
  at?: 'boundary' | 'top'
  /**
   * Its card enters above every row he sees. At the very top, typing in no field, that card is drawn
   * there, in view, and what he sees goes down by it (web/src/components/org/shows-new-at-top.ts):
   * that cell checks the card is in view at the top, and its move is the rule's (not judged). Typing,
   * the cell is judged as every other: nothing moves.
   */
  entersAbove?: true
  /**
   * It brings a card into the list (wherever its place is). At the very top, typing in no field, EVERY
   * entering card is drawn at once and nothing waits behind a dot (useFeedHold.ts waitingIn, the same
   * rule): that cell checks the card is drawn and no dot holds it, and what it pushed is the rule's
   * (not judged). Scrolled down, or typing, the cell is judged as every other. Only for a change whose
   * card is always drawn as a card (one filed or split out of his own words is acknowledged as it
   * is made and draws none: those cells stay judged).
   */
  enters?: true
  prepare?: (c: FeedCtx) => Promise<void>
  run: (c: FeedCtx, p: Pick, surface: string) => Promise<Run | null>
}

/** A dot where cards wait to land (FeedDots.tsx), and the one at the top edge for a card for him that landed above. */
export const HELD_DOT = '[data-testid="thread-feed-dot"]'
export const TOP_DOT = '[data-testid="thread-feed-top-dot"]'
const keepOf = (group: string | null) => (group === 'needs' ? NEEDS : { state: 'answered' })
export const BASE_LINES = 4
export const shortReply = (group: string | null) => (group === 'needs' ? NET_ASK : longReply(1, BASE_LINES))
const replyIn = (c: Ctx, id: string) => c.page.locator(`${sel(c.box, id)} [data-testid="org-thread-reply"]`)
const sleep = (page: Page, ms: number) => page.waitForTimeout(ms)
export const lines = (k: number, count: number) => Array.from({ length: count }, (_, i) => `Row ${k}, note ${i + 1}: the soil is moist, the seedlings are up and the netting holds against the birds.`).join('\n')
const cardHeight = (page: Page, box: string, id: string) => page.locator(sel(box, id)).evaluate((e) => e.getBoundingClientRect().height).catch(() => NaN)

/** Every card waiting at a place is drawn: his click on each dot. */
export async function releaseHeld(page: Page, box: string): Promise<void> {
  for (let i = 0; i < 6; i++) {
    const dot = page.locator(`${box} ${HELD_DOT}`).first()
    if (!(await dot.count())) return
    await dot.evaluate((el) => (el as HTMLElement).click(), undefined, { timeout: 2_000 }).catch(() => undefined)
    await sleep(page, 150)
  }
}

// The writers, each through its own route (the guard checks each change of its kind calls one).
/** His chat message filed by the server (a new thread for it): kind `filed`. */
export async function fileHis(c: FeedCtx, text: string): Promise<string> {
  const r = await call<{ thread: { id: string } }>(c.request, 'post', `/api/v1/tasks/${c.node.task}/threads`, { text })
  return r.thread.id
}
/** One message of a thread taken out into a thread of its own: kind `split`. Answers the new thread's id. */
export async function splitOut(c: FeedCtx, from: string, message: string): Promise<string> {
  const r = await call<{ thread: { id: string } }>(c.request, 'post', `/api/v1/tasks/${c.node.task}/threads/${from}/split`, { message }, c.node.sid)
  return r.thread.id
}
/** A thread of the other node moved to this one: kind `moved`. */
export async function moveIn(c: FeedCtx, id: string): Promise<void> {
  await call(c.request, 'post', `/api/v1/tasks/${c.other.task}/threads/${id}/move`, { to: c.node.task, why: 'It belongs with this row.' }, c.other.sid)
}
/** A thread merged into another of this node: kind `merged`. */
export async function mergeInto(c: FeedCtx, id: string, into: string): Promise<void> {
  await call(c.request, 'patch', `/api/v1/tasks/${c.node.task}/threads/${id}`, { merge_into: into }, c.node.sid)
}
/** His message filed on a thread (so it has one to split out); answers its id. */
async function hisMessageOn(c: FeedCtx, thread: string, text: string): Promise<string> {
  await call(c.request, 'post', `/api/v1/tasks/${c.node.task}/threads`, { text, thread })
  const got = await (await c.request.get(`/api/v1/tasks/${c.node.task}/threads/${thread}`)).json() as { thread: { messages: Array<{ id: string; text: string }> } }
  return got.thread.messages.find((m) => m.text === text)!.id
}
/** Drawn, or waiting at its place behind a dot (the change landed; the list held it). */
const arrived = (c: Ctx, id: string) => async () => (await c.page.locator(sel(c.box, id)).count()) === 1 || (await c.page.locator(`${c.box} ${HELD_DOT}[data-ids*="${id}"]`).count()) > 0
const present = (c: Ctx, id: string) => async () => (await c.page.locator(sel(c.box, id)).count()) === 1
const gone = (c: Ctx, id: string) => async () => (await c.page.locator(sel(c.box, id)).count()) === 0
/** The section (a group, or a list of the plain layout) a card is drawn in, or null when it is not drawn. */
const sectionOf = (c: Ctx, id: string) => c.page.evaluate((s) => {
  const el = document.querySelector(s)?.closest<HTMLElement>('[data-testid="org-thread-group"], [data-testid^="org-thread-list"]')
  return el ? `${el.dataset.testid}:${el.dataset.group ?? el.dataset.show ?? ''}` : null
}, sel(c.box, id))
/** Gone from the section it is drawn in now: not drawn, or drawn in another (the plain layout's opened In progress). */
async function leaves(c: Ctx, id: string): Promise<() => Promise<boolean>> {
  const was = await sectionOf(c, id)
  return async () => { const now = await sectionOf(c, id); return now === null || now !== was }
}
/** Arrived, or (a thread of his in progress) counted in a group folded shut: the list read it, a moment to draw it. */
const listed = (c: Ctx, id: string) => {
  let since = 0
  return async () => {
    if (await arrived(c, id)()) return true
    const read = await c.page.evaluate(() => document.querySelectorAll('[data-testid="org-thread-group"]').length)
    since ||= read ? Date.now() : 0
    return since > 0 && Date.now() - since > 2_000
  }
}
/** The card back in its own group (a card that waits there is drawn by a click on its dot). */
export async function restoreIn(c: Ctx, id: string, group: string | null): Promise<void> {
  await patchThread(c, id, group === 'needs' ? { ...NEEDS, reply: NET_ASK } : { state: 'answered', reply: longReply(3) })
  await expect.poll(async () => { await releaseHeld(c.page, c.box); return present(c, id)() }, { timeout: 20_000 }).toBe(true)
}
async function ackHim(c: Ctx, id: string) {
  await patchThread(c, id, { close: 'acked' }, true)
  await expect.poll(() => c.page.locator(`${c.box} [data-testid="org-thread"][data-thread-id="${id}"]`).count(), { timeout: 15_000 }).toBe(0)
}
async function writeLive(c: Ctx, id: string, group: string | null, from: number, to: number, steps: number, tag: string) {
  for (let s = 1; s <= steps; s++) {
    await patchThread(c, id, { reply: `${tag}\n${lines(7, Math.round(from + ((to - from) * s) / steps))}`, ...keepOf(group) })
    await sleep(c.page, 140)
  }
}
/** How many extra lines make about 300 px more than the card has now (probed with 4 more, then put back). */
async function linesFor300(c: Ctx, id: string, group: string | null): Promise<number> {
  const h0 = await cardHeight(c.page, c.box, id)
  await patchThread(c, id, { reply: `Probe ${STAMP}\n${lines(7, BASE_LINES + 4)}`, ...keepOf(group) })
  await expect.poll(() => cardHeight(c.page, c.box, id), { timeout: 10_000 }).toBeGreaterThan(h0 + 20)
  await sleep(c.page, 400)
  const per = ((await cardHeight(c.page, c.box, id)) - h0) / 4
  await patchThread(c, id, { reply: shortReply(group), ...keepOf(group) })
  await expect.poll(() => cardHeight(c.page, c.box, id), { timeout: 10_000 }).toBeLessThan(h0 + 5)
  await sleep(c.page, 400)
  return Math.max(4, Math.round(300 / Math.max(per, 10)))
}
const grownTo = (c: Ctx, id: string, tag: string) => async () => (await replyIn(c, id).textContent({ timeout: 2_000 }).catch(() => ''))?.includes(tag) ?? false
const putBack = (c: Ctx, id: string, group: string | null) => async () => { await patchThread(c, id, { reply: shortReply(group), ...keepOf(group) }); await sleep(c.page, 900) }

let lastNeed = 8
let lastSplit = { from: '', message: '' }
let lastMove = ''
export const CHANGES: Change[] = [
  {
    name: 'a new thread arrives', drives: ['opened'], on: ['only', 'pane', 'org'], who: 'any', enters: true,
    run: async (c) => { const id = await nodeThread(c.request, c.node, 'needs'); return { done: arrived(c, id), shown: id, cleanup: () => ackHim(c, id) } },
  },
  {
    name: 'the end of one list and the start of the next in view, then a new thread arrives', drives: ['opened'], on: ['only', 'pane', 'org'], who: 'any', at: 'boundary',
    run: async (c, _p, surface) => { const id = await nodeThread(c.request, c.node, surface === 'pane' ? 'answered' : 'needs'); return { done: arrived(c, id), cleanup: () => ackHim(c, id) } },
  },
  {
    name: 'his chat message is filed as a thread of its own', drives: ['filed'], on: ['only', 'pane', 'org'], who: 'any',
    run: async (c) => { const id = await fileHis(c, `Should the ${STAMP} hedge be cut before the frost?`); return { done: listed(c, id), cleanup: () => ackHim(c, id) } },
  },
  {
    name: 'a message is split out of a thread into a thread of its own', drives: ['split', 'opened'], on: ['only', 'pane', 'org'], who: 'any',
    prepare: async (c) => {
      const from = await nodeThread(c.request, c.node, 'answered')
      lastSplit = { from, message: await hisMessageOn(c, from, `And the ${STAMP} compost, turn it this week?`) }
    },
    run: async (c) => {
      const id = await splitOut(c, lastSplit.from, lastSplit.message)
      return { done: listed(c, id), cleanup: async () => { await ackHim(c, id).catch(() => undefined); await ackHim(c, lastSplit.from).catch(() => undefined) } }
    },
  },
  {
    name: 'a thread arrives from another node (a move)', drives: ['moved', 'opened'], on: ['only', 'pane', 'org'], who: 'any', enters: true,
    prepare: async (c) => { lastMove = await nodeThread(c.request, c.other, 'answered') },
    run: async (c) => { await moveIn(c, lastMove); return { done: arrived(c, lastMove), shown: lastMove, cleanup: () => ackHim(c, lastMove) } },
  },
  {
    // An agent cannot close a thread he has not written to: the server closes it as his Acknowledge from another screen.
    name: 'a thread above is closed (his Acknowledge, from another screen)', drives: ['updated'], on: ['only', 'pane', 'org'], who: 'above', onScreen: 'close',
    run: async (c) => {
      await patchThread(c, c.target!, { close: 'acked' }, true)
      return { done: gone(c, c.target!), cleanup: async () => { await nodeThread(c.request, c.node, 'answered'); await releaseHeld(c.page, c.box) } }
    },
  },
  {
    name: 'a thread above is merged into another', drives: ['merged'], on: ['only', 'pane', 'org'], who: 'above', onScreen: 'close',
    run: async (c, p) => {
      const into = p.above2 && p.above2 !== c.target ? p.above2 : null
      if (!into) return null
      await mergeInto(c, c.target!, into)
      return { done: gone(c, c.target!), cleanup: async () => { await nodeThread(c.request, c.node, 'answered'); await releaseHeld(c.page, c.box) } }
    },
  },
  {
    name: 'a thread above moves to a group below (Waiting)', drives: ['updated'], on: ['only', 'pane', 'org'], who: 'above', onScreen: 'own-move',
    run: async (c) => { const left = await leaves(c, c.target!); await patchThread(c, c.target!, { state: 'pending' }); return { done: left, cleanup: () => restoreIn(c, c.target!, c.targetGroup) } },
  },
  {
    name: 'a card above grows 300 px (reply written live, 10 steps)', drives: ['updated'], on: ['only', 'pane', 'org'], who: 'open', onScreen: 'growth',
    run: async (c) => {
      const need = await linesFor300(c, c.target!, c.targetGroup)
      const h0 = await cardHeight(c.page, c.box, c.target!)
      let end = h0
      const task = (async () => { await writeLive(c, c.target!, c.targetGroup, BASE_LINES, BASE_LINES + need, 10, `Live ${STAMP}`); await sleep(c.page, 500); end = await cardHeight(c.page, c.box, c.target!) })()
      return { done: async () => { await task; return true }, note: () => `grew ${Math.round(end - h0)}px`, cleanup: putBack(c, c.target!, c.targetGroup) }
    },
  },
  {
    name: 'a card above shrinks 300 px (10 steps)', drives: ['updated'], on: ['only', 'pane', 'org'], who: 'open', onScreen: 'growth',
    prepare: async (c) => {
      lastNeed = await linesFor300(c, c.target!, c.targetGroup)
      await patchThread(c, c.target!, { reply: `Probe ${STAMP}\n${lines(7, BASE_LINES + lastNeed)}`, ...keepOf(c.targetGroup) })
      await sleep(c.page, 1200)
    },
    run: async (c) => {
      const h0 = await cardHeight(c.page, c.box, c.target!)
      let end = h0
      const task = (async () => { await writeLive(c, c.target!, c.targetGroup, BASE_LINES + lastNeed, BASE_LINES, 10, `Short ${STAMP}`); await sleep(c.page, 500); end = await cardHeight(c.page, c.box, c.target!) })()
      return { done: async () => { await task; return true }, note: () => `shrank ${Math.round(h0 - end)}px`, cleanup: putBack(c, c.target!, c.targetGroup) }
    },
  },
  {
    name: 'the row in the middle has its words rewritten longer', drives: ['updated'], on: ['only', 'pane', 'org'], who: 'self', onScreen: 'growth',
    run: async (c) => {
      const tag = `Longer ${STAMP}`
      await patchThread(c, c.target!, { reply: `${tag}\n${lines(8, 6)}`, ...keepOf(c.targetGroup) })
      return { done: grownTo(c, c.target!, tag), cleanup: putBack(c, c.target!, c.targetGroup) }
    },
  },
  {
    name: 'the row in the middle has its words rewritten shorter', drives: ['updated'], on: ['only', 'pane', 'org'], who: 'self', onScreen: 'growth',
    prepare: async (c) => { await patchThread(c, c.target!, { reply: `Longer ${STAMP}\n${lines(8, 6)}`, ...keepOf(c.targetGroup) }); await sleep(c.page, 1200) },
    run: async (c) => {
      const tag = `Shorter ${STAMP}`
      await patchThread(c, c.target!, { reply: tag, ...keepOf(c.targetGroup) })
      return { done: grownTo(c, c.target!, tag), cleanup: putBack(c, c.target!, c.targetGroup) }
    },
  },
  {
    name: 'the row in the middle moves to another group', drives: ['updated'], on: ['only', 'pane', 'org'], who: 'self', onScreen: 'own-move',
    run: async (c) => {
      const to = c.targetGroup === 'needs' ? 'answered' : 'needs'
      await patchThread(c, c.target!, { state: to, ...(to === 'needs' ? { ...NEEDS, reply: NET_ASK } : { reply: longReply(2) }) })
      const now = to === 'needs' ? 'needs' : 'read'
      const inNew = async () => (await c.page.locator(`${c.box} [data-testid="org-thread-group"][data-group="${now}"] [data-thread-id="${c.target}"]:not([data-copy])`).count()) === 1
      return { done: async () => (await inNew()) || (await c.page.locator(`${c.box} ${HELD_DOT}`).count()) > 0 || (c.box.includes('session-threads-body') && (await present(c, c.target!)())), cleanup: () => restoreIn(c, c.target!, c.targetGroup) }
    },
  },
  {
    name: 'a group head appears (Watching)', drives: ['updated'], on: ['only', 'pane', 'org'], who: 'above',
    run: async (c) => {
      await patchThread(c, c.target!, { watch: true })
      const head = async () => (await c.page.locator(`${c.box} [data-testid="org-thread"][data-copy="watching"][data-thread-id="${c.target}"]`).count()) === 1
        || (await c.page.locator(`${c.box} [data-testid="org-threads-watching"], ${c.box} [data-group="watching"]`).count()) > 0
      return {
        done: head,
        cleanup: async () => { await patchThread(c, c.target!, { watch: false }); await sleep(c.page, 900) },
      }
    },
  },
  {
    name: 'three changes within one second (a new thread, a card above grows, another above leaves)', drives: ['opened', 'updated'], on: ['only', 'pane', 'org'], who: 'above', onScreen: 'own-move',
    run: async (c, p) => {
      const tag = `Three ${STAMP}`
      const open = p.open ?? c.target!
      const second = p.above2
      const left = second && second !== open ? await leaves(c, second) : null
      const [fresh] = await Promise.all([
        nodeThread(c.request, c.node, 'needs'),
        patchThread(c, open, { reply: `${tag}\n${lines(9, 8)}`, ...keepOf(p.openGroup ?? c.targetGroup) }),
        second && second !== open ? patchThread(c, second, { state: 'pending' }) : Promise.resolve(null),
      ])
      return {
        done: async () => (await arrived(c, fresh)()) && (await grownTo(c, open, tag)()) && (!left || (await left())),
        cleanup: async () => {
          await ackHim(c, fresh)
          await patchThread(c, open, { reply: shortReply(p.openGroup ?? c.targetGroup), ...keepOf(p.openGroup ?? c.targetGroup) })
          if (second && second !== open) await restoreIn(c, second, p.aboveGroup)
          await sleep(c.page, 900)
        },
      }
    },
  },
  {
    name: 'the list is read again after a reconnect (a new thread and a grown card, missed while the link was down)', drives: ['opened', 'updated'], on: ['only', 'pane', 'org'], who: 'above', onScreen: 'growth',
    run: async (c, p) => {
      const url = `/api/v1/tasks/${c.node.task}/threads`
      const stale = await (await c.request.get(url)).text()
      const route = `**${url}`
      await c.page.route(route, (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: stale }) : r.continue()))
      const fresh = await nodeThread(c.request, c.node, 'needs')
      const grow = p.open ?? c.target!
      await patchThread(c, grow, { reply: `Reconnected ${STAMP}\n${lines(7, 7)}`, ...keepOf(p.openGroup ?? c.targetGroup) })
      await sleep(c.page, 800)
      await c.page.unroute(route)
      await c.page.evaluate(() => (window as Window & { holdTestSocket?: WebSocket }).holdTestSocket?.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name: '_ws:reconnected', data: {} }) })))
      return { done: arrived(c, fresh), cleanup: async () => { await ackHim(c, fresh); await patchThread(c, grow, { reply: shortReply(p.openGroup ?? c.targetGroup), ...keepOf(p.openGroup ?? c.targetGroup) }); await sleep(c.page, 900) } }
    },
  },
  {
    // The place is above every row he sees: the group that is drawn first is new. At the very top,
    // typing in no field, the card is drawn there in view (entersAbove); typing, the keeper holds the
    // very top too (useScrollAnchor `still`) and nothing moves.
    name: 'the first Needs you card arrives at the very top (the group was empty)', drives: ['opened', 'updated'], on: ['only', 'org'], who: 'any', at: 'top', entersAbove: true,
    prepare: async (c) => {
      lastNeeds = await needsOf(c)
      for (const id of lastNeeds) await patchThread(c, id, { state: 'answered', reply: longReply(2) })
      await expect.poll(async () => (await c.page.locator(`${c.box} [data-testid="org-thread-group"][data-group="needs"]`).count()), { timeout: 20_000 }).toBe(0)
    },
    run: async (c) => {
      const id = await nodeThread(c.request, c.node, 'needs')
      return { done: arrived(c, id), shown: id, cleanup: async () => {
        await ackHim(c, id)
        for (const n of lastNeeds) await patchThread(c, n, { ...NEEDS, reply: NET_ASK })
        await releaseHeld(c.page, c.box)
      } }
    },
  },
]

/** The node's open Needs you threads, none of them his to acknowledge yet. */
async function needsOf(c: Ctx): Promise<string[]> {
  const list = (await (await c.request.get(`/api/v1/tasks/${c.node.task}/threads`)).json()) as { threads: Array<{ id: string; state: string; closed?: unknown }> }
  return list.threads.filter((t) => t.state === 'needs' && !t.closed).map((t) => t.id)
}
let lastNeeds: string[] = []

/** A mix: tall decision cards (Needs you), summary cards, a few waiting. */
export async function seed(request: Parameters<typeof nodeThread>[0], node: Node, needs: number, answered: number, pending: number): Promise<void> {
  for (let i = 0; i < needs; i++) await nodeThread(request, node, 'needs')
  for (let i = 0; i < answered; i++) await nodeThread(request, node)
  for (let i = 0; i < pending; i++) { const id = await nodeThread(request, node); await call(request, 'patch', `/api/v1/tasks/${node.task}/threads/${id}`, { state: 'pending' }, node.sid) }
}
