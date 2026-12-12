/**
 * What a hidden page does (opt-in measurement: PW_HIDDEN_WORK=1).
 *
 * 2026-12-12: the Mac app's page sat hidden on the Org page (seven chats, three of them working)
 * while its process went from about 1.0 to 2.3 GB, mostly WebKit malloc, and its chat history logged
 * "slow commit" lines of 15 to 45 s. This spec opens the soak fixture's Org page with long chats,
 * hides it the way WKWebView hides it, replays the measured push mix, and reads what the hidden page
 * did meanwhile: React commits and the counted components' draws, requests by path, CPU by function
 * (Chromium's sampling profiler), allocation by call site (sampling heap profiler), the heap after a
 * forced GC and DOM nodes before and after.
 *
 * Run (clouddev): PW_HIDDEN_WORK=1 PW_SOAK_LONG_TURNS=120 bun x playwright test hidden-page-work
 *   --project chromium --retries=0. PW_HIDDEN_HOURS (default 0.5) sets the replay; results land in
 *   /tmp/hidden-work/<label>.json (PW_HIDDEN_LABEL, default "run"); PW_HIDDEN_HEAP_DIFF=1 prints what
 *   the hidden time left on the heap, by constructor.
 *
 * It records and judges nothing it measures: no CPU or long task budget (the rules for one, a
 * reference draw and the production bundle, are in browser-spec-ratchets.test.ts), so it reads no
 * main-thread task clock; script time and the profiler say where the CPU went.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { expect, test, type CDPSession, type Page } from '@playwright/test'
import { bunRuntime } from '../../helpers/bun-runtime.js'
import { reservePort } from './fixture-port'
import { heapByConstructor, heapGrowth } from './heap-by-constructor'

const ON = process.env.PW_HIDDEN_WORK === '1'
const HOURS = Number(process.env.PW_HIDDEN_HOURS ?? 0.5)
const LABEL = process.env.PW_HIDDEN_LABEL ?? 'run'

interface Fixture { port: number; home: string; leadSessionId: string; liveSessionId: string }
let fixture: Fixture | null = null
let child: ChildProcessWithoutNullStreams | null = null

test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1280, height: 860 } })
test.skip(!ON, 'opt-in measurement: PW_HIDDEN_WORK=1')

test.beforeAll(async () => {
  if (!ON) return
  test.setTimeout(420_000)
  const port = await reservePort()
  let output = ''
  child = spawn(bunRuntime(), ['tests/e2e/browser/page-memory-soak-server.ts'], {
    cwd: process.cwd(),
    // hidden_page_rests on unless PW_HIDDEN_RESTS=0 (the page as before, for the other side of a comparison).
    env: { PW_SOAK_TASKS: '1227', PW_SOAK_RESULT_CHARS: '1500', ...process.env, PW_SOAK_PORT: String(port), PW_SOAK_ORG: '1', ...(process.env.PW_HIDDEN_RESTS === '0' ? {} : { PW_SOAK_EXPERIMENTS: 'hidden_page_rests' }) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (c) => { output = `${output}${String(c)}`.slice(-20_000) })
  child.stderr.on('data', (c) => { output = `${output}${String(c)}`.slice(-20_000) })
  fixture = await new Promise<Fixture>((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error(`Soak fixture did not start\n${output.slice(-8000)}`)), 400_000)
    const timer = setInterval(() => {
      const match = /SOAK_READY (\{.*\})/.exec(output)
      if (match) { clearInterval(timer); clearTimeout(deadline); resolve(JSON.parse(match[1]!) as Fixture) }
      else if (child!.exitCode !== null) { clearInterval(timer); clearTimeout(deadline); reject(new Error(`Soak fixture exited\n${output.slice(-8000)}`)) }
    }, 250)
  })
})

test.afterAll(async () => {
  if (child && child.exitCode === null) {
    const exited = new Promise<void>((resolve) => child!.once('exit', () => resolve()))
    child.kill('SIGTERM')
    const graceful = await Promise.race([exited.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 20_000))])
    if (!graceful) child.kill('SIGKILL')
  }
  for (const dir of fixture ? [fixture.home, `${fixture.home}-web`] : []) await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
})

async function replay(hours: number): Promise<Record<string, number> | null> {
  const done = path.join(fixture!.home, 'soak-replay-done.json')
  await fs.rm(done, { force: true })
  await fs.writeFile(path.join(fixture!.home, 'soak-replay.json'), JSON.stringify({ hours }))
  const deadline = Date.now() + Math.max(120_000, hours * 8 * 60_000)
  while (Date.now() < deadline) {
    const counts = await fs.readFile(done, 'utf8').then((t) => JSON.parse(t) as Record<string, number>, () => null)
    if (counts) return counts
    await new Promise((r) => setTimeout(r, 1000))
  }
  return null
}

/** Installed before the app: the WKWebView hiding, React's commit hook, a request tally. */
function instrument(): void {
  const w = window as unknown as Record<string, unknown>
  try { delete (window as { requestIdleCallback?: unknown }).requestIdleCallback } catch { /* read-only */ }
  ;(window as { requestIdleCallback?: unknown }).requestIdleCallback = undefined
  w.__walnutRenderCounts = {}
  const tally = { commits: 0, fetches: {} as Record<string, number>, fetchCount: 0, drawn: {} as Record<string, number> }
  // Which components drew in a commit, the way React's devtools tell: walk only the paths the commit
  // changed (a subtree whose child list is the one before was not entered), and count a component
  // React called (PerformedWork, flag 1) or mounted.
  interface Fiber { tag: number; flags: number; type: unknown; child: Fiber | null; sibling: Fiber | null; alternate: Fiber | null }
  const nameOf = (type: unknown): string | null => {
    if (!type) return null
    if (typeof type === 'function') return (type as { displayName?: string; name?: string }).displayName || (type as { name?: string }).name || 'anonymous'
    const t = type as { displayName?: string; render?: unknown; type?: unknown }
    return t.displayName || (t.render ? nameOf(t.render) : t.type ? nameOf(t.type) : null)
  }
  const drawnIn = (top: Fiber, into: Record<string, number>) => {
    const stack: Fiber[] = [top]
    while (stack.length) {
      const f = stack.pop()!
      const prev = f.alternate
      if ((f.tag === 0 || f.tag === 1 || f.tag === 11 || f.tag === 14 || f.tag === 15) && (!prev || (f.flags & 1))) {
        const n = nameOf(f.type)
        if (n) into[n] = (into[n] ?? 0) + 1
      }
      if (prev && f.child === prev.child) continue
      for (let c = f.child; c; c = c.sibling) stack.push(c)
    }
  }
  w.__hiddenTally = tally
  // React calls this hook on every commit, production build included (react-dom injectInternals).
  w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    isDisabled: false, supportsFiber: true, renderers: new Map(),
    inject: () => 1, checkDCE: () => {}, onScheduleFiberRoot: () => {},
    onCommitFiberRoot: (_id: number, root: { current: Fiber }) => { tally.commits += 1; drawnIn(root.current, tally.drawn) }, onCommitFiberUnmount: () => {}, onPostCommitFiberRoot: () => {},
  }
  const realFetch = window.fetch.bind(window)
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const p = new URL(url, location.href).pathname.replace(/\/[0-9a-z]{8}-[0-9a-z-]{27}/g, '/<id>').replace(/\/(sess|t)-soak-[a-z0-9-]+/g, '/<id>')
    tally.fetchCount += 1
    tally.fetches[p] = (tally.fetches[p] ?? 0) + 1
    return realFetch(input, init)
  }
  w.__hide = () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    const held: FrameRequestCallback[] = []
    window.requestAnimationFrame = (cb) => { held.push(cb); return held.length }
    window.cancelAnimationFrame = () => {}
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('blur'))
  }
}

