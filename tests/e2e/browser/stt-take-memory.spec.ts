/**
 * The page's memory while a dictation take runs for a long time (opt-in measurement, Chromium).
 *
 * 2026-11-30, the Mac app: a take started in a composer on the Org page went on recording after
 * the user moved to Home, with no button left to stop it, for 13 hours (48,065 s), and the page's
 * "JS VM Gigacage" grew about 650 MB an hour to 9.5 GB until WebKit recycled the process. Two
 * things held it: the hook kept a take running after its composer unmounted, and the Web Audio
 * side capture (utils/pcm-stream.ts) kept every Float32 block of the take, at the context's rate
 * (48 kHz: 690 MB an hour), though the live draft reads the recorder's own audio.
 *
 * Scenarios (STT_MEM_MODE): `orphan` closes the session column mid-take, as the navigation did;
 * `mounted` keeps the composer and records on. Each sample forces a GC and reads the JS heap and
 * the ArrayBuffer backing stores (Runtime.getHeapUsage), the synthetic mic's live tracks and the
 * takes the page holds. STT_MEM_SNAPSHOT=1 diffs a heap snapshot at the first and last sample by
 * constructor and prints the retainer path of the newest object of the class that grew most.
 *
 *   STT_MEM_MINUTES=10 STT_MEM_MODE=orphan bun x playwright test stt-take-memory --project chromium --retries=0
 *
 * Results land in /tmp/stt-mem/<mode>.json.
 */
import fs from 'node:fs'
import { test, expect, type Page, type CDPSession } from '@playwright/test'
import { openComposer, stubEngine, useSyntheticMic } from './stt-failure-helpers'

const MINUTES = Number(process.env.STT_MEM_MINUTES ?? 0)
const MODE = process.env.STT_MEM_MODE === 'mounted' ? 'mounted' : 'orphan'
const OUT = '/tmp/stt-mem'
const SAMPLE_MS = 60_000

test.skip(!MINUTES, 'measurement only: set STT_MEM_MINUTES')

interface HeapSnap {
  snapshot: { meta: { node_fields: string[]; node_types: [string[]]; edge_fields: string[]; edge_types: [string[]] } }
  nodes: number[]
  edges: number[]
  strings: string[]
}

async function takeSnapshot(cdp: CDPSession): Promise<HeapSnap> {
  const chunks: string[] = []
  const onChunk = (e: { chunk: string }) => { chunks.push(e.chunk) }
  cdp.on('HeapProfiler.addHeapSnapshotChunk', onChunk)
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
  cdp.off('HeapProfiler.addHeapSnapshotChunk', onChunk)
  return JSON.parse(chunks.join('')) as HeapSnap
}

/** Size and count by class (`object:Float32Array`, `native:system / JSArrayBufferData`, ...). */
function byClass(s: HeapSnap): Map<string, { size: number; count: number }> {
  const f = s.snapshot.meta.node_fields
  const stride = f.length
  const [T, N, S] = [f.indexOf('type'), f.indexOf('name'), f.indexOf('self_size')]
  const types = s.snapshot.meta.node_types[0]
  const out = new Map<string, { size: number; count: number }>()
  for (let i = 0; i < s.nodes.length; i += stride) {
    const type = types[s.nodes[i + T]!]!
    const key = type === 'object' || type === 'closure' || type === 'native' ? `${type}:${s.strings[s.nodes[i + N]!]}` : type
    const row = out.get(key) ?? { size: 0, count: 0 }
    row.size += s.nodes[i + S]!
    row.count++
    out.set(key, row)
  }
  return out
}

/** The path from the GC roots to the newest node of `key`, strong edges only, by BFS. */
function retainerPath(s: HeapSnap, key: string): string {
  const f = s.snapshot.meta.node_fields
  const ns = f.length
  const [T, N, ID, EC] = [f.indexOf('type'), f.indexOf('name'), f.indexOf('id'), f.indexOf('edge_count')]
  const ef = s.snapshot.meta.edge_fields
  const es = ef.length
  const [ET, EN, TO] = [ef.indexOf('type'), ef.indexOf('name_or_index'), ef.indexOf('to_node')]
  const types = s.snapshot.meta.node_types[0]
  const edgeTypes = s.snapshot.meta.edge_types[0]
  const count = s.nodes.length / ns
  const first = new Uint32Array(count + 1)
  for (let i = 0; i < count; i++) first[i + 1] = first[i]! + s.nodes[i * ns + EC]! * es
  const keyOf = (i: number) => {
    const type = types[s.nodes[i * ns + T]!]!
    return type === 'object' || type === 'closure' || type === 'native' ? `${type}:${s.strings[s.nodes[i * ns + N]!]}` : type
  }
  let target = -1
  for (let i = 0; i < count; i++) if (keyOf(i) === key && (target < 0 || s.nodes[i * ns + ID]! > s.nodes[target * ns + ID]!)) target = i
  if (target < 0) return '(none)'
  const parent = new Int32Array(count).fill(-1)
  const via = new Int32Array(count).fill(-1)
  parent[0] = 0
  const queue = new Int32Array(count)
  let head = 0
  let tail = 0
  queue[tail++] = 0
  while (head < tail) {
    const n = queue[head++]!
    if (n === target) break
    for (let e = first[n]!; e < first[n + 1]!; e += es) {
      const et = edgeTypes[s.edges[e + ET]!]
      if (et === 'weak' || et === 'shortcut') continue
      const to = s.edges[e + TO]! / ns
      if (parent[to] !== -1) continue
      parent[to] = n
      via[to] = e
      queue[tail++] = to
    }
  }
  if (parent[target] === -1) return '(unreachable)'
  const hops: string[] = []
  for (let n = target; n !== 0; n = parent[n]!) {
    const e = via[n]!
    const et = edgeTypes[s.edges[e + ET]!]
    const name = et === 'element' || et === 'hidden' ? `[${s.edges[e + EN]}]` : String(s.strings[s.edges[e + EN]!])
    hops.push(`${keyOf(parent[n]!)} -${name}->`)
  }
  return [...hops.reverse(), key].join('\n    ')
}

