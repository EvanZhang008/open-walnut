/**
 * A second that turns while a page switch renders costs the switch nothing: Home > Org on the heavy
 * lab page (click-draws-page.ts) with its four chats working, each with its working line and its
 * clock, and one of them streaming.
 *
 * The router renders a switch in a transition, and React starts that render again for any update of
 * higher priority that lands in it. A working line's second was such an update: state committed at
 * once (flushSync), once a second for each line. Measured on this page before the fix (2026-12-21):
 *  - Chromium, where frames keep coming while React renders: in 6 of 8 switches with the seconds
 *    due inside, each of the four lines' commits started the render again; Org's page drew 4 or 5
 *    times and mounted at 471 to 682 ms, against 283 to 413 ms with no second inside;
 *  - WebKit, where few frames come while React renders and a line is told in a frame: Org's page
 *    drew twice in 2 switches of 24 here, and in 5 of 14 in earlier readings, each time with a
 *    line's commit inside; the second render put the mount 230 to 640 ms later.
 * The seconds are now written into the line's own text node
 * (web/src/components/sessions/StreamingBlockView.tsx WorkingIndicator), and the page's clocks sleep
 * while a switch is in flight (web/src/utils/working-clock.ts, minute-clock.ts).
 *
 * The four lines start together here (their streams are answered in one task), so their seconds
 * turn in one short burst each second and the rest of the second is quiet. Each click is made at an
 * instant chosen by that burst:
 *   turning  just before it, so the seconds come due inside the switch's render
 *   quiet    just after it, so none does (only where the times are compared)
 * and is then sorted by what its own times say (a click whose times say neither is in neither).
 *
 * The server's own pushes are held away from the page while the switches are read (as
 * heavy-working-home.ts holds them for a page read at rest), and the held ones are printed by name.
 * A switch was also seen drawn twice with no line's second in it (2026-12-21: the lab server
 * folders a session a minute and a half after it starts, the page asks for the folders again, and
 * the answer arrived 22 ms into one switch of 80, the one that drew Org twice; how it does so is
 * not read yet). News from the server is not this guard's subject.
 *
 * Held:
 *  - every switch draws Org's page once up to the commit that mounts it, and at least TURNING_MIN of
 *    them had a second come due inside (a count; red with what reached the page in that switch);
 *  - where `times` is asked for (Chromium): a second turning in the switch makes it no later. The
 *    switches are made in pairs, a turning and a quiet one back to back with the order turned each
 *    pair, so both sides are read under the same load; a pair counts when each of its two sorted as
 *    it was clicked. Over ARM such pairs the fastest turning switch mounts, and shows its first
 *    frame, no later than the slowest quiet one. No number of this machine is written here. With
 *    both sides drawn from one distribution the chance of that failing is 1 in 12,870. A machine
 *    so loaded that its render outlasts the quiet part of a second gets too few such pairs, and the
 *    test then says the times were not compared;
 *  - back on Home each line's seconds turn again (the clocks woke).
 *
 * WebKit holds the counts alone (its twin asks for no times): the lab's WebKit renders this switch
 * in about a second, longer than the quiet part of a second, so no switch there is without a second
 * in it and there is nothing to compare with. Its times are read on the Mac.
 */
