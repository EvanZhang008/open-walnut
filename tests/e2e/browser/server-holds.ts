/**
 * Holds on a setting of the shared fixture server that several spec files need at the same time.
 *
 * Every spec file runs against ONE fixture server, in parallel worker processes, so a setting one
 * file puts back while another still needs it is taken from the other mid-test. A hold records, per
 * setting, the value the holders want, the value the server had before the first holder (`was`, null
 * for none) and who holds it; the last holder to let go puts `was` back. The record is a file per
 * fixture server and kind under a lock, and a holder whose process is gone is dropped.
 *
 * Used by server-flags.ts (experimental flags) and board-kanban-ticket-link.ts (a tag link rule).
 * No @playwright/test import at runtime: test-server.ts reaches this file through the kanban fixture.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface Hold<V> { value: V; was: V | null; holders: string[] }

/** A holder id: its worker's pid first, so a hold of a process that is gone is dropped. */
export const holderId = (tag: string) => `${process.pid}:${tag}`

/**
 * Runs `fn` on the holds of one `kind` for the fixture server `fixtureKey` names (its home or root)
 * under a lock, dropping holders whose process is gone, and saves what `fn` left in them.
 */
export async function withServerHolds<V, T>(kind: string, fixtureKey: string, fn: (holds: Record<string, Hold<V>>) => Promise<T>): Promise<T> {
  const base = path.join(os.tmpdir(), `pw-${kind}-holds-${crypto.createHash('sha1').update(fixtureKey).digest('hex').slice(0, 12)}`)
  const lock = `${base}.lock`
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(lock); break } catch {
      // A lock left by a holder that died mid-write: older than any write takes (two config calls).
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 20_000) fs.rmSync(lock, { recursive: true, force: true }) } catch { /* gone already */ }
      if (i > 800) throw new Error(`${kind} holds stayed locked: ${lock}`)
      await new Promise((r) => setTimeout(r, 50))
    }
  }
  try {
    let holds: Record<string, Hold<V>> = {}
    try { holds = JSON.parse(fs.readFileSync(`${base}.json`, 'utf8')) as Record<string, Hold<V>> } catch { /* none yet */ }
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