async function sample(page: Page, cdp: CDPSession, t: number) {
  await page.requestGC()
  await cdp.send('HeapProfiler.collectGarbage')
  const h = await cdp.send('Runtime.getHeapUsage') as { usedSize: number; backingStorageSize?: number }
  const p = await page.evaluate(() => {
    const w = window as unknown as { __micStreams?: MediaStream[]; __walnutDesktop?: { hasUnsavedWork(s: string): boolean } }
    return {
      liveMicTracks: (w.__micStreams ?? []).flatMap((s) => s.getTracks()).filter((tr) => tr.readyState === 'live').length,
      holdsTake: w.__walnutDesktop?.hasUnsavedWork('reload') ?? null,
    }
  })
  return { t, jsUsedMB: +(h.usedSize / 1e6).toFixed(1), arrayBuffersMB: +((h.backingStorageSize ?? 0) / 1e6).toFixed(1), ...p }
}

test(`memory of a ${MINUTES}-minute take (${MODE})`, async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'reads the V8 heap')
  test.setTimeout(MINUTES * 60_000 + 300_000)
  fs.mkdirSync(OUT, { recursive: true })
  await useSyntheticMic(page)
  await stubEngine(page)
  const d = await openComposer(page)
  await d.mic.click()
  await expect(d.mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
  await page.waitForTimeout(5_000)
  if (MODE === 'orphan') {
    // The composer goes away mid-take, as a move to another page took it.
    await d.panel.getByRole('button', { name: 'Close session panel' }).click()
    await expect(d.panel).toHaveCount(0)
  }
  const cdp = await page.context().newCDPSession(page)
  await page.waitForTimeout(30_000)
  const rows = [await sample(page, cdp, 0)]
  console.log(`[stt-mem] ${JSON.stringify(rows[0])}`)
  const snap = process.env.STT_MEM_SNAPSHOT === '1'
  const firstSnap = snap ? byClass(await takeSnapshot(cdp)) : null
  const end = Date.now() + MINUTES * 60_000
  const start = Date.now()
  while (Date.now() < end) {
    await page.waitForTimeout(Math.min(SAMPLE_MS, Math.max(0, end - Date.now())))
    const row = await sample(page, cdp, Math.round((Date.now() - start) / 1000))
    rows.push(row)
    console.log(`[stt-mem] ${JSON.stringify(row)}`)
    fs.writeFileSync(`${OUT}/${MODE}.json`, JSON.stringify(rows, null, 2))
  }
  const a = rows[0]!
  const b = rows[rows.length - 1]!
  const per10 = (x: number, y: number) => +(((y - x) / Math.max(1, b.t)) * 600).toFixed(1)
  console.log(`[stt-mem] ${MODE}: JS heap ${a.jsUsedMB} -> ${b.jsUsedMB} MB (${per10(a.jsUsedMB, b.jsUsedMB)} MB / 10 min), array buffers ${a.arrayBuffersMB} -> ${b.arrayBuffersMB} MB (${per10(a.arrayBuffersMB, b.arrayBuffersMB)} MB / 10 min), live mic tracks ${b.liveMicTracks}, holds a take ${b.holdsTake}`)
  if (firstSnap) {
    const last = await takeSnapshot(cdp)
    const lastBy = byClass(last)
    const grew = [...lastBy.entries()]
      .map(([key, r]) => ({ key, size: r.size - (firstSnap.get(key)?.size ?? 0), count: r.count - (firstSnap.get(key)?.count ?? 0) }))
      .sort((x, y) => y.size - x.size)
      .slice(0, 12)
    console.log(`[stt-mem] grew by class:\n  ${grew.map((g) => `${g.key} ${(g.size / 1e6).toFixed(1)} MB (+${g.count})`).join('\n  ')}`)
    for (const g of grew.slice(0, 2)) console.log(`[stt-mem] retainer path of the newest ${g.key}:\n    ${retainerPath(last, g.key)}`)
  }
})
