/**
 * The host status store tells onHostFrame every frame it takes, on each of its three ways in (a
 * push, a re-read of the list, a seed), including a frame that says what the entry says and moves
 * only the clock: that one keeps the entry's object and draws no reader (keptAsSame), so logic
 * that compares a host's server time hears it only here.
 *
 * And the class: since 2026-12-17 a host's `at` (and its other clock fields) moves in place with no
 * draw, so a hook keyed on it never runs again for a frame that says the same thing (the folder
 * picker's retried failure stayed hidden; the first run list did not follow a Try again that
 * failed the same way). No hook in web/src keys on a host status's clock; the ratchet below fails
 * for a new one.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostStatus } from '@/api/hosts'

const server = vi.hoisted(() => ({ latest: [] as unknown[] }))
vi.mock('@/api/hosts', () => ({
  fetchHostStatus: vi.fn(async () => server.latest.map((h) => structuredClone(h))),
  connectHost: vi.fn(), checkHostReadiness: vi.fn(),
}))
const ws = vi.hoisted(() => {
  const handlers = new Map<string, Set<(data: unknown) => void>>()
  return {
    wsClient: {
      state: 'connected', onConnectionChange() {}, offConnectionChange() {}, subscribeAll: () => () => {},
      onEvent(name: string, cb: (data: unknown) => void) { (handlers.get(name) ?? handlers.set(name, new Set()).get(name)!).add(cb) },
      offEvent(name: string, cb: (data: unknown) => void) { handlers.get(name)?.delete(cb) },
    },
    emit(name: string, data: unknown) { for (const cb of handlers.get(name) ?? []) cb(structuredClone(data)) },
  }
})
vi.mock('@/api/ws', () => ({ wsClient: ws.wsClient }))

const store = await import('../../web/src/hooks/useHostStatus')

const T0 = 1_900_000_000_000
const failed = (at: number): HostStatus => ({
  host: 'devbox', label: 'Dev box', hostname: 'devbox.example.com', connected: false, phase: 'failed', phaseLabel: '',
  steps: [], phaseElapsedMs: 0, connectElapsedMs: 0, kind: 'auth', error: 'Permission denied (publickey).', at, serverNow: at,
} as unknown as HostStatus)

describe('onHostFrame hears every frame the store takes', () => {
  let heard: string[] = []
  let drawn = 0
  beforeEach(async () => {
    store.__resetHostStatusForTests()
    // The server holds the host's failure; subscribeHostStatus below reads the list once.
    server.latest = [failed(T0)]
    ws.emit('host:status', failed(T0))
    store.onHostFrame((h) => heard.push(h))
    store.subscribeHostStatus(() => { drawn++ })
    // The read it kicked (in flight, so this awaits that one).
    await store.hydrateHostStatus()
    expect(store.getHostStatusHydration()).toBe('done')
    expect(store.getHostStatus('devbox')?.at).toBe(T0)
    heard = []
    drawn = 0
  })

  it('a push that moves only the clock', () => {
    ws.emit('host:status', failed(T0 + 5_000))
    expect(heard).toEqual(['devbox'])
    expect(drawn).toBe(0)
    expect(store.getHostStatus('devbox')?.at).toBe(T0 + 5_000)
  })

  it('a re-read that moves only the clock', async () => {
    server.latest = [failed(T0 + 6_000)]
    await store.hydrateHostStatus({ force: true })
    expect(heard).toEqual(['devbox'])
    expect(drawn).toBe(0)
  })

  it('a seed that moves only the clock', () => {
    store.seedHostStatus(failed(T0 + 7_000))
    expect(heard).toEqual(['devbox'])
    expect(drawn).toBe(0)
  })

  it('a frame older than the entry is dropped and not told', () => {
    ws.emit('host:status', failed(T0 - 1))
    store.seedHostStatus(failed(T0 - 1))
    expect(heard).toEqual([])
  })
})

describe('ratchet: no hook keys on a host status clock field', () => {
  const ROOT = path.resolve(import.meta.dirname, '../..')
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? files(path.join(dir, d.name)) : /\.(ts|tsx)$/.test(d.name) ? [path.join(dir, d.name)] : [])
  // A list a call ends with (`..., [a, status?.at])`, a hook's dependencies), over several lines too.
  const LIST = /,\s*\[([^\[\]]*)\]\s*\)/g
  const CLOCK = new RegExp(`\\.(?:${store.HOST_STATUS_CLOCK_FIELDS.join('|')})\\b(?!\\s*\\()`)
  it('no dependency list in a file that handles host statuses names a clock field', () => {
    const hits: string[] = []
    let scanned = 0
    for (const f of files(path.join(ROOT, 'web/src'))) {
      if (f.endsWith(path.join('hooks', 'useHostStatus.ts'))) continue
      const src = fs.readFileSync(f, 'utf-8')
      if (!/\bHostStatus\b|useHostStatus|useAllHostStatus/.test(src)) continue
      scanned++
      for (const m of src.matchAll(LIST)) {
        if (!CLOCK.test(m[1]!)) continue
        const line = src.slice(0, m.index).split('\n').length
        hits.push(`${path.relative(ROOT, f)}:${line}: ${m[0].replace(/\s+/g, ' ').trim()}`)
      }
    }
    expect(scanned, 'the scan reads the files that handle host statuses').toBeGreaterThan(20)
    expect(hits, 'a hook keyed on a host clock field never runs for a frame that says the same thing: hear it with onHostFrame').toEqual([])
  })
})
