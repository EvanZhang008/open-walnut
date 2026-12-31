/**
 * "1 new" in the head of a card stands at a place nothing else has (web/src/components/org/news-seat.ts), on today's card and the lighter
 * one, at 390, 730, 1568 and 2504 px, dark too at 390, by conversation at 390, and on the card of a task below at 390 and 1568, under names of one word to three lines, made-up garden threads. An answer comes
 * out of sight under a long one, with the head at rest and (today's card) pinned over the words:
 *  1. In the list the words he reads stay where they are; everywhere the name, the eye and the status stand where they do without the key.
 *  2. The key is the top element at its middle and at its four edges, and no key and no word of the head is under it; the eye keeps its own middle.
 *  3. A press on its middle brings the new answer into sight, and presses nothing else.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { answer, moved } from './thread-light-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { nodeSays, startNode } from './thread-reply-card-helpers'
import { T, cleanLook, seedLook, type Look } from './thread-look-helpers'
import { storedThreads } from '../../helpers/numbered-threads.js'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.NEWS_KEY_OUT ?? 'test-results/thread-news-key-place'
const TODAY = [...new Set([...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_ack_clear', 'threads_watch_bar'])]
const LOOKS = { today: TODAY, lighter: [...TODAY, 'threads_light_card'] } as const
type LookName = keyof typeof LOOKS
/** From a name with room beside it, over three that fill their line at 390 px (the last of them ends sooner for the key), to one of three lines there. */
const NAMES = ['Ash', 'Long words, the quince', 'Words kept, the lid', 'Words kept, the lid on', 'The long bed by the south wall, and which of the old pears go in it before the first frost'] as const
const TIME = 'by conversation'
/** The card of a task below: its name and its status are two parts of it. */
const BELOW = 'a task below'
const run = (w: number, view: string, theme: 'light' | 'dark' = 'light') => ({ w, view, theme })
/** By conversation first: its list is by time, so its items are at the top till another run says something. */
const VIEWS = [run(390, TIME), run(390, 'list'), run(390, 'list', 'dark'), run(730, 'list'), run(1568, 'list'), run(2504, 'list'), run(390, BELOW), run(1568, BELOW)]
const RUNS = VIEWS.flatMap((v) => (Object.keys(LOOKS) as LookName[]).map((l) => ({ l, ...v })))
/** Ids of its own: `run` and `name` as two hex digits. */
const idOf = (run: number, name: number) => `th-0f8${(run * NAMES.length + name).toString(16).padStart(2, '0')}0000000`
const NOTE = (i: number) => `Note ${i}: it was looked at on Monday and again on Thursday after the rain, and what was found is written here in one plain sentence.`
const NEW = 'The ladder is back in the shed, and the shed is locked.'
let look: Look | undefined
const undo: RestoreServerFlags[] = []
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  fs.mkdirSync(OUT, { recursive: true })
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  let below: unknown[] = []
  look = await seedLook(request, 'News key', STAMP, ({ thread }) => { const all = RUNS.flatMap((_, run) => NAMES.map((name, i) => {
    const id = idOf(run, i), k = id.slice(6, 8)
    const min = RUNS[run]!.view === TIME ? 3 : 20
    const long = { id: `rp-0f8${k}000001`, name: 'A1', at: ago(min), filedAt: ago(min), kind: 'answer', from: 'answer', placed: true, text: Array.from({ length: 60 }, (_x, n) => NOTE(n + 1)).join('\n\n') }
    return thread(id, name, [{ id: `tm-0f8${k}000001`, at: ago(30), text: 'How is it?', asks: 'How is it', via: 'chat', readsNothing: true, req: 1, round: 'A', replies: [long] }], 2)
  })); below = all.filter((_, k) => RUNS[Math.floor(k / NAMES.length)]!.view === BELOW); return all.filter((x) => !below.includes(x)) as never })
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  undo.push(await holdServerFlags(request, walnutHome, { ...TIME_SERVER_ON, threads_request_response: true }))
  const file = `${walnutHome}/org/threads/${look.child}.json`, stored = JSON.parse(fs.readFileSync(file, 'utf8')) as { threads: unknown[] }
  const more = JSON.parse(storedThreads({ version: 1, taskId: look.child, threads: below.map((x) => ({ ...x as object, state: 'needs' })) } as never) as unknown as string) as { threads: unknown[] }
  fs.writeFileSync(file, JSON.stringify({ ...stored, threads: [...stored.threads, ...more.threads] }))
  await startNode(request, look.lead)
  await startNode(request, look.child)
})
test.afterAll(async ({ request }) => { for (const f of undo.reverse()) await f(request); await cleanLook(request, look) })

