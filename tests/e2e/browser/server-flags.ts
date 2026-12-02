/**
 * Experimental flags set on the shared test server, and put back exactly as they were.
 *
 * GET /api/config answers `{ config: { experimental } }`, and a PUT of `experimental` merges flag by
 * flag (src/core/config-section-write.ts): a flag is removed only when sent as `null`. A spec that
 * read the flags off the top level of the answer got `{}`, and "put back" `{}`, which changed
 * nothing: threads-turn-end-still left every_experiment on for every spec after it on the fixture
 * (2026-11-26, CI 45784774186: quiet_rail took Routines off the rail, and the trigger-pause and
 * trigger-time-limit specs waited on its rail link until their test timeout).
 *
 * A flag that only chooses what the page draws belongs on the page instead (page-flags.ts).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, type APIRequestContext } from '@playwright/test'

/** The server's experimental flags as stored (a flag never set is absent). */
export async function readServerFlags(request: APIRequestContext): Promise<Record<string, boolean>> {
  const res = await request.get('/api/config')
  expect(res.ok(), await res.text()).toBe(true)
  return { ...((await res.json()) as { config?: { experimental?: Record<string, boolean> } }).config?.experimental }
}

/** Puts back the flags a setServerFlags call moved; pass the request of the hook it runs in. */
export type RestoreServerFlags = (request: APIRequestContext) => Promise<void>

/**
 * The flags a spec moves on the server, over any number of writes, each put back after it exactly as
 * it was before the first write that moved it: its old value, or `null` (removed) when it was never set.
 * A "put back" of a map read before cannot do that: config writes merge, so a flag the spec added stays
 * on (2026-11-26: resize-observer-loop.webkit put back the map it read and left every_experiment and
 * chat_glass_edges on for every WebKit spec after it). Pass each call the request of the hook it runs in.
 */
export interface ServerFlags {
  set(request: APIRequestContext, flags: Record<string, boolean>): Promise<void>
  restore(request: APIRequestContext): Promise<void>
}

export function serverFlags(): ServerFlags {
  let was: Record<string, boolean | null> = {}
  return {
    async set(request, flags) {
      const now = await readServerFlags(request)
      for (const k of Object.keys(flags)) if (!(k in was)) was[k] = k in now ? now[k] : null
      const res = await request.put('/api/config', { data: { experimental: flags } })
      expect(res.ok(), await res.text()).toBe(true)
    },
    async restore(request) {
      if (Object.keys(was).length === 0) return
      const put = await request.put('/api/config', { data: { experimental: was } })
      expect(put.ok(), await put.text()).toBe(true)
      was = {}
    },
  }
}

/**
 * Sets `flags` on the server and returns the write that puts each of them back (serverFlags above).
 * The restore takes its own request: a beforeAll's `request` cannot be used again in afterAll.
 */
export async function setServerFlags(request: APIRequestContext, flags: Record<string, boolean>): Promise<RestoreServerFlags> {
  const ledger = serverFlags()
  await ledger.set(request, flags)
  return (later) => ledger.restore(later)
}

/**
 * Flags the server itself acts on that several spec files need set the same way at the same time
 * (the move route's threads_layers gate, say), held rather than set: the first holder sets them and
 * records what each was, the last to let go puts that back. A spec that put back what it set while
 * another still needed it took the other's switch away mid-test (2026-12-02: thread-layers-auto's
 * afterAll turned threads_layers and brief_off off under thread-layers' 800-wide walk). The holders
 * are worker processes on one machine, so the count is a file per fixture server under a lock; a
 * holder whose process is gone is dropped. Two holders that want one flag different ways is an error.
 */
export async function holdServerFlags(request: APIRequestContext, walnutHome: string, flags: Record<string, boolean>): Promise<RestoreServerFlags> {
  const me = `${process.pid}:${Math.random().toString(36).slice(2, 10)}`
  // Each write happens under the lock, so a holder arriving meanwhile never records a value on its way.
  await withHolds(walnutHome, async (holds) => {
    const now = await readServerFlags(request)
    for (const [k, value] of Object.entries(flags)) {
      const held = holds[k]
      if (held && held.holders.length && held.value !== value) throw new Error(`${k} is held at ${held.value} by another spec; this one wants ${value}`)
      holds[k] = held ? { ...held, value, holders: [...held.holders, me] } : { value, was: k in now ? now[k] : null, holders: [me] }
    }
    const res = await request.put('/api/config', { data: { experimental: flags } })
    expect(res.ok(), await res.text()).toBe(true)
  })
  return (later) => withHolds(walnutHome, async (holds) => {
    const back: Record<string, boolean | null> = {}
    for (const k of Object.keys(flags)) {
      const held = holds[k]
      if (!held) continue
      held.holders = held.holders.filter((h) => h !== me)
      if (held.holders.length) continue
      back[k] = held.was
      delete holds[k]
    }
    if (!Object.keys(back).length) return
    const put = await later.put('/api/config', { data: { experimental: back } })
    expect(put.ok(), await put.text()).toBe(true)
  })
}

interface Hold { value: boolean; was: boolean | null; holders: string[] }

/** Runs `fn` on this fixture server's holds under a lock, dropping holders whose process is gone, and saves them. */
async function withHolds<T>(walnutHome: string, fn: (holds: Record<string, Hold>) => Promise<T>): Promise<T> {
  const base = path.join(os.tmpdir(), `pw-flag-holds-${crypto.createHash('sha1').update(walnutHome).digest('hex').slice(0, 12)}`)
  const lock = `${base}.lock`
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(lock); break } catch {
      // A lock left by a holder that died mid-write: older than any write takes (two config calls).
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 20_000) fs.rmSync(lock, { recursive: true, force: true }) } catch { /* gone already */ }
      if (i > 800) throw new Error(`flag holds stayed locked: ${lock}`)
      await new Promise((r) => setTimeout(r, 50))
    }
  }
  try {
    let holds: Record<string, Hold> = {}
    try { holds = JSON.parse(fs.readFileSync(`${base}.json`, 'utf8')) as Record<string, Hold> } catch { /* none yet */ }
    for (const held of Object.values(holds)) held.holders = held.holders.filter((h) => alive(Number(h.split(':')[0])))
    const out = await fn(holds)
    fs.writeFileSync(`${base}.json`, JSON.stringify(holds))
    return out
  } finally {
    fs.rmSync(lock, { recursive: true, force: true })
  }
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' }
}
