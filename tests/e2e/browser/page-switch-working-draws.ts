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
 *  - back on Home each line's seconds turn again (the clocks woke).
 * No time is compared. A comparison of one run's switches with and without a second inside was
 * tried here and was no guard: never red on the front end as it was, and on a loaded machine it
 * mostly could not judge. Nothing holds this switch's times in either engine.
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
import { HOME_COLUMNS, heardLine, openHeavyHome, rest, type Heard } from './click-draws-page'

const ORG_SHOWN = '[data-testid="org-page"]'
const HOME_SHOWN = '.main-page-wrapper:not(.main-page-wrapper-hidden) .main-page-session-column .session-panel'
const LINE = '.main-page-session-column .session-panel .session-working-meta'
/** The page's top components, counted up to the commit that mounts Org. */
const TOP = ['OrgPage', 'MainPage', 'TasksProvider']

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
  /** The lines whose seconds were written after the click and before that commit (not in it: the
   *  streaming chat's line is drawn with the switch for its tokens, and reads its second anew),
   *  each with how many ms after the click. */
  wrote: Array<{ line: number; ms: number }>
  heard: Heard[]
}

/**
 * Before the app: each working chat's stream answered in the page (as heavy-working-home.ts does),
 * all of them in one task once each has asked, so their lines start within one draw of each other;
 * a stream of words for one chat; and each marked click watched to the commit that mounts Org.
 */
function installLab({ streams, top, period }: { streams: Record<string, unknown>; top: string[]; period: number }): void {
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

  // A marked click, watched to the commit that puts Org's page in the document.
  document.addEventListener('click', (e) => {
    if (!e.isTrusted || !w.__switchMarked) return
    w.__switchMarked = false
    const counts = w.__walnutRenderCounts as Record<string, number>
    const before = { ...counts }
    const out = { at: performance.now(), commitAt: -1, draws: {} as Record<string, number> }
    w.__switch = out
    const watch = new MutationObserver(() => {
      if (!document.querySelector('[data-testid="org-page"]')) return
      watch.disconnect()
      out.commitAt = performance.now()
      for (const k of top) out.draws[k] = (counts[k] ?? 0) - (before[k] ?? 0)
    })
    watch.observe(document.documentElement, { subtree: true, childList: true })
  }, true)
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

  test('Home > Org with four chats working and one streaming: the task provider and Org\'s page draw once up to Org\'s mount', async ({ page, browserName }) => {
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
    await page.addInitScript(installLab, { streams, top: TOP, period: STREAM_MS })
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
    const switchTo = async (lead: number): Promise<{ read: Switched; steered: Steered }> => {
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
      await page.mouse.click(x, y)
      await atOrg()
      await page.waitForFunction((i) => (((window as unknown as { __clicks: Array<{ settled: number }> }).__clicks[i]?.settled) ?? -1) >= 0, mark.clicks, { timeout: 30_000 })
      await page.evaluate(() => (window as unknown as { __stream: (feed: null) => void }).__stream(null))
      await rest(page)
      const read = await page.evaluate((i) => {
        /* eslint-disable @typescript-eslint/no-explicit-any */
        const w = window as any
        const z = w.__switch as { at: number; commitAt: number; draws: Record<string, number> }
        const c = w.__clicks[i] as { paint: number; settled: number }
        return {
          ...z, paint: c.paint, settled: c.settled,
          wrote: (w.__lineWrote as Array<{ line: number; at: number }>).filter((x) => x.at > z.at && x.at < z.commitAt - 3).map((x) => ({ line: x.line, ms: Math.round(x.at - z.at) })),
          heard: (w.__heard as Array<{ at: number; what: string }>).filter((h) => h.at >= z.at && h.at <= z.commitAt),
        }
        /* eslint-enable @typescript-eslint/no-explicit-any */
      }, mark.clicks)
      return { read, steered }
    }

    // One switch for the lab alone: how long this machine's render is, to aim a second inside it.
    const first = await switchTo(45)
    expect(first.read.commitAt, 'the commit that mounts Org was seen').toBeGreaterThan(first.read.at)
    let render = first.read.commitAt - first.read.at
    await backHome()

    const sorted: Record<Sort, number> = { turning: 0, quiet: 0, neither: 0 }
    const redone: string[] = []
    // The read switches: each printed, counted by what its times say, and held to one draw of the task provider and of Org's page.
    for (let n = 0; n < switches; n++) {
      // The burst begins a third into the render: past its start, and with most of it still to come.
      const { read, steered } = await switchTo(Math.max(45, Math.round(render * 0.35)))
      const as = sortOf(read, steered.base)
      sorted[as]++
      render = (render + (read.commitAt - read.at)) / 2
      const mount = Math.round(read.commitAt - read.at)
      console.log(`SWITCH-WORKING ${browserName} ${JSON.stringify({ n, sort: as, mount, paint: read.paint, settled: read.settled, draws: read.draws, wrote: read.wrote, quietMs: steered.gap })}`)
      if (read.draws.TasksProvider !== 1 || read.draws.OrgPage !== 1) {
        const wrote = read.wrote.map((x) => `line ${x.line} at ${x.ms} ms`).join(', ') || 'none'
        redone.push(`switch ${n} (${as}): the task provider drew ${read.draws.TasksProvider} times and Org's page ${read.draws.OrgPage} times up to Org's mount at ${mount} ms; lines' seconds written before it: ${wrote}; reached the page: ${heardLine(read.heard, read.at)}`)
      }
      await backHome()
    }

    const heldPushes = await page.evaluate(() => (window as unknown as { __heldPushes: Record<string, number> }).__heldPushes)
    console.log(`SWITCH-WORKING ${browserName} sum ${JSON.stringify({ switches, sorted, redone: redone.length, heldPushes })}`)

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
