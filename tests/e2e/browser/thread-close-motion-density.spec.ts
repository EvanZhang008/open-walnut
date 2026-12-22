/**
 * What runs on the page's main thread while a thread card's close plays (experiment
 * threads_close_motion), at real density: a Threads pane of 44 long cards, his Acknowledge on the
 * third. Measured, not judged frame by frame: the page's frames (rAF stamps), the threads requests
 * (when each was sent and answered), the page's DOM commits (mutation batches) and, in Chromium, its
 * long animation frames with their scripts, with the CPU slowed 4 times. Each gap between frames is
 * put in the phase of the plan its frame was drawn in (grey, hold, fade, glide: close-motion.ts) and
 * listed with what ran in it, so a stutter names its cause. The run writes every number to
 * <OUT>/density-<project>.json and prints the summary.
 *
 * Judged everywhere: the close ends (no copy left, the card below in its place), and the motion's own
 * report row says the phase of its longest gap and its longest gap inside fade plus glide.
 * On the built page he runs: through the built-page config, agent-text.config.ts.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { installEventStart, sayStart, type EventStartFrom, type EventStartPage } from './event-start'
import { OUT, STAMP, afterRest, call, threadsOf, untilGone } from './thread-close-motion-helpers'
import * as plan from '../../../web/src/components/org/close-motion'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const ON = ['threads_one_card', 'threads_leave_at_once', 'threads_close_motion']
const ids = { task: '', sid: '' }
const made: string[] = []
const CARDS = 44
const PANE = '.session-threads-pane'
const CARD = (id: string) => `${PANE} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`

test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)
test.use({ viewport: { width: 1280, height: 900 } })

/**
 * The plan's phases, from the close (ms), the glide until `endMs` (the motion's own end, from its row);
 * a plan with no grey box or no hold (before the hold came, and since the grey box was retired on
 * 2026-12-07: the fade starts at once) reads 0 for it.
 */
function phases(endMs?: number): Array<{ name: string; from: number; to: number }> {
  const p = plan as unknown as Record<string, number>
  const grey = p.GREY_MS ?? 0
  const hold = p.HOLD_MS ?? 0
  const fadeAt = grey + hold
  const cover = plan.coverMs()
  const end = endMs ?? cover + plan.glideMs(300) + 400
  return [
    { name: 'grey', from: 0, to: grey },
    { name: 'hold', from: grey, to: fadeAt },
    { name: 'fade', from: fadeAt, to: cover },
    { name: 'glide', from: cover, to: end },
  ]
}

