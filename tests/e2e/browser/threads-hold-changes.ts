/**
 * What the Threads hold matrix changes above the card he reads (threads-hold-matrix.spec.ts), and
 * the writes that make each change: a thread the node opens, his Acknowledge, a card moved and put
 * back. CHANGES is the matrix's columns; ABOVE_A_CARD and GROUPS_ABOVE name the change for every
 * element and group a Threads list draws (tests/web/threads-hold.test.ts reads them from this file).
 */
import { expect, type APIRequestContext, type Page } from '@playwright/test'
import type { Pos } from './threads-hold-page'
import { choiceOptions } from '../../helpers/choice-card'

export const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
export const WHY = { user_kind: 'user_own', user_kind_why: 'It is his own garden.' }
/** Each row is its own decision (the server folds one matter asked twice). */
export const SEPARATE = { separate_reason: 'Each garden row is its own decision.' }
/** A write that hands him a card or rewords one that waits on him: its kind and its buttons, each with what its tap starts. */
export const NEEDS = { state: 'needs', ...WHY, ...SEPARATE, options: choiceOptions('Net it now', 'Wait until May') }
/**
 * What a card that asks him says: its question, then the background and a pick, as the server
 * requires of every card that waits on him.
 */
export const NET_ASK = `Net the row now or in May? ${STAMP} Birds took a third of last year's berries from this row and the net is already in the shed: `
  + 'netting now costs an hour, waiting until May risks the first fruit. I would net it now.'
let n = 0

export interface Node { task: string; sid: string }
/** `targetGroup`: the target card's own word (`needs` a decision, `read` a reply to read), as both stand under Needs you. */
export interface Ctx { page: Page; request: APIRequestContext; node: Node; target: string | null; targetGroup: string | null; box: string; /** The card whose field he types in. */ typesIn?: string }
/** A card on the page: its id, and the Watching copy it is (null for the card in its own group). */
export interface CardRef { id: string; copy: string | null }
export interface Run {
  done: () => Promise<boolean>
  cleanup?: () => Promise<void>
  /** After the change he leaves the list (the pointer goes, the box is left): a failure says what is wrong. */
  leave?: (at: { pos: Pos; y0: number }) => Promise<string | null>
}
export interface Change {
  name: string
  /** Which surface draws it: the plain list has no groups, folds or lines. */
  on: ReadonlyArray<'pane' | 'rail'>
  /** It acts on the card right above the one he reads. */
  target?: boolean
  /**
   * It acts on the card he reads itself: the card that stood right before it (else right after it;
   * away, the one after it first) is the one judged, the place he was reading. Typing, his card stays
   * with the box he types in (toOtherGroup), so his focus and caret are judged too.
   */
  self?: boolean
  /** He reads a card of this group (the rail): a folded group's head only stands above an opened fold's cards. */
  readIn?: string
  /** Not at the very top: nothing of the kind can stand above a card there. */
  scrolledOnly?: boolean
  run: (c: Ctx) => Promise<Run>
}