interface Snapshot { heapAfterGc: number; nodes: number; metrics: Record<string, number>; tally: { commits: number; fetchCount: number; fetches: Record<string, number>; drawn: Record<string, number> }; draws: Record<string, number> }

async function snapshot(page: Page, cdp: CDPSession): Promise<Snapshot> {
  const metrics = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
  for (let i = 0; i < 3; i += 1) await cdp.send('HeapProfiler.collectGarbage')
  const heapAfterGc = (await cdp.send('Runtime.getHeapUsage')).usedSize
  const page_ = await page.evaluate(() => {
    const w = window as unknown as { __hiddenTally: Snapshot['tally']; __walnutRenderCounts: Record<string, number> }
    return { nodes: document.getElementsByTagName('*').length, tally: JSON.parse(JSON.stringify(w.__hiddenTally)), draws: { ...w.__walnutRenderCounts } }
  })
  return { heapAfterGc, metrics, ...page_ }
}

const diffCounts = (a: Record<string, number>, b: Record<string, number>) => Object.fromEntries(
  Object.entries(b).map(([k, v]) => [k, v - (a[k] ?? 0)] as const).filter(([, d]) => d > 0).sort((x, y) => y[1] - x[1]),
)

interface ProfileNode { id: number; callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number }; hitCount?: number; children?: number[] }
/** Self time by function, from a CPU profile (sampling). */
function topSelf(profile: { nodes: ProfileNode[]; samples: number[]; timeDeltas: number[] }, top = 25): Array<[string, number]> {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]))
  const ms = new Map<string, number>()
  profile.samples.forEach((id, i) => {
    const n = byId.get(id)!
    const f = n.callFrame
    const key = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}:${f.columnNumber + 1}`
    ms.set(key, (ms.get(key) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000)
  })
  return [...ms.entries()].sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, v]) => [k, Math.round(v)])
}
interface SamplingNode { callFrame: ProfileNode['callFrame']; selfSize: number; children: SamplingNode[] }
/** Allocated bytes by call site (sampling heap profile), self. */
function topAlloc(root: SamplingNode, top = 25): Array<[string, number]> {
  const by = new Map<string, number>()
  const walk = (n: SamplingNode) => {
    const f = n.callFrame
    const key = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}:${f.columnNumber + 1}`
    by.set(key, (by.get(key) ?? 0) + n.selfSize)
    n.children.forEach(walk)
  }
  walk(root)
  return [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, v]) => [k, Math.round(v / 1024)])
}

