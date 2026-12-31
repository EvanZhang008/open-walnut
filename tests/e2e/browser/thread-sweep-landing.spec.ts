/**
 * The card the sweep lands on, and every card below it, stand still from the landing on, as the line that says "Enter Acknowledge"
 * comes (experiment threads_sweep), with the switches of a Walnut in daily use (live-threads-flags.ts), at a phone's width and a wide
 * one. The line comes once an answer has been on the screen, a moment after the landing, and has its room before:
 *  - a card with one answer, whose Acknowledge stands on the card from the start;
 *  - a Request with several answers, whose one Acknowledge is drawn once two of them have been on the screen, and a card with two such;
 *  - a decision with an answer beside it, where the line that names the number keys stands first.
 * A card with nothing to acknowledge says no such thing, and is as tall as before the sweep came. Made-up threads only.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { ago as at, asked, cardBase, holdSweepMoment, key, threadsOf } from './thread-sweep-helpers'
import { storedThreads } from '../../helpers/numbered-threads.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Landing beds ${STAMP}`
const OPTIONS = [
  { id: 'o-oak', label: 'Oak poles', detail: 'Last ten years', recommended: true },
  { id: 'o-ash', label: 'Ash poles', detail: 'Cheaper, last four' },
]
const id = (n: number) => `th-0d5f${n.toString(16).padStart(8, '0')}`
/** The cards, newest first: one in view from the start, one with nothing to acknowledge, then those below the view. */
const FIRST = id(1), WORDS = id(2), ONE = [id(3), id(4)], SEVERAL = id(5), TWICE = id(6), BOTH = id(7), LAST = id(8)
const ALL = [FIRST, WORDS, ...ONE, SEVERAL, TWICE, BOTH, LAST]
const result = (th: string, title: string, minAgo: number) => ({ ...cardBase(STAMP, th, title, 'answered', minAgo), messages: [asked(`tm-${th.slice(3)}`, minAgo + 3, 'Is the tray sown?', { text: `Yes: ${title.toLowerCase()} is sown and under glass.`, minAgo })] })
/** A question of his in a Request of its own, with these answers, none read. */
const request = (th: string, n: number, minAgo: number, text: string, answers: string[]) => ({ id: `tm-${th.slice(3, 14)}${n}`, at: at(minAgo), text, asks: text, via: 'chat', readsNothing: true, req: n, round: 'AB'[n - 1],
  replies: answers.map((words, i) => ({ id: `rp-${th.slice(3, 13)}${n}${i}`, name: `${'AB'[n - 1]}${i + 1}`, from: 'answer', kind: 'answer', placed: true, text: words, at: at(minAgo - 1 - i), filedAt: at(minAgo - 1 - i) })) })
const flagsAt = (on: boolean) => Object.entries(LIVE_THREADS_FLAGS).filter(([, is]) => is === on).map(([flag]) => flag)
const made: string[] = []
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined
test.setTimeout(240_000)