export async function call<T>(request: APIRequestContext, method: 'post' | 'put' | 'patch', url: string, data: unknown, sid?: string): Promise<T> {
  const res = await request[method](url, { data, ...(sid ? { headers: { 'x-walnut-caller-sid': sid } } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

/** The Undo of a merge, as the merged thread's own row sends it. `threads`: the node's threads route. */
export async function undoMerge(request: APIRequestContext, threads: string, from: string, into: string): Promise<void> {
  const list = ((await (await request.get(threads)).json()) as { threads: Array<{ id: string; undoable?: Array<{ kind: string; at: string; thread?: string }> }> }).threads
  const merge = list.find((t) => t.id === into)?.undoable?.find((c) => c.kind === 'merge' && c.thread === from)
  await call(request, 'post', `${threads}/${into}/undo`, { kind: 'merge', at: merge?.at, thread: from })
}
export const longReply = (k: number, lines = 4) => Array.from({ length: lines }, (_, i) => `Row ${k}, check ${i + 1}: the soil is moist, the seedlings are up and the netting holds against the birds.`).join('\n')

/** The node opens a thread for him: answered (his to read), needs (his to decide) or working. */
export async function nodeThread(request: APIRequestContext, node: Node, state: 'answered' | 'needs' | 'working' = 'answered', title = `Row ${++n} ${STAMP}`): Promise<string> {
  const reply = state === 'needs' ? NET_ASK : longReply(n, state === 'answered' ? 4 : 1)
  const { thread } = await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${node.task}/threads/open`, { title, text: state === 'needs' ? `${title}: ${NET_ASK}` : `${title}: where it stands.`, from: 'node', state: state === 'working' ? 'answered' : state, ...(state === 'needs' ? NEEDS : { reply }) }, node.sid)
  await call(request, 'patch', `/api/v1/tasks/${node.task}/threads/${thread.id}`, { reply, state, ...(state === 'needs' ? NEEDS : {}) }, node.sid)
  return thread.id
}
export const patchThread = (c: Ctx, id: string, data: Record<string, unknown>, asHim = false) =>
  call(c.request, 'patch', `/api/v1/tasks/${c.node.task}/threads/${id}`, data, asHim ? undefined : c.node.sid)
/** His own Acknowledge: the card leaves with no line (thread-moves.ts), so a cleanup leaves nothing to fade. Done once it is gone. */
export const ack = async (c: Ctx, id: string) => {
  await patchThread(c, id, { close: 'acked' }, true)
  await expect.poll(() => c.page.locator(`${c.box} [data-testid="org-thread"][data-thread-id="${id}"]`).count(), { timeout: 15_000 }).toBe(0)
}
export const sel = (box: string, id: string) => `${box} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`
export const selRef = (box: string, r: CardRef) => (r.copy ? `${box} [data-testid="org-thread"][data-thread-id="${r.id}"][data-copy="${r.copy}"]` : sel(box, r.id))
export const present = (c: Ctx, id: string) => async () => (await c.page.locator(sel(c.box, id)).count()) === 1
export const gone = (c: Ctx, id: string) => async () => (await c.page.locator(sel(c.box, id)).count()) === 0
/** The card a change moved away back in its own group, so the next cells read a list of the same density (the whole matrix drained it). */
export const restore = async (c: Ctx, id: string) => {
  const own = c.targetGroup === 'needs' ? { ...NEEDS, reply: NET_ASK } : { state: 'answered', reply: longReply(n) }
  await patchThread(c, id, own)
  const back = c.page.locator(`${c.box} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  await expect.poll(async () => (await back.count()) === 1 && (await back.evaluate((el) => (el.closest<HTMLElement>('[data-testid="org-thread-group"]')?.dataset.group ?? 'needs') === 'needs')), { timeout: 15_000 }).toBe(true)
}

/** `c.target` grew by a message: he reads it and a short card comes for it, so the next cells read a list of the same density. */
const shortAgain = async (c: Ctx) => {
  await ack(c, c.target!)
  const id = await nodeThread(c.request, c.node, c.targetGroup === 'needs' ? 'needs' : 'answered')
  await expect.poll(present(c, id), { timeout: 15_000 }).toBe(true)
}

/** Where a card stands in the box: in view or not, and the box's scroll. */
export const placeIn = (c: Ctx, id: string) => c.page.evaluate(({ box, s }) => {
  const b = document.querySelector<HTMLElement>(box)!
  const el = document.querySelector(s)
  const r = el?.getBoundingClientRect()
  const br = b.getBoundingClientRect()
  return { scrollTop: b.scrollTop, inView: !!r && r.bottom > br.top + 1 && r.top < br.bottom - 1, top: r?.top ?? NaN }
}, { box: c.box, s: sel(c.box, id) })

/**
 * The card `c.target` goes from Needs you to Waiting (what he decides and what he reads are one group,
 * so an answer moves no card out of it). Folded or open, Waiting's head counts it.
 *
 * The card he types in stays where it is and goes to Waiting only once he left its field (since 2026-12-24,
 * da0bd12b5e, web/src/components/org/thread-reply-held.ts: the field went with the card, and the next keys were lost).
 * A wait the node sets is a snooze with a time since 900176bcba, news that would take his field away, so the card is
 * held as it was drawn, with nothing of it on the card: that the news is on the page shows in the Threads tab's number,
 * which goes by what the server says and counts one card less.
 */
export async function toOtherGroup(c: Ctx): Promise<Run> {
  const inGroup = (g: string) => c.page.locator(`${c.box} [data-testid="org-thread-group"][data-group="${g}"]`)
  const cardOf = (g: string) => inGroup(g).locator(`[data-thread-id="${c.target}"]:not([data-copy])`)
  const waiting = async () => Number(await inGroup('waiting').getByTestId('org-thread-group-count').textContent())
  expect(await cardOf('needs').count(), 'the card stands in Needs you before it moves').toBe(1)
  const was = await waiting()
  const forHim = async () => Number(await c.page.locator('[data-testid="org-top-threads"] .org-top-count').textContent())
  const counted = await forHim()
  await patchThread(c, c.target!, { state: 'pending' })
  const moved = async () => (await cardOf('needs').count()) === 0 && (await waiting()) === was + 1
  return {
    ...(c.typesIn === c.target ? {
      done: async () => (await forHim()) === counted - 1 && (await cardOf('needs').count()) === 1,
      leave: async () => {
        await expect.poll(moved, { timeout: 15_000, message: 'he left its field: the card goes to Waiting' }).toBe(true)
        return null
      },
    } : { done: moved }),
    cleanup: () => restore(c, c.target!),
  }
}

export const CHANGES: Change[] = [
  {
    name: 'new card in a group above', on: ['pane', 'rail'],
    run: async (c) => { const id = await nodeThread(c.request, c.node, 'needs'); return { done: present(c, id), cleanup: () => ack(c, id) } },
  },
  {
    // The reviewer's case: held out of view above while he read at the very top, it stayed hidden once he left.
    name: 'a new card above, then he leaves', on: ['pane', 'rail'],
    run: async (c) => {
      const id = await nodeThread(c.request, c.node, 'needs')
      return {
        done: present(c, id),
        cleanup: () => ack(c, id),
        leave: async ({ pos }) => {
          const at = await placeIn(c, id)
          if (pos === 'top') return at.scrollTop < 1 && at.inView ? null : `back at the top with the new card in view (scrollTop ${at.scrollTop}, in view ${at.inView})`
          return null
        },
      }
    },
  },
  {
    name: 'new card in his group', on: ['pane', 'rail'],
    run: async (c) => { const id = await nodeThread(c.request, c.node, 'answered'); return { done: present(c, id) } },
  },
  {
    name: 'a card is watched (Watching, above all)', on: ['pane', 'rail'], target: true,
    run: async (c) => {
      await patchThread(c, c.target!, { watch: true })
      return {
        done: async () => (await c.page.locator(`${c.box} [data-testid="org-thread"][data-copy="watching"][data-thread-id="${c.target}"]`).count()) === 1,
        cleanup: async () => {
          await patchThread(c, c.target!, { watch: false })
          await expect.poll(() => c.page.locator(`${c.box} [data-testid="org-thread"][data-copy="watching"][data-thread-id="${c.target}"]`).count(), { timeout: 15_000 }).toBe(0)
        },
      }
    },
  },
  {
    name: 'a card above grows', on: ['pane', 'rail'], target: true,
    run: async (c) => {
      const words = `Grown ${++n} ${STAMP}`
      const keep = c.targetGroup === 'needs' ? NEEDS : { state: 'answered' }
      await patchThread(c, c.target!, { reply: `${words}\n${longReply(n, 6)}`, ...keep })
      return {
        // Its new words, beside the reply before them: one he has not read stays on the card (2026-12-25, a message is drawn once).
        done: async () => (await c.page.locator(`${sel(c.box, c.target!)} [data-testid="org-thread-reply"]`).filter({ hasText: words }).count()) > 0,
        cleanup: () => shortAgain(c),
      }
    },
  },
  {
    // Out of the open list (the pane) or into a fold with a line in its place (the rail).
    name: 'a card above leaves', on: ['pane', 'rail'], target: true,
    run: async (c) => { await patchThread(c, c.target!, { state: 'pending' }); return { done: gone(c, c.target!), cleanup: () => restore(c, c.target!) } },
  },
  {
    name: 'its move line fades', on: ['rail'], target: true,
    run: async (c) => {
      const line = c.page.locator(`${c.box} [data-testid="org-thread-move-note"]`)
      // runCell moved it out first (its line is what fades).
      return { done: async () => (await line.count()) === 0, cleanup: () => restore(c, c.target!) }
    },
  },
  {
    name: 'a card above moves to another group', on: ['rail'], target: true,
    run: (c) => toOtherGroup(c),
  },
  // When the card being read leaves its group, the hold must still correct the scroll position:
  // letting go without a correction moves every visible card by the change in height. At the end of
  // the range the list gets shorter below the reading place, so the box keeps room at its bottom.
  {
    name: 'the card he reads moves to another group', on: ['rail'], self: true, readIn: 'needs',
    run: (c) => toOtherGroup(c),
  },
  {
    name: 'a folded group above gets its first card', on: ['rail'], readIn: 'waiting', scrolledOnly: true,
    run: async (c) => {
      const id = await nodeThread(c.request, c.node, 'working')
      return {
        done: async () => (await c.page.locator(`${c.box} [data-testid="org-thread-group"][data-group="working"]`).count()) === 1,
        cleanup: () => ack(c, id),
      }
    },
  },
  {
    // The read after a reconnect brings what changed while the link was down (a new card, a grown one).
    name: 'the list is read again after a reconnect', on: ['pane', 'rail'], target: true,
    run: async (c) => {
      const url = `/api/v1/tasks/${c.node.task}/threads`
      const stale = await (await c.request.get(url)).text()
      const route = `**${url}`
      await c.page.route(route, (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: stale }) : r.continue()))
      const id = await nodeThread(c.request, c.node, 'needs')
      const fresh = await nodeThread(c.request, c.node, 'answered')
      await patchThread(c, c.target!, { reply: `Reconnected ${STAMP}\n${longReply(n, 7)}`, ...(c.targetGroup === 'needs' ? NEEDS : { state: 'answered' }) })
      await c.page.waitForTimeout(800)
      await c.page.unroute(route)
      await c.page.evaluate(() => {
        const s = (window as Window & { holdTestSocket?: WebSocket }).holdTestSocket
        s?.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name: '_ws:reconnected', data: {} }) }))
      })
      return { done: async () => (await present(c, id)()) && (await present(c, fresh)()), /** The grown card goes, the short one that came stands in for it. */ cleanup: async () => { await ack(c, id); await ack(c, c.target!) } }
    },
  },
]