/** What is wrong with where the key stands: a point of it that something else takes, and every key and word of the head it shares a pixel with. */
const wrong = (news: Locator): Promise<string[]> => news.evaluate((key) => {
  const out: string[] = [], r = key.getBoundingClientRect(), x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2
  const says = (el: Element | null) => (el ? `${el.tagName.toLowerCase()}.${el.getAttribute('class') ?? ''} "${(el.textContent ?? '').slice(0, 24)}"` : 'nothing')
  for (const [where, px, py] of [['middle', x, y], ['left', r.left + 2, y], ['right', r.right - 2, y], ['top', x, r.top + 2], ['bottom', x, r.bottom - 2]] as const) {
    const hit = document.elementFromPoint(px, py)
    if (!hit || !key.contains(hit)) out.push(`its ${where} is ${says(hit)}`)
  }
  const card = key.closest('.org-thread, .thread-time-item')!, seat = key.closest('.light-news')!
  const meets = (b: DOMRect) => Math.min(b.right, r.right) - Math.max(b.left, r.left) > 1 && Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top) > 1
  for (const el of card.querySelectorAll('button, input, textarea, svg, .org-thread-state, .org-thread-meta > *, .thread-time-when')) if (!seat.contains(el) && el.checkVisibility({ visibilityProperty: true }) && meets(el.getBoundingClientRect())) out.push(`over ${says(el)}`)
  for (const name of card.querySelectorAll('.org-thread-title, .thread-time-name, .light-from-name')) {
    const range = document.createRange(), cut = (name.querySelector('.org-thread-title-words') ?? name).getBoundingClientRect(), walk = document.createTreeWalker(name, NodeFilter.SHOW_TEXT)
    while (walk.nextNode()) {
      range.selectNodeContents(walk.currentNode)
      for (const b of range.getClientRects()) if (b.top < cut.bottom && meets(new DOMRect(b.left, b.top, Math.max(0, Math.min(b.right, cut.right) - b.left), b.height))) out.push('over a word of the name')
    }
  }
  const eye = card.querySelector('[data-testid="org-thread-watch"]')
  if (eye) { const e = eye.getBoundingClientRect(), hit = document.elementFromPoint((e.left + e.right) / 2, (e.top + e.bottom) / 2); if (!hit || !eye.contains(hit)) out.push(`the eye's middle is ${says(hit)}`) }
  return out
})
const shot = (page: Page, card: Locator, name: string) => card.boundingBox().then((b) => page.screenshot({ path: `${OUT}/${name}.png`, clip: { x: b!.x, y: Math.max(0, b!.y - 8), width: Math.min(b!.width, 1280), height: 190 } }))

/** Where the head's own parts stand, the key drawn and then not: what differs. */
const pushed = (news: Locator): Promise<string[]> => news.evaluate((key) => {
  const card = key.closest('.org-thread, .thread-time-item')!, seat = key.closest<HTMLElement>('.light-news')!
  const read = () => [...card.querySelectorAll('.org-thread-title, .thread-time-name, .light-from-name, [data-testid="org-thread-watch"], .org-thread-state, .org-thread-tldr, .thread-light-latest, .light-from-latest, .thread-light-menu, .thread-time-when')].map((el) => { const r = el.getBoundingClientRect(); return `${el.getAttribute('class')} ${[r.left, r.top, r.height].map(Math.round)}` })
  const now = read()
  seat.style.setProperty('display', 'none', 'important')
  const without = read()
  seat.style.removeProperty('display')
  return now.filter((x, i) => x !== without[i])
})