const long = (name: string) => `The ${name} is checked from end to end: the posts stand straight, the boards are dry, the hinges were oiled on Tuesday and the latch closes on its own again. Two screws were loose at the bottom and are tight now. The paint holds everywhere except the north side, where the rain hits it, which wants a second coat in spring. Nothing else is needed this month; the next look is due in four weeks, after the frost.`

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('These checks write tasks and threads: run them on a test server, never production')
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Orchard ${STAMP}`, project: `Density ${STAMP}`, source: 'local' })
  made.push(task.id)
  ids.task = task.id
  await call(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${task.id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  const url = threadsOf(ids).url()
  const things = ['fence', 'lamp', 'roof', 'gate', 'shed', 'well', 'barn', 'path', 'hedge', 'pond', 'wall']
  for (let i = 0; i < CARDS; i++) {
    const name = `${things[i % things.length]} ${Math.floor(i / things.length) + 1}`
    const { thread } = await call<{ thread: { id: string } }>(request, 'post', url, { text: `How is the ${name} doing ${STAMP}? Please look at every part of it.` })
    await call(request, 'patch', `${url}/${thread.id}`, { title: `The ${name}, looked at from end to end ${STAMP}`, reply: long(name), state: 'answered' }, ids.sid)
  }
})

test.afterAll(async ({ request }) => {
  for (const id of [...made].reverse()) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
})

interface Seen {
  t0: number
  /** Where the click's time was read (event-start.ts). */
  t0From: EventStartFrom
  frames: number[]
  fetches: Array<{ url: string; method: string; start: number; end: number | null }>
  commits: Array<{ at: number; n: number }>
  loafs: Array<{ start: number; duration: number; blocking: number; renderStart: number; styleAndLayoutStart: number; scripts: Array<{ invoker: string; fn: string; src: string; duration: number; start: number }> }>
  ghostAt: number[]
}

/** Before the first load: every threads request and every long animation frame of the page, on its own clock. */
async function instrument(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __dn: { fetches: unknown[]; loafs: unknown[] } }
    w.__dn = { fetches: [], loafs: [] }
    const orig = window.fetch.bind(window)
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (!/\/threads/.test(url)) return orig(input, init)
      const row = { url: url.replace(/^.*\/api/, '/api'), method: init?.method ?? 'GET', start: performance.now(), end: null as number | null }
      w.__dn.fetches.push(row)
      return orig(input, init).then((r) => { row.end = performance.now(); return r }, (e: unknown) => { row.end = performance.now(); throw e })
    }
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as unknown as Array<Record<string, unknown> & { scripts?: Array<Record<string, unknown>> }>) {
          w.__dn.loafs.push({
            start: e.startTime, duration: e.duration, blocking: e.blockingDuration ?? 0, renderStart: e.renderStart ?? 0, styleAndLayoutStart: e.styleAndLayoutStart ?? 0,
            scripts: (e.scripts ?? []).map((s) => ({ invoker: String(s.invoker ?? ''), fn: String(s.sourceFunctionName ?? ''), src: String(s.sourceURL ?? '').replace(/^.*\//, ''), duration: Number(s.duration ?? 0), start: Number(s.startTime ?? 0) })),
          })
        }
      }).observe({ type: 'long-animation-frame', buffered: false })
    } catch { /* no long animation frames in this engine */ }
  })
}

async function record(page: Page): Promise<void> {
  await installEventStart(page)
  await page.evaluate(() => {
    const w = window as unknown as { __dn: { fetches: unknown[]; loafs: unknown[] }; __rec: Seen & { stop: boolean } }
    w.__dn.fetches.length = 0
    w.__dn.loafs.length = 0
    const rec = { t0: 0, t0From: 'event' as EventStartFrom, frames: [] as number[], fetches: [], commits: [] as Array<{ at: number; n: number }>, loafs: [], ghostAt: [] as number[], stop: false }
    w.__rec = rec as unknown as Seen & { stop: boolean }
    // On the page's clock (event-start.ts): from the listener where the click's own time is on another.
    document.addEventListener('click', (e) => { if (!rec.t0) { const s = (window as unknown as EventStartPage).__walnutEventStart(e); rec.t0 = s.t0; rec.t0From = s.from } }, true)
    new MutationObserver((records) => { if (!rec.stop) rec.commits.push({ at: performance.now(), n: records.length }) }).observe(document.body, { childList: true, subtree: true, characterData: true })
    // Only stamps and one query a frame: the recorder itself reads no style and no layout.
    const tick = (ts: number) => {
      if (rec.stop) return
      rec.frames.push(ts)
      if (document.querySelector('[data-testid="thread-leaving"]')) rec.ghostAt.push(ts)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

async function stop(page: Page): Promise<Seen> {
  const seen = await page.evaluate(() => {
    const w = window as unknown as { __dn: { fetches: Seen['fetches']; loafs: Seen['loafs'] }; __rec: Seen & { stop: boolean } }
    w.__rec.stop = true
    return { ...w.__rec, fetches: [...w.__dn.fetches], loafs: [...w.__dn.loafs] }
  })
  sayStart('the close\'s frames', seen.t0From)
  return seen
}

/** Every gap between frames from the press on, with its phase (where its frame was drawn) and what ran in it. */
function analyse(s: Seen, endMs?: number) {
  const ph = phases(endMs)
  const phaseOf = (t: number) => ph.find((p) => t >= p.from && t < p.to)?.name ?? 'after'
  const rel = (t: number) => Math.round(t - s.t0)
  const gaps: Array<{ from: number; to: number; ms: number; phase: string; ran: string[] }> = []
  let prev = s.t0
  for (const f of s.frames) {
    if (f <= s.t0) continue
    const ms = f - prev
    if (ms > 34) {
      const ran: string[] = []
      for (const x of s.fetches) if (x.end !== null && x.end >= prev - 5 && x.end <= f) ran.push(`answer ${x.method} ${x.url.replace(/[a-z0-9]{8,}/gi, '<id>')} (sent at ${rel(x.start)})`)
      const commits = s.commits.filter((c) => c.at >= prev && c.at <= f)
      if (commits.length) ran.push(`${commits.length} DOM commits (${commits.reduce((a, c) => a + c.n, 0)} records)`)
      for (const l of s.loafs.filter((l) => l.start < f && l.start + l.duration > prev)) {
        ran.push(`long frame ${Math.round(l.duration)} ms (style+layout from ${Math.round(l.styleAndLayoutStart ? l.start + l.duration - l.styleAndLayoutStart : 0)} ms before its end): ${l.scripts.map((x) => `${x.invoker || x.fn} ${Math.round(x.duration)} ms`).join(', ')}`)
      }
      gaps.push({ from: rel(prev), to: rel(f), ms: Math.round(ms), phase: phaseOf(f - s.t0), ran })
    }
    prev = f
  }
  const byPhase: Record<string, { longestGapMs: number; frames: number }> = {}
  prev = s.t0
  for (const p of ph) byPhase[p.name] = { longestGapMs: 0, frames: 0 }
  for (const f of s.frames) {
    if (f <= s.t0) continue
    const name = phaseOf(f - s.t0)
    if (byPhase[name]) { byPhase[name]!.longestGapMs = Math.max(byPhase[name]!.longestGapMs, Math.round(f - prev)); byPhase[name]!.frames += 1 }
    prev = f
  }
  const fetches = s.fetches.filter((x) => x.start >= s.t0 - 5).map((x) => ({ what: `${x.method} ${x.url.replace(/[a-z0-9]{8,}/gi, '<id>')}`, sent: rel(x.start), answered: x.end === null ? null : rel(x.end), answeredIn: x.end === null ? null : phaseOf(x.end - s.t0) }))
  const commits = s.commits.filter((c) => c.at >= s.t0).map((c) => ({ at: rel(c.at), phase: phaseOf(c.at - s.t0), records: c.n }))
  return { phases: ph, byPhase, gaps, fetches, commits, ghostGoneAt: s.ghostAt.length ? rel(s.ghostAt.at(-1)!) : null }
}

test(`a close in a list of ${CARDS} long cards: what runs in each phase`, async ({ page, browserName }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const rows: Array<Record<string, unknown>> = []
  page.on('console', (m) => {
    if (!/card he took away: left|card left with the close motion/.test(m.text())) return
    void m.args()[1]?.jsonValue().then((v) => rows.push(v as Record<string, unknown>), () => {})
  })
  await instrument(page)
  await isolateUiPrefs(page)
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  await pinPageFlags(page, ON)
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const list = page.locator(`${PANE} [data-testid="org-thread-list"][data-show="open"] > [data-testid="org-thread"]`)
  await expect(list).toHaveCount(CARDS, { timeout: 60_000 })
  const order = await list.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.threadId!))
  const target = order[2]!
  const below = order[3]!
  const heights = await list.evaluateAll((els) => els.slice(0, 6).map((e) => Math.round(e.getBoundingClientRect().height)))
  const ack = page.locator(CARD(target)).getByTestId('org-thread-ack')
  await ack.scrollIntoViewIfNeeded()
  await ack.hover()
  const from = (await page.locator(CARD(target)).boundingBox())!
  const cdp = browserName === 'chromium' ? await page.context().newCDPSession(page) : null
  await cdp?.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  await afterRest(page, 30)
  await record(page)
  await ack.click()
  // The whole close, then the page at rest for about a second more (what lands after it is "after").
  await untilGone(page, 20_000)
  await afterRest(page, 60, 20_000)
  const seen = await stop(page)
  await cdp?.send('Emulation.setCPUThrottlingRate', { rate: 1 })
  // Ended: no copy left, the card below in the place of the one that left.
  await expect(page.locator(`${PANE} [data-testid="thread-leaving"]`)).toHaveCount(0)
  await expect.poll(async () => Math.round((await page.locator(CARD(below)).boundingBox())!.y - from.y), { timeout: 10_000 }).toBe(0)
  await expect.poll(() => rows.length, { timeout: 15_000 }).toBeGreaterThan(0)
  // The glide ends where the motion said it ended (its row's ms, from his press); after it nothing moves.
  const played = (rows.find((r) => r.motion) as { motion?: { ms?: number } } | undefined)?.motion?.ms
  const out = { engine: browserName, cpuSlowdown: cdp ? 4 : 1, cards: CARDS, heights, ...analyse(seen, played), report: rows }
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(`${OUT}/density-${test.info().project.name}.json`, JSON.stringify(out, null, 2))
  console.log('close motion at density', JSON.stringify({ engine: out.engine, cpuSlowdown: out.cpuSlowdown, byPhase: out.byPhase, fetches: out.fetches, report: rows }))
  for (const g of out.gaps.filter((x) => x.ms > 50)) console.log(`gap ${g.ms} ms (${g.from} to ${g.to}, ${g.phase}): ${g.ran.join('; ') || 'nothing seen'}`)
  const motion = (rows.find((r) => r.motion) as { motion?: Record<string, unknown> } | undefined)?.motion
  expect(motion, 'his leave row carries what the motion did').toMatchObject({ played: true, kind: 'his' })
  // The report says where the longest gap was, and the longest gap of what moves (fade and glide) alone.
  if ('holdMs' in (plan as object) || 'HOLD_MS' in (plan as object)) {
    expect(Object.keys(motion!)).toEqual(expect.arrayContaining(['longestGapPhase', 'motionGapMs', 'holdMs']))
    expect(['grey', 'hold', 'fade', 'glide']).toContain(motion!.longestGapPhase)
  }
  expect(errors).toEqual([])
})