import { test, expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { HOME_COLUMNS, heardLine, openHeavyHome, rest, type Heard } from './click-draws-page'

const ORG_SHOWN = '[data-testid="org-page"]'
const HOME_SHOWN = '.main-page-wrapper:not(.main-page-wrapper-hidden) .main-page-session-column .session-panel'
const LINE = '.main-page-session-column .session-panel .session-working-meta'
/** The page's top components, counted up to the commit that mounts Org. */
const TOP = ['OrgPage', 'MainPage', 'TasksProvider']

/** Switches wanted on each side (pairs, where the times are compared), the most pairs tried for them, and the fewest switches that must have had a second inside. */
const ARM = 8
const PAIRS_MOST = 12
const TURNING_MIN = 4
/** A streamed word every STREAM_MS once the frame before it is drawn, from STREAM_LEAD_MS before the click. */
const STREAM_MS = 120
const STREAM_LEAD_MS = 700
/** A line is told in the frame after its second turns, and one line a frame: how far behind its second a write may be. */
const TOLD_LATE_MS = 60

type Kind = 'turning' | 'quiet'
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
   *  streaming chat's line is drawn with the switch for its tokens, and reads its second anew). */
  wrote: number[]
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
 * the quiet one, and the burst is the rest. `turning` ends `lead` ms before the burst begins,
 * `quiet` 40 ms after its last line was written.
 */
async function steer(page: Page, kind: Kind, since: number, lead: number, count: number): Promise<Steered> {
  return page.evaluate(({ kind, since, lead, count, notBefore }) => new Promise<{ error?: string; base: number[]; gap: number }>((done) => {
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
      let ends = 0
      phases.forEach((p, i) => {
        const prev = phases[(i + phases.length - 1) % phases.length]!
        const g = i === 0 ? p + 1000 - prev : p - prev
        if (g > gap) { gap = g; begins = p; ends = prev }
      })
      const phase = kind === 'turning' ? (begins - lead + 2000) % 1000 : (ends + 40) % 1000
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
  }), { kind, since, lead, count, notBefore: STREAM_LEAD_MS })
}

/** What a switch's own times say: a second came due well inside its render, or none near it; else neither. */
function sortOf(s: Switched, base: number[]): Kind | 'neither' {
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

const least = (ns: number[]) => Math.min(...ns)
const most = (ns: number[]) => Math.max(...ns)

/**
 * The guard, in the engine of whoever defines it (page-switch-working-draws.spec.ts and its WebKit
 * twin). `times`: the switches with a second in them are also held to be no later than the quiet
 * ones (the header says where that can be read).
 */
export function defineSwitchWorkingDrawsTest({ times }: { times: boolean }): void {
  test.use({ viewport: { width: 1312, height: 790 } })
  test.setTimeout(900_000)

  test(`Home > Org with four chats working and one streaming: Org draws once up to its mount${times ? ', and a second turning in the switch makes it no later' : ''}`, async ({ page, browserName }) => {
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

    /** One switch to Org, clicked at the instant `kind` asks for, read once the page rests. */
    const stream = { sid: HOME_COLUMNS[1]!, msgId: 'switch-working-live' }
    const switchTo = async (kind: Kind, lead: number): Promise<{ read: Switched; steered: Steered }> => {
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
      const steered = await steer(page, kind, mark.since, lead, HOME_COLUMNS.length)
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
          wrote: (w.__lineWrote as Array<{ line: number; at: number }>).filter((x) => x.at > z.at && x.at < z.commitAt - 3).map((x) => x.line),
          heard: (w.__heard as Array<{ at: number; what: string }>).filter((h) => h.at >= z.at && h.at <= z.commitAt),
        }
        /* eslint-enable @typescript-eslint/no-explicit-any */
      }, mark.clicks)
      return { read, steered }
    }

    // One switch for the lab alone: how long this machine's render is, to aim a second inside it.
    const first = await switchTo('quiet', 0)
    expect(first.read.commitAt, 'the commit that mounts Org was seen').toBeGreaterThan(first.read.at)
    let render = first.read.commitAt - first.read.at
    await backHome()

    const sorted: Record<Kind | 'neither', number> = { turning: 0, quiet: 0, neither: 0 }
    const redone: string[] = []
    let gap = first.steered.gap
    let n = 0
    /** One read switch: printed, counted by what its times say, and held to one draw of Org's page. */
    const one = async (kind: Kind): Promise<{ read: Switched; as: Kind | 'neither' }> => {
      // The burst begins a third into the render: past its start, and with most of it still to come.
      const { read, steered } = await switchTo(kind, Math.max(45, Math.round(render * 0.35)))
      const as = sortOf(read, steered.base)
      sorted[as]++
      render = (render + (read.commitAt - read.at)) / 2
      gap = steered.gap
      const line = { n, clicked: kind, sort: as, mount: Math.round(read.commitAt - read.at), paint: read.paint, settled: read.settled, draws: read.draws, wrote: read.wrote, quietMs: steered.gap }
      console.log(`SWITCH-WORKING ${browserName} ${JSON.stringify(line)}`)
      if (read.draws.OrgPage !== 1) redone.push(`switch ${n} (${as}): Org's page drew ${read.draws.OrgPage} times up to its mount at ${line.mount} ms, the seconds of lines [${read.wrote.join(', ')}] were written before it; reached the page: ${heardLine(read.heard, read.at)}`)
      n++
      await backHome()
      return { read, as }
    }

    // The pairs whose two switches each sorted as clicked: one switch for each side, back to back.
    const turning: Switched[] = []
    const quiet: Switched[] = []
    if (times) {
      for (let pair = 0; pair < PAIRS_MOST && turning.length < ARM; pair++) {
        const order: Kind[] = pair % 2 ? ['quiet', 'turning'] : ['turning', 'quiet']
        const a = await one(order[0]!)
        const b = await one(order[1]!)
        if (a.as !== order[0] || b.as !== order[1]) continue
        ;(order[0] === 'turning' ? turning : quiet).push(a.read)
        ;(order[1] === 'turning' ? turning : quiet).push(b.read)
      }
    } else {
      for (let i = 0; i < ARM; i++) await one('turning')
    }

    const mounts = (side: Switched[]) => side.map((s) => Math.round(s.commitAt - s.at))
    const paints = (side: Switched[]) => side.map((s) => s.paint)
    const heldPushes = await page.evaluate(() => (window as unknown as { __heldPushes: Record<string, number> }).__heldPushes)
    console.log(`SWITCH-WORKING ${browserName} sum ${JSON.stringify({
      switches: n, sorted, redone: redone.length, heldPushes, pairs: turning.length,
      mountTurning: mounts(turning), mountQuiet: mounts(quiet), paintTurning: paints(turning), paintQuiet: paints(quiet),
    })}`)

    expect(sorted.turning, 'switches with a line\'s second due inside their render: the lab put too few there to judge by').toBeGreaterThanOrEqual(TURNING_MIN)
    expect(redone, 'Org\'s page draws once from the click to the commit that mounts it, whatever second turns meanwhile').toEqual([])

    // No later for a second turning in it, by this run's own quiet switches.
    if (!times) {
      // Counts alone (the header says why).
    } else if (turning.length >= ARM) {
      expect(least(mounts(turning)), `the fastest switch with a second turning in it mounts no later than the slowest quiet one (turning ${mounts(turning).join(', ')} ms; quiet ${mounts(quiet).join(', ')} ms)`)
        .toBeLessThanOrEqual(most(mounts(quiet)))
      expect(least(paints(turning)), `and shows its first frame no later (turning ${paints(turning).join(', ')} ms; quiet ${paints(quiet).join(', ')} ms)`)
        .toBeLessThanOrEqual(most(paints(quiet)))
    } else {
      const why = `the times were not compared: ${turning.length} pairs of a turning and a quiet switch in ${PAIRS_MOST} tries, ${ARM} are needed; the render takes about ${Math.round(render)} ms here and the quiet part of a second is ${gap} ms (no switch longer than that is without a second in it)`
      console.log(`SWITCH-WORKING ${browserName} ${why}`)
      test.info().annotations.push({ type: 'not judged', description: why })
    }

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