for (const [run, { l, w, theme, view }] of RUNS.entries()) {
  test(`${l}, ${w}, ${theme}, ${view}: the key of what came stands clear of the head's own parts and takes its press`, async ({ page }) => {
    await preparePage(page, w < 500 ? { width: 1256, height: 775, theme } : { width: Math.max(w, 1256), height: 900, theme }, [...LOOKS[l]])
    await openLead(page, look!.project, T.beds[38]!)
    if (w < 1000) await page.setViewportSize({ width: w, height: 844 }); else await page.getByTestId('org-rail-fullscreen').click()
    if (view === TIME) {
      await at(page, 'org-threads-view-time').click()
      // The lighter bar has one key for both ways where it is narrow.
      if (l === 'lighter') { await at(page, 'thread-time-way').click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() } else await at(page, 'org-threads-time-conversation').click()
    }
    for (const [i, name] of NAMES.entries()) {
      const id = idOf(run, i), card = at(page, view === TIME ? 'thread-time-item' : 'org-thread').and(page.locator(`[data-thread-id="${id}"]`)).first(), news = card.getByTestId('thread-light-news')
      const step = `${l}-${w}-${theme}-${view === 'list' ? '' : `${view.split(' ').at(-1)}-`}${i}`
      // A long list draws what is near his view: down to it first.
      for (let k = 0; k < 60 && await card.count() === 0; k++) { await at(page, 'org-threads').evaluate((el) => { const box = el.closest('.org-rail-body')!; box.scrollTop += box.clientHeight }); await framesDrawn(page, 6) }
      // Its whole head under what stays at the list's top, once the cards over it have taken their height.
      await expect.poll(async () => {
        const off = await card.evaluate((el) => {
          let box = el.parentElement!
          while (!/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!
          const bar = box.querySelector('[data-thread-list-bar]'), stays = bar && getComputedStyle(bar).position === 'sticky'
          const by = el.getBoundingClientRect().top - Math.max(box.getBoundingClientRect().top, stays ? bar.getBoundingClientRect().bottom : 0) - 60
          const was = box.scrollTop
          box.scrollTop += by
          return Math.abs(Math.round(box.scrollTop - was))
        })
        await framesDrawn(page, 12)
        return off
      }, { message: `${name}: its head in view` }).toBeLessThanOrEqual(12)
      const eye = card.getByTestId('org-thread-watch').first(), tops = [card.getByText(NOTE(1)).first()]
      const came = async () => { await nodeSays(page.request, view === BELOW ? look!.child : look!.lead, id, { state: 'answered', reply: NEW, latest: 'The ladder is back' }); await expect(news, name).toHaveText('1 new', { timeout: 30_000 }) }
      // Elsewhere the answer changes the head's own lines (its latest one), which are not this key's.
      if (view === 'list') expect(await moved(page, tops, came), `${name}: what he reads stays`).toEqual(tops.map(() => 0)); else await came()
      expect.soft(await pushed(news), `${name}: the key pushes nothing`).toEqual([])
      await shot(page, card, `${step}-rest`)
      expect.soft(await wrong(news), `${name}, at rest`).toEqual([])
      if (l === 'today' && view !== TIME) {
        await card.hover({ position: { x: 60, y: 300 } })
        await page.mouse.wheel(0, 420)
        await framesDrawn(page, 20)
        await shot(page, card.locator('.org-thread-head, .ask-card-question').first(), `${step}-pinned`)
        expect.soft(await wrong(news), `${name}, pinned`).toEqual([])
      }
      const pressed = view !== TIME ? await eye.getAttribute('aria-pressed') : null, b = (await news.boundingBox())!
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
      await expect.soft(answer(card, NEW), `${name}: its middle shows the new answer`).toBeInViewport({ timeout: 5_000 })
      if (view !== TIME) expect.soft(await eye.getAttribute('aria-pressed'), `${name}: and nothing else is pressed`).toBe(pressed)
    }
  })
}