test.beforeAll(async ({ request: api }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(api, walnutHome, { ...LIVE_THREADS_FLAGS })
  releaseMoment = await holdSweepMoment(api, walnutHome)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  made.push((await send<{ task: { id: string } }>(api, 'post', '/api/tasks', { title: `Landing work ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  const lead = (await send<{ task: { id: string } }>(api, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, storedThreads({ version: 1, taskId: lead, threads: [
    result(FIRST, 'The first tray', 2),
    { ...cardBase(STAMP, WORDS, 'Pond liner', 'needs', 5), reply: 'How deep is the pond to be?', replyAt: at(4), messages: [asked(`tm-${WORDS.slice(3)}`, 9, 'Plan the pond.')] },
    ...ONE.map((th, k) => result(th, `Seed tray ${k + 2}`, 10 + k)),
    { ...cardBase(STAMP, SEVERAL, 'Rose bed', 'answered', 20), messages: [request(SEVERAL, 1, 26, 'Is the rose bed dug?', ['The rose bed is dug.', 'The roses are in it too.'])] },
    { ...cardBase(STAMP, TWICE, 'Herb bed', 'answered', 30), messages: [request(TWICE, 1, 46, 'Is the herb bed dug?', ['The herb bed is dug.', 'The mint is in a pot.']), request(TWICE, 2, 36, 'And the path by it?', ['The path is swept.', 'The path has new gravel.'])] },
    { ...cardBase(STAMP, BOTH, 'Bean poles', 'needs', 50), reply: 'Which poles for the beans?', replyAt: at(50), options: OPTIONS, messages: [asked(`tm-${BOTH.slice(3)}`, 56, 'Are the beans up?', { text: 'Yes: the beans are up and need poles.', minAgo: 53 })] },
    result(LAST, 'The last tray', 60),
  ] }))
  await expect.poll(async () => (await threadsOf(api, lead)).filter((t) => ALL.includes(t.id)).length, { timeout: 30_000 }).toBe(ALL.length)
})
test.afterAll(async ({ request: api }) => {
  await releaseMoment?.(api)
  await releaseServer?.(api)
  for (const x of made) await removeTask(api, x)
})

/** What one landing of the sweep did to the card and the one below it, frame by frame, in the list's own measure (its scroll left out). */
interface Landed { id: string; unseen: boolean; before: number; tall: number[]; next: number[]; hint: number; frames: number }
/** Presses the count key and reads each frame from the first with the sweep on the next card until `Enter Acknowledge` stands on it, or its keys act, and 30 frames more. */
async function land(p: Page): Promise<Landed> {
  await p.evaluate(() => {
    const rail = document.querySelector('[data-testid="org-rail"]')!, box = rail.querySelector('.org-rail-body')!
    const cards = () => [...rail.querySelectorAll<HTMLElement>('[data-testid="org-thread"][data-thread-id]:not([data-copy])')]
    const heights = new Map(cards().map((e) => [e.dataset.threadId!, e.getBoundingClientRect().height]))
    const was = rail.querySelector('[data-sweep-at]')
    const rec = { id: '', unseen: false, before: 0, tall: [] as number[], next: [] as number[], hint: -1, frames: 0, done: false }
    ;(window as unknown as { __land: typeof rec }).__land = rec
    let left = 30
    const look = () => {
      const on = rail.querySelector<HTMLElement>('[data-sweep-at]')
      if (on && on !== was) {
        if (!rec.frames++) { rec.id = on.dataset.threadId!; rec.unseen = !!on.querySelector('[data-not-on-screen]'); rec.before = heights.get(rec.id)! }
        const all = cards(), below = all[all.indexOf(on) + 1], line = on.querySelector<HTMLElement>('[data-testid="thread-sweep-keys"]')
        rec.tall.push(on.getBoundingClientRect().height)
        if (below) rec.next.push(below.getBoundingClientRect().top + box.scrollTop)
        const says = !!line && getComputedStyle(line).display !== 'none' && getComputedStyle(line).visibility === 'visible'
        if (says && rec.hint < 0) rec.hint = rec.frames
        if ((says || !on.querySelector('[data-testid="org-thread-entry-ack"], [data-not-on-screen]')) && on.dataset.sweepKeys === 'armed' && !left--) { rec.done = true; return }
      }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  await key(p).click()
  const read = () => p.evaluate(() => (window as unknown as { __land: Landed & { done: boolean } }).__land)
  await expect.poll(async () => (await read()).done, { timeout: 30_000, message: 'the card says what Enter does, or has nothing for it' }).toBe(true)
  return read()
}
/** The least and the most of what was read: one number while nothing moved. */
const span = (at: readonly number[]) => (at.length ? Math.round((Math.max(...at) - Math.min(...at)) * 10) / 10 : 0)

/** The Threads over the whole window, so the list is as tall whatever the chat beside it does: both answers of a Request in view, and the card below not yet. */
for (const v of [{ width: 390, height: 844 }, { width: 1440, height: 700 }]) {
  test(`at ${v.width} px: a card the sweep lands on stands still as "Enter Acknowledge" comes, and one that never says it is no taller`, async ({ page: p }) => {
    await preparePage(p, { width: 1440, height: 700, theme: 'light' }, flagsAt(true), flagsAt(false))
    await openLead(p, PROJECT, FIRST)
    await p.setViewportSize(v)
    await p.getByTestId('org-rail-fullscreen').click()
    await expect(key(p)).toHaveText(`${ALL.length} need you`, { timeout: 30_000 })
    await framesDrawn(p, 60)
    const landed = new Map<string, Landed>()
    for (let i = 0; i < ALL.length; i++) {
      const l = await land(p)
      landed.set(l.id, l)
      console.log(`landing at ${v.width}: ${JSON.stringify({ id: l.id, unseen: l.unseen, before: l.before, landed: l.tall[0], moved: span(l.tall), below: span(l.next), hint: l.hint, frames: l.frames })}`)
    }
    expect([...landed.keys()].sort(), 'every card once').toEqual([...ALL].sort())
    for (const l of landed.values()) expect.soft([span(l.tall), span(l.next)], `${l.id}: its height and the top of the card below, from the landing on`).toEqual([0, 0])
    expect(landed.get(FIRST), 'the card in view from the start says it at once').toMatchObject({ unseen: false, hint: 1 })
    for (const [what, th] of [['one answer', ONE[1]!], ['a Request with several', SEVERAL], ['two such Requests', TWICE], ['a decision with an answer beside it', BOTH]] as const) {
      const l = landed.get(th)!
      expect.soft(l.unseen, `${what}: not on the screen before the landing`).toBe(true)
      expect.soft(l.hint, `${what}: the line comes after the landing`).toBeGreaterThan(1)
    }
    const words = landed.get(WORDS)!
    expect(words.hint, 'a card with nothing to acknowledge says nothing of Enter').toBe(-1)
    expect(words.tall[0], 'and is as tall as before the sweep came').toBe(words.before)
  })
}
