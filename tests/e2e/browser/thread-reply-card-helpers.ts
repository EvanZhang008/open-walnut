/**
 * What thread-reply-card.spec.ts measures and writes with: the server calls it makes, the cropped
 * screenshots, where a card's buttons sit, and the contrast of its grey words.
 */
import fs from 'node:fs'
import { expect, type APIRequestContext, type Locator } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { withCssColor } from './css-color'
import { storedThreads } from '../../helpers/numbered-threads.js'

/** When the fixture's seen-mark store began: before every row a spec backdates (src/core/org/card-seen-store.ts `since`). */
export const FIXTURE_SEEN_SINCE = '2000-01-01T00:00:00.000Z'

/**
 * Writes the lead's threads as the server keeps them, and makes the chat cards' seen-mark store older than
 * every row the spec draws: a spec backdates its rows (minutes before now), and a store begun at the
 * fixture's first read would count each of those cards seen "Earlier" (the upgrade rule), never white.
 * The store's marks are kept; written only while its `since` is not that old yet.
 */
export function writeLeadThreads(walnutHome: string, task: string, threads: unknown[]): void {
  // Two threads with one id draw a second card at the next render, which pushes what a walk measures.
  const ids = threads.map((t) => (t as { id: string }).id), twice = ids.filter((id, i) => ids.indexOf(id) !== i)
  if (twice.length) throw new Error(`fixture threads share an id: ${twice.join(', ')}`)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${task}.json`, JSON.stringify({ version: 1, taskId: task, threads }))
  const file = `${walnutHome}/org/card-seen.json`
  let cur: { v?: number; since?: string; marks?: unknown[] } = {}
  try { cur = JSON.parse(fs.readFileSync(file, 'utf8')) as typeof cur } catch { /* no store yet */ }
  if (cur.since === FIXTURE_SEEN_SINCE) return
  fs.writeFileSync(file, `${JSON.stringify({ v: cur.v ?? 2, since: FIXTURE_SEEN_SINCE, marks: cur.marks ?? [] })}\n`)
}

/**
 * Threads a spec wrote into the file by hand, kept as the store keeps them: the first write of a file numbers every message
 * of it, and only then does each box draw its own status line, 22 px. Done here, a walk that measures a press meets cards
 * that stood so from the start. The write itself changes nothing: watched, and back.
 */
export async function numberThreads(request: APIRequestContext, task: string, id: string): Promise<void> {
  for (const watch of [true, false]) await send(request, 'patch', `/api/v1/tasks/${task}/threads/${id}`, { watch })
}

export async function send<R>(request: APIRequestContext, method: 'post' | 'patch' | 'put', url: string, data: unknown): Promise<R> {
  const res = await request[method](url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as R
}

/** The session of `node`, once it has one: a task, a lead made by org_contact included, has none until it is given one (startNode). */
export async function sessionOf(request: APIRequestContext, node: string, timeout = 60_000): Promise<string> {
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${node}`)).json()).task?.session_id ?? ''), { timeout, message: `the session of ${node}` }).not.toBe('')
  return sid
}

/** A session of its own for a task that has none, its first turn over: what it writes on its threads is its words, never the user's (nodeSays). */
export async function startNode(request: APIRequestContext, node: string): Promise<string> {
  const { fixtureRoot } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: node })
  const sid = await sessionOf(request, node, 90_000)
  await expect.poll(async () => ((await (await request.get(`/api/v1/sessions/${sid}/history?tail=80`)).json()) as { messages?: Array<{ role?: string }> }).messages?.some((m) => m.role === 'assistant') ?? false, { timeout: 90_000 }).toBe(true)
  return sid
}

/**
 * `node`'s first turn over, with all that Walnut does at a turn's end done, before a spec writes its threads file: a lead starts
 * by itself once its page is opened, and that end closes every thread the user has read all of and takes the "not placed yet" mark
 * off (thread-settle-run.ts settleAtTurnEnd, thread-for-now.ts settleForNow). A read thread stands in the file meanwhile: it is
 * closed by the last step of the end.
 */