test('what the Org page does while hidden', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'CDP readings')
  test.setTimeout(60 * 60_000)
  await page.addInitScript(instrument)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  await cdp.send('HeapProfiler.enable')
  await cdp.send('Profiler.enable')
  await page.goto(`http://127.0.0.1:${fixture!.port}/org?open=session:${fixture!.leadSessionId}`)
  await expect(page.locator('.session-panel').first()).toBeVisible({ timeout: 90_000 })
  await expect.poll(() => page.locator('.session-panel').count(), { timeout: 60_000 }).toBeGreaterThanOrEqual(2)
  await expect.poll(() => page.locator('.session-msg').count(), { timeout: 60_000 }).toBeGreaterThan(10)
  await page.waitForTimeout(15_000)

  await page.evaluate(() => (window as unknown as { __hide: () => void }).__hide())
  await page.waitForTimeout(3_000)
  const before = await snapshot(page, cdp)
  // PW_HIDDEN_HEAP_DIFF=1: what the hidden time left on the heap, by constructor.
  const heapDiff = process.env.PW_HIDDEN_HEAP_DIFF === '1'
  const snapBefore = heapDiff ? await heapByConstructor(cdp) : null
  await cdp.send('Profiler.setSamplingInterval', { interval: 1000 })
  await cdp.send('Profiler.start')
  await cdp.send('HeapProfiler.startSampling', { samplingInterval: 32_768 })
  // The heap as it runs (no forced collection, so a page that churns shows it), every 20 s.
  const series: Array<[number, number]> = []
  const t0 = Date.now()
  let sampling = true
  const sampler = (async () => {
    while (sampling) {
      const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]))
      series.push([Math.round((Date.now() - t0) / 1000), Math.round(m.JSHeapUsedSize! / 2 ** 20)])
      await new Promise((r) => setTimeout(r, 20_000))
    }
  })()
  const pushes = await replay(HOURS)
  sampling = false
  await sampler
  expect(pushes, 'the replay finished').not.toBeNull()
  await page.waitForTimeout(5_000)
  const { profile } = await cdp.send('Profiler.stop') as unknown as { profile: { nodes: ProfileNode[]; samples: number[]; timeDeltas: number[] } }
  const { profile: heapProfile } = await cdp.send('HeapProfiler.stopSampling') as unknown as { profile: { head: SamplingNode } }
  const after = await snapshot(page, cdp)
  if (snapBefore) console.log(`[hidden-work] ${LABEL} heap growth by constructor:\n${heapGrowth(snapBefore, await heapByConstructor(cdp))}`)

  const totalAllocKB = topAlloc(heapProfile.head, 1_000_000).reduce((s, [, kb]) => s + kb, 0)
  const result = {
    label: LABEL, hours: HOURS, pushes,
    heapAfterGcMB: [before.heapAfterGc / 2 ** 20, after.heapAfterGc / 2 ** 20].map((v) => Math.round(v * 10) / 10),
    nodes: [before.nodes, after.nodes],
    scriptS: Math.round((after.metrics.ScriptDuration! - before.metrics.ScriptDuration!) * 10) / 10,
    layoutS: Math.round((after.metrics.LayoutDuration! - before.metrics.LayoutDuration!) * 100) / 100,
    recalcStyleS: Math.round((after.metrics.RecalcStyleDuration! - before.metrics.RecalcStyleDuration!) * 100) / 100,
    commits: after.tally.commits - before.tally.commits,
    fetchCount: after.tally.fetchCount - before.tally.fetchCount,
    fetches: diffCounts(before.tally.fetches, after.tally.fetches),
    draws: diffCounts(before.draws, after.draws),
    heapSeriesMB: series.map(([t, mb]) => [`${t}s`, mb]),
    drawnTop: Object.entries(diffCounts(before.tally.drawn, after.tally.drawn)).slice(0, 40),
    allocatedMB: Math.round(totalAllocKB / 1024),
    topSelfMs: topSelf(profile),
    topAllocKB: topAlloc(heapProfile.head),
  }
  await fs.mkdir('/tmp/hidden-work', { recursive: true })
  await fs.writeFile(`/tmp/hidden-work/${LABEL}.json`, JSON.stringify(result, null, 2))
  // One line a reading: the run's output is all a remote runner hands back.
  for (const [k, v] of Object.entries(result)) {
    const text = Array.isArray(v) && Array.isArray(v[0]) ? (v as Array<[string, number]>).map(([a, b]) => `${a}=${b}`).join(' | ') : JSON.stringify(v)
    console.log(`[hidden-work] ${LABEL} ${k}: ${text}`)
  }
})
