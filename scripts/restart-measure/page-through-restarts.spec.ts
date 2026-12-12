/**
 * How many seconds a page is disconnected across a production-style restart, today's (stop, then
 * start) against a restart by handover (experiment restart_handover): its own fixture
 * (playwright.config.ts, server.ts beside it). The Walnut page stays open through RESTART_MEASURE_COUNT
 * restarts (default 5). Disconnected is the union of the time the page's socket (/ws) was down,
 * from its close to the next one's first frame, and the time a probe the page sends every 100 ms
 * (a plain fetch of GET /api/config, with no retry of its own) failed. Also counted: the page's
 * own requests that failed or answered 5xx. A badge in the page shows connected or not, for the video.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'

interface Fixture { port: number; controlPort: number; handover: boolean; root: string }
let fx: Fixture
const port = Number(process.env.RESTART_MEASURE_PORT ?? 3561)
const count = Number(process.env.RESTART_MEASURE_COUNT ?? 5)
/**
 * By handover, the most one restart may keep the page disconnected (ms): its one 4003 close and
 * reconnect. Measured 2026-12-12 on a busy Linux dev host: 2.6 to 4.3 s; a stop then start, 8.0 to 9.0 s.
 */
const handoverMaxDownMs = Number(process.env.RESTART_MEASURE_MAX_DOWN_MS ?? 6_000)

test.skip(!process.env.RESTART_MEASURE_MANIFEST, 'Requires the fixture of scripts/restart-measure/playwright.config.ts')
test.use({ baseURL: `http://localhost:${port}` })

test.beforeAll(() => {
  fx = JSON.parse(fs.readFileSync(process.env.RESTART_MEASURE_MANIFEST!, 'utf8')) as Fixture
  expect(fx.root).toContain('/hom-')
  expect(fx.port).toBe(port)
})

const control = async (method: 'GET' | 'POST', route: string) => {
  const res = await fetch(`http://127.0.0.1:${fx.controlPort}${route}`, { method })
  const body = await res.json() as Record<string, unknown>
  if (!res.ok) throw new Error(`control ${route}: ${String(body.error)}`)
  return body
}