export async function firstTurnOver(request: APIRequestContext, walnutHome: string, node: string): Promise<string> {
  const id = 'th-0000000c0de0'
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${node}.json`, storedThreads({ version: 1, taskId: node, threads: [{
    id, title: 'Read before the first turn', titled: true, state: 'answered', createdAt: at(60), updatedAt: at(50),
    messages: [{ id: 'tm-0000000c0de0', at: at(55), text: 'Is the gate shut?', via: 'chat', readsNothing: true, answer: { text: 'The gate is shut.', at: at(54), part: true }, readAt: at(53) }],
  }] }))
  const sid = await startNode(request, node)
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${node}/threads`)).json()) as { threads?: Array<{ id: string; closed?: unknown }> }).threads?.some((t) => t.id === id && !!t.closed) ?? false, { timeout: 60_000, message: 'the end of the first turn closed what he has read' }).toBe(true)
  return sid
}

/**
 * The node's own words on its thread, from its session. A PATCH that names no session is the user's own words, which never
 * count as unread (thread-view.ts summaryUnread): the card is then in no open list.
 * Guard: tests/core/browser-node-words-guard.test.ts.
 */
export async function nodeSays(request: APIRequestContext, node: string, thread: string, patch: Record<string, unknown>): Promise<void> {
  const sid = await sessionOf(request, node)
  const url = `/api/v1/tasks/${node}/threads/${thread}`
  const res = await request.patch(url, { data: patch, headers: { 'x-walnut-caller-sid': sid } })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
}

/** A thread the node opens itself, its first words its own: opened with no session they are the user's, and the same words written again by the session stay the user's. */
export async function nodeOpens(request: APIRequestContext, node: string, data: Record<string, unknown>): Promise<string> {
  const url = `/api/v1/tasks/${node}/threads/open`
  const res = await request.post(url, { data: { from: 'node', ...data }, headers: { 'x-walnut-caller-sid': await sessionOf(request, node) } })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return ((await res.json()) as { thread: { id: string } }).thread.id
}

/**
 * What the user types into a chat is chat until a thread takes it, and only the turn that reads it can take it. `words` as a
 * message whose turn runs until `take` has the node's session open a thread for it; `take` answers that thread's id.
 */
export function chatForThread(fixtureRoot: string, words: string): { message: string; take: (request: APIRequestContext, node: string, title: string) => Promise<string> } {
  const gate = `${fixtureRoot}/turn-ends-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  return {
    message: `snapshot-long-turn:60000 until:${gate}\n${words}`,
    take: async (request, node, title) => {
      const url = `/api/v1/tasks/${node}/threads`, sid = await sessionOf(request, node)
      let id = ''
      // Named by its number, so a call that comes before the session read the message opens nothing.
      await expect.poll(async () => {
        const held = ((await (await request.get(url)).json()) as { threads: Array<{ messages: Array<{ text: string; req?: number }> }> }).threads.flatMap((t) => t.messages).find((m) => m.text.includes(words))
        if (!held?.req) return ''
        const res = await request.post(`${url}/open`, { data: { from: 'chat', title, messages: [`#${held.req}`], separate_reason: `${title} is a matter of its own` }, headers: { 'x-walnut-caller-sid': sid } })
        return (id = res.ok() ? ((await res.json()) as { thread: { id: string } }).thread.id : '')
      }, { timeout: 30_000, message: `a thread for "${words}"` }).not.toBe('')
      fs.writeFileSync(gate, '')
      return id
    },
  }
}

/** What the last row of the decision says once he answered in his own words, and which of its parts lie on another. */
export const decisionRow = (box: Locator) => box.evaluate((el) => {
  const row = el.querySelector(':scope > .org-thread-entry-meta')!, seen = (x: Element | null) => !!x && x.getBoundingClientRect().width > 3 && getComputedStyle(x).visibility === 'visible'
  const said = row.querySelector('.thread-ack-stay-said'), time = row.querySelector('.org-thread-entry-by')
  const parts = [...row.querySelectorAll('.thread-ack-stay-said, .thread-ack-stay-ring, .org-thread-entry-by, button')].filter(seen).map((x) => ({ is: x.matches('svg') ? 'ring' : x.textContent!.trim(), r: x.getBoundingClientRect() })), edge = row.getBoundingClientRect()
  return {
    says: seen(said) ? said!.textContent : '', time: seen(time), ring: parts.some((x) => x.is === 'ring'),
    wrong: parts.flatMap((a, i) => [
      ...(a.r.left < edge.left - 1 || a.r.right > edge.right + 1 ? [`${a.is} past the row`] : []),
      ...parts.slice(i + 1).flatMap((b) => (Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 1 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 1 ? [`${a.is} on ${b.is}`] : [])),
    ]),
  }
})

export async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  const task = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
  if (task?.session_id) await request.post(`/api/v1/sessions/${task.session_id}/terminate`, { data: { force: true } })
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