/**
 * Everything a Threads list draws that can stand above a card, and the change of CHANGES that moves
 * it there. tests/web/threads-hold.test.ts reads these two tables in this file: a new element kind drawn by
 * OrgThreadsByState or OrgThreadsWatching, or a new group, fails it until it has a row here, and
 * its row names a change below (a new kind of change is a new entry of CHANGES: a new column).
 */
export const ABOVE_A_CARD: Record<string, string> = {
  'org-thread': 'new card in his group',
  'org-thread-head': 'a card above grows',
  'org-thread-list': 'new card in a group above',
  'org-thread-group': 'new card in a group above',
  'org-thread-group-head': 'a folded group above gets its first card',
  'org-thread-group-count': 'a folded group above gets its first card',
  'org-thread-move-note': 'a card above leaves',
  'org-thread-move-show': 'its move line fades',
  // Its × takes the line away before its fade: the same change, sooner.
  'org-thread-move-close': 'its move line fades',
  'org-thread-groups': 'the list is read again after a reconnect',
  'org-threads-empty-row': 'none: drawn only when there is no card',
  'org-threads-empty': 'none: drawn only when there is no card',
}
/** Every group, and the change that brings one above a card (a fold's head shows the same for each). */
export const GROUPS_ABOVE: Record<string, string> = {
  watching: 'a card is watched (Watching, above all)',
  needs: 'new card in a group above',
  read: 'new card in his group',
  working: 'a folded group above gets its first card',
  waiting: 'a folded group above gets its first card',
  known: 'a folded group above gets its first card',
  finished: 'a folded group above gets its first card',
  done: 'a folded group above gets its first card',
  archived: 'a folded group above gets its first card',
}