async function openWalnut(page: Page) {
  await page.setContent(`<a href="http://localhost:${port}/">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut' }).click()
  await page.waitForLoadState('load')
  await expect(page.locator('.main-page')).toBeVisible({ timeout: 120_000 })
}

/** The page's probe and its badge: a fetch every 100 ms, each answer kept with its time. */
async function startProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __probe: Array<{ t: number; ok: boolean }> }
    w.__probe = []
    const badge = document.createElement('div')
    badge.id = 'restart-measure-badge'
    badge.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;padding:6px 10px;border-radius:8px;font:600 13px system-ui;color:#fff;background:#2e7d32;pointer-events:none'
    badge.textContent = 'connected'
    document.body.appendChild(badge)
    setInterval(() => {
      const t = Date.now()
      fetch('/api/config?restart-probe=1', { cache: 'no-store' }).then((r) => r.ok, () => false).then((ok) => {
        w.__probe.push({ t, ok })
        badge.textContent = ok ? 'connected' : 'disconnected'
        badge.style.background = ok ? '#2e7d32' : '#c62828'
      })
    }, 100)
  })
}

/** The total length of the union of [from, to] intervals (ms). */
function unionMs(spans: Array<[number, number]>): number {
  const s = spans.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])
  let total = 0
  let cur: [number, number] | null = null
  for (const [a, b] of s) {
    if (!cur || a > cur[1]) { if (cur) total += cur[1] - cur[0]; cur = [a, b] } else cur[1] = Math.max(cur[1], b)
  }
  return total + (cur ? cur[1] - cur[0] : 0)
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : 0 }

test(`a page through ${count} production-style restarts`, async ({ page }) => {
  // The page's sockets: when each was made, its first frame (connected), its close.
  const sockets: Array<{ made: number; connected?: number; closed?: number }> = []
  page.on('websocket', (ws) => {
    if (!new URL(ws.url()).pathname.startsWith('/ws')) return
    const rec: (typeof sockets)[number] = { made: Date.now() }
    sockets.push(rec)
    ws.on('framereceived', () => { rec.connected ??= Date.now() })
    ws.on('close', () => { rec.closed = Date.now() })
  })
  const failed: Array<{ t: number; what: string }> = []
  page.on('requestfailed', (r) => {
    const u = new URL(r.url())
    if (u.pathname.startsWith('/api/') && !u.search.includes('restart-probe')) failed.push({ t: Date.now(), what: `${r.method()} ${u.pathname}: ${r.failure()?.errorText ?? 'failed'}` })
  })
  page.on('response', (r) => {
    const u = new URL(r.url())
    if (r.status() >= 500 && u.pathname.startsWith('/api/') && !u.search.includes('restart-probe')) failed.push({ t: Date.now(), what: `${r.request().method()} ${u.pathname}: ${r.status()}` })
  })

  await openWalnut(page)
  await expect.poll(() => sockets.some((s) => s.connected && !s.closed), { timeout: 60_000 }).toBe(true)
  await startProbe(page)
  const probe = async () => page.evaluate(() => (window as unknown as { __probe: Array<{ t: number; ok: boolean }> }).__probe.slice())
  await expect.poll(async () => (await probe()).filter((p) => p.ok).length, { timeout: 30_000 }).toBeGreaterThan(5)

  const runs: Array<Record<string, unknown>> = []
  for (let i = 1; i <= count; i++) {
    const from = Date.now()
    const r = await control('POST', '/restart')
    expect(r.outcome, String(r.reason)).toBe('committed')
    // Back: a connected socket made after the last close, and the probe answering again.
    await expect.poll(async () => {
      const last = sockets.at(-1)
      const p = await probe()
      return !!last?.connected && !last.closed && p.length > 0 && p.at(-1)!.ok
    }, { timeout: 300_000 }).toBe(true)
    // A few quiet seconds, so a late drop is in this restart's window.
    const settle = Date.now() + 3_000
    await expect.poll(() => Date.now() >= settle, { timeout: 10_000 }).toBe(true)
    const to = Date.now()
    const p = (await probe()).filter((x) => x.t >= from && x.t <= to)
    const httpSpans: Array<[number, number]> = []
    for (let k = 0; k < p.length; k++) {
      if (p[k]!.ok) continue
      const start = p[k]!.t
      while (k < p.length && !p[k]!.ok) k++
      httpSpans.push([start, k < p.length ? p[k]!.t : to])
    }
    const wsSpans: Array<[number, number]> = []
    sockets.forEach((s, k) => {
      if (!s.closed || s.closed < from || s.closed > to) return
      const next = sockets.slice(k + 1).find((n) => n.connected)
      wsSpans.push([s.closed, next?.connected ?? to])
    })
    const run = {
      restart: i,
      mode: r.mode,
      launcherMs: Number(r.answeredAt) - Number(r.askedAt),
      disconnectedMs: unionMs([...httpSpans, ...wsSpans]),
      socketDownMs: unionMs(wsSpans),
      probeDownMs: unionMs(httpSpans),
      socketCloses: wsSpans.length,
      failedProbes: p.filter((x) => !x.ok).length,
      probes: p.length,
      failedPageRequests: failed.filter((f) => f.t >= from && f.t <= to).map((f) => f.what),
    }
    console.log(`restart ${i} (${run.mode}): disconnected ${(run.disconnectedMs / 1000).toFixed(2)} s (socket ${(run.socketDownMs / 1000).toFixed(2)} s, probe ${(run.probeDownMs / 1000).toFixed(2)} s), ${run.failedProbes}/${run.probes} probes failed, ${run.failedPageRequests.length} page requests failed`)
    runs.push(run)
  }
  const down = runs.map((r) => Number(r.disconnectedMs))
  const summary = {
    handover: fx.handover,
    restarts: runs.length,
    medianDisconnectedMs: median(down),
    worstDisconnectedMs: Math.max(...down),
    failedPageRequests: runs.reduce((n, r) => n + (r.failedPageRequests as string[]).length, 0),
    failedProbes: runs.reduce((n, r) => n + Number(r.failedProbes), 0),
    runs,
  }
  const out = process.env.RESTART_MEASURE_OUT ?? path.join('/tmp/restart-handover-measure', `${fx.handover ? 'on' : 'off'}.json`)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, JSON.stringify(summary, null, 2))
  console.log(`RESTART_MEASURE ${JSON.stringify({ ...summary, runs: undefined })}`)
  expect(runs).toHaveLength(count)
  if (fx.handover) {
    // What a restart by handover promises the page: none of its own requests fail, and it is back within the bound.
    for (const r of runs) {
      expect(r.mode, `restart ${String(r.restart)} was no handover`).toBe('handover')
      expect(r.failedPageRequests, `restart ${String(r.restart)}`).toEqual([])
      expect(Number(r.disconnectedMs), `restart ${String(r.restart)} disconnected the page longer than ${handoverMaxDownMs} ms`).toBeLessThanOrEqual(handoverMaxDownMs)
    }
  }
})