/**
 * A screenshot of `target` alone into `dir`, at most 1280 wide: the part of it in the viewport,
 * so a list taller than the page is cut at the page's edges.
 */
export function shotTo(dir: string) {
  return async (target: Locator, name: string): Promise<void> => {
    fs.mkdirSync(dir, { recursive: true })
    const box = await target.boundingBox()
    expect(box).toBeTruthy()
    const view = target.page().viewportSize() ?? { width: 1440, height: 900 }
    const x = Math.max(0, box!.x)
    const y = Math.max(0, box!.y)
    const width = Math.min(box!.x + box!.width, view.width) - x
    const height = Math.min(box!.y + box!.height, view.height, y + 1400) - y
    expect(width > 0 && height > 0, `${name}: the target is out of view`).toBe(true)
    await target.page().screenshot({ path: `${dir}/${name}.png`, clip: { x, y, width: Math.min(width, 1280), height } })
  }
}

/** Where the card's answer row (its buttons) and its Follow up box sit, on the page and in the card. */
export async function actionsAt(card: Locator): Promise<{ y: number; inCard: number; box: number | null }> {
  return card.evaluate((el) => {
    const row = el.querySelector<HTMLElement>('.org-thread-actions')!
    const box = row.querySelector<HTMLElement>('[data-testid="org-thread-follow"]')
    const top = el.getBoundingClientRect().top
    return { y: Math.round(row.getBoundingClientRect().top), inCard: Math.round(row.getBoundingClientRect().top - top), box: box ? Math.round(box.getBoundingClientRect().top - top) : null }
  })
}

/**
 * The contrast of an element's words over the first solid ground behind them (WCAG), read in the page
 * (css-color.ts). `placeholder`: a field's placeholder instead, over its own see-through fill laid on
 * that ground (a field's fill is a tint of the words' colour).
 */
export async function contrastOf(el: Locator, opts: { placeholder?: boolean } = {}): Promise<number> {
  return el.evaluate(withCssColor((toRgba) => (node: Element, placeholder: boolean) => {
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }
      return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!)
    }
    const fg = toRgba(getComputedStyle(node, placeholder ? '::placeholder' : null).color)
    let bg: number[] | null = null
    const tints: number[][] = []
    for (let p: Element | null = node; p && !bg; p = p.parentElement) {
      const c = toRgba(getComputedStyle(p).backgroundColor)
      if (c[3] > 0.95) bg = c
      else if (placeholder && c[3] > 0) tints.push(c)
    }
    bg ??= [255, 255, 255, 1]
    const over = (top: number[], under: number[]) => [0, 1, 2].map((i) => top[i]! * top[3]! + under[i]! * (1 - top[3]!)).concat(1)
    for (const t of tints.reverse()) bg = over(t, bg)
    const words = placeholder && fg[3]! < 1 ? over(fg, bg) : fg
    const [hi, lo] = [lum(words), lum(bg)].sort((x, y) => y - x)
    return Math.round(((hi! + 0.05) / (lo! + 0.05)) * 100) / 100
  }), opts.placeholder === true)
}

/**
 * How far a field's box stands out from the ground it is drawn on: its fill composited over the first
 * opaque ancestor, the largest channel step from that ground, and its edge's width and alpha. A box whose
 * fill is its ground's colour and whose edge is transparent does not read as a box.
 */
export async function fieldBoxOnGround(input: Locator): Promise<{ step: number; edgeWidth: number; edgeAlpha: number }> {
  return input.evaluate(withCssColor((toRgba) => (node: Element) => {
    const box = node.closest('.wn-input') ?? node
    const fill = toRgba(getComputedStyle(box).backgroundColor)
    let ground: number[] | null = null
    for (let p = box.parentElement; p && !ground; p = p.parentElement) {
      const c = toRgba(getComputedStyle(p).backgroundColor)
      if (c[3]! > 0.95) ground = c
    }
    ground ??= [255, 255, 255, 1]
    const shown = [0, 1, 2].map((i) => fill[i]! * fill[3]! + ground![i]! * (1 - fill[3]!))
    const step = Math.max(...[0, 1, 2].map((i) => Math.abs(shown[i]! - ground![i]!)))
    const cs = getComputedStyle(box)
    return { step: Math.round(step * 10) / 10, edgeWidth: parseFloat(cs.borderTopWidth), edgeAlpha: toRgba(cs.borderTopColor)[3]! }
  }))
}
