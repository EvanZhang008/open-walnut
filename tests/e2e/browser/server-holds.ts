/**
 * Holds on a setting of the shared fixture server that several spec files need at the same time.
 *
 * In a run with one fixture server (PW_FIXTURE_SERVERS=1) every spec file runs against it, in
 * parallel worker processes, so a setting one file puts back while another still needs it is
 * taken from the other mid-test. (A run with a server per worker slot, pw-fixture-servers.ts,
 * runs one file at a time against each server; the holds cost it nothing.) A hold records, per
 * setting, the value the holders want, the value the server had before the first holder (`was`, null
 * for none) and who holds it; the last holder to let go puts `was` back. The record is a file per
 * fixture server and kind under a lock, and a holder whose process is gone is dropped. A call that
 * wants a setting held the other way waits in line for it (holdWhenFree), all of its settings or none.
 *
 * Used by server-flags.ts (experimental flags) and board-kanban-ticket-link.ts (a tag link rule).
 * No @playwright/test import at runtime: test-server.ts reaches this file through the kanban fixture.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * `waiting` is the line of calls that want the setting another way (or stand behind one that does),
 * in the order they first asked; a hold with no holders left but a line stays, `was` kept, for them.
 */
export interface Hold<V> { value: V; was: V | null; holders: string[]; waiting?: { id: string; value: V }[] }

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
    for (const held of Object.values(holds)) {
      held.holders = held.holders.filter((h) => alive(pidOf(h)))
      if (held.waiting) held.waiting = held.waiting.filter((w) => alive(pidOf(w.id)))
      if (!held.waiting?.length) delete held.waiting
    }
    const out = await fn(holds)
    fs.writeFileSync(`${base}.json`, JSON.stringify(holds))
    return out
  } finally {
    fs.rmSync(lock, { recursive: true, force: true })
  }
}

export const pidOf = (holder: string) => Number(holder.split(':')[0])

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' }
}

/** A setting a call cannot take yet: the value it is held at (or wanted at, ahead in line), by whom. */
export interface Blocker<V> { key: string; value: V; want: V; by: string[] }

/** The settings of `want` that `me` cannot take now, each with who stands in its way. Changes nothing. */
export function blockersOf<V>(holds: Record<string, Hold<V>>, want: Record<string, V>, me: string): Blocker<V>[] {
  const blockers: Blocker<V>[] = []
  for (const [key, value] of Object.entries(want)) {
    const held = holds[key]
    if (!held) continue
    if (held.holders.length && held.value !== value) { blockers.push({ key, value: held.value, want: value, by: held.holders }); continue }
    const line = held.waiting ?? []
    const at = line.findIndex((w) => w.id === me)
    const ahead = (at < 0 ? line : line.slice(0, at)).filter((w) => w.value !== value)
    if (ahead.length) blockers.push({ key, value: ahead[0].value, want: value, by: ahead.map((w) => w.id) })
  }
  return blockers
}

/** The settings a process holds now. */
export const heldByProcess = <V>(holds: Record<string, Hold<V>>, pid: number): string[] =>
  Object.entries(holds).filter(([, held]) => held.holders.some((h) => pidOf(h) === pid)).map(([key]) => key)

/**
 * Takes every setting of `want` for `me`, or none of them. A setting is free for `me` when no live
 * holder holds it another way and no call ahead of `me` in its line wants it another way. When one is
 * not free, `me` joins the line of EVERY setting of the call in the same write, so all lines keep one
 * order of arrival and two calls never each stand ahead of the other (the deadlock of two files that
 * each took one switch and wait for the other's). `was(key)` is the server's value now, null for unset.
 */
export function claimHolds<V>(holds: Record<string, Hold<V>>, want: Record<string, V>, me: string, was: (key: string) => V | null): Blocker<V>[] {
  const blockers = blockersOf(holds, want, me)
  if (blockers.length) {
    for (const [key, value] of Object.entries(want)) {
      const held = holds[key] ?? (holds[key] = { value, was: was(key), holders: [] })
      const line = held.waiting ?? (held.waiting = [])
      if (!line.some((w) => w.id === me)) line.push({ id: me, value })
    }
    return blockers
  }
  for (const [key, value] of Object.entries(want)) {
    const held = holds[key]
    const line = held?.waiting?.filter((w) => w.id !== me) ?? []
    // A hold whose holders all died keeps the value it recorded: the server's now is theirs.
    holds[key] = { value, was: held ? held.was : was(key), holders: [...(held?.holders ?? []), me], ...(line.length ? { waiting: line } : {}) }
  }
  return []
}

/** `me` lets go of `keys`: the value each must go back to, for each that `me` was the last to hold. */
export function releaseHolds<V>(holds: Record<string, Hold<V>>, keys: string[], me: string): Record<string, V | null> {
  const back: Record<string, V | null> = {}
  for (const key of keys) {
    const held = holds[key]
    if (!held) continue
    held.holders = held.holders.filter((h) => h !== me)
    if (held.holders.length) continue
    back[key] = held.was
    // A line stays with `was` for the call at its head; with none, the hold is gone.
    if (!held.waiting?.length) delete holds[key]
  }
  return back
}

/**
 * `me` gives up waiting: it leaves every line. An entry it made only to stand in line (no holder, no
 * line now) stays with the value the server had then: only holders write the server, so it still has it.
 */
export function leaveLines<V>(holds: Record<string, Hold<V>>, me: string): void {
  for (const held of Object.values(holds)) {
    if (held.waiting) held.waiting = held.waiting.filter((w) => w.id !== me)
    if (!held.waiting?.length) delete held.waiting
  }
}

export interface HoldWait<V> {
  /** The server's values now (a setting never set is absent). */
  read: () => Promise<Record<string, V>>
  /** Sets `want` on the server; runs under the lock, right after the call took its holds. */
  write: () => Promise<void>
  /** How long a call may wait for another spec's hold to end, and where that number comes from. */
  bound: () => { ms: number; why: string }
  pollMs?: number
  /** Said once, when the wait begins. */
  say?: (line: string) => void
  /** Called once, when the wait begins, with the longest it may last: the caller's hook gets that much more time. */
  willWait?: (ms: number) => void
}

/**
 * Takes the holds of `want` for `me` as soon as no other live spec holds one of them another way:
 * polls under the lock, says once what it waits for and since when, and gives up with the error a
 * conflict always gave ("<key> is held at <value> by another spec") after `bound`. A holder whose
 * process is gone never blocks (withServerHolds drops it).
 *
 * A worker that already holds settings never waits, it fails at once as every conflict did before:
 * its holds stand in no line, so two such workers could each wait for the other's until the bound
 * (a file that takes its switches in two calls: take them in one). A blocked call reads the server
 * once, when it joins the lines; its later polls read nothing until the one that takes the holds.
 */
export async function holdWhenFree<V>(kind: string, fixtureKey: string, me: string, want: Record<string, V>, wait: HoldWait<V>): Promise<void> {
  const pollMs = wait.pollMs ?? 1000
  let waitingSince: number | null = null
  let limit = { ms: 0, why: '' }
  let gaveUp = false
  let inLine = false
  const wasIn = (now: Record<string, V>) => (key: string) => (key in now ? now[key] : null)
  for (;;) {
    const { blockers, own } = await withServerHolds<V, { blockers: Blocker<V>[]; own: string[] }>(kind, fixtureKey, async (holds) => {
      const own = heldByProcess(holds, process.pid)
      const blocked = blockersOf(holds, want, me)
      if (blocked.length) {
        // Giving up, or holding already: stand in no line. Else join every line of the call, once
        // (the one read of a blocked call: an entry made for a line keeps what the server had).
        if (gaveUp || own.length) leaveLines(holds, me)
        else if (!inLine) { claimHolds(holds, want, me, wasIn(await wait.read())); inLine = true }
        return { blockers: blocked, own }
      }
      claimHolds(holds, want, me, wasIn(await wait.read()))
      await wait.write()
      return { blockers: [], own }
    })
    if (!blockers.length) return
    const [first] = blockers
    const conflict = `${first.key} is held at ${first.value} by another spec; this one wants ${first.want}`
    const leaked = blockers.find((b) => b.by.some((h) => pidOf(h) === process.pid))
    if (leaked) throw new Error(`${leaked.key} is held at ${leaked.value} by an earlier hold of this same worker that was never let go; this one wants ${leaked.want}`)
    if (own.length) throw new Error(`${conflict}, and this worker already holds ${own.join(', ')}: a worker that holds switches never waits for more (two such workers would wait for each other); take all of a file's switches in one call`)
    if (gaveUp) throw new Error(`${conflict} (waited ${Math.round((Date.now() - waitingSince!) / 1000)} s, the bound: ${limit.why})`)
    if (waitingSince === null) {
      waitingSince = Date.now()
      limit = wait.bound()
      wait.willWait?.(limit.ms + 2 * pollMs)
      wait.say?.(`[server-holds] waiting since ${new Date(waitingSince).toISOString()}: ${conflict} (gives up after ${Math.round(limit.ms / 1000)} s: ${limit.why})`)
    }
    await new Promise((r) => setTimeout(r, pollMs))
    // The bound ran out: one last poll takes the holds if they came free, else leaves the lines under the same lock.
    if (Date.now() - waitingSince >= limit.ms) gaveUp = true
  }
}

/** No wait is longer than this, whatever CI times say: one worker idle for longer costs a CI leg more than the failure the wait avoids. */
export const HOLD_WAIT_CAP_MS = 10 * 60_000

/**
 * How long a call may wait for another spec's hold: the longest CI time of a spec file that holds
 * (`found`, longestHolder), never more than HOLD_WAIT_CAP_MS nor a quarter of the run's global timeout
 * (`globalTimeoutMs`, 0 for none: a CI leg ends itself at its budget, and every spec not yet run is cut then).
 */
export function waitBound(found: { file: string; seconds: number } | null, globalTimeoutMs: number): { ms: number; why: string } {
  let ms = found ? found.seconds * 1000 : HOLD_WAIT_CAP_MS
  let why = found ? `the longest CI time of a spec file that holds, ${found.file} (${found.seconds} s in ci-spec-times.json)` : 'ci-spec-times.json names no spec file that holds'
  if (ms > HOLD_WAIT_CAP_MS) { ms = HOLD_WAIT_CAP_MS; why += `, cut to the ${HOLD_WAIT_CAP_MS / 1000} s cap of any wait` }
  const quarter = Math.floor(globalTimeoutMs / 4)
  if (globalTimeoutMs > 0 && ms > quarter) { ms = quarter; why += `, cut to a quarter of the run's global timeout (${Math.round(quarter / 1000)} s)` }
  return { ms, why }
}

/**
 * The longest a hold can last: the most seconds any spec file whose text matches `uses` took on CI
 * (`timesFile`, ci-spec-times.json: worker seconds per file, retries included), with that file's name.
 */
export function longestHolder(specDir: string, timesFile: string, uses: RegExp): { file: string; seconds: number } | null {
  let times: Record<string, number> = {}
  try { times = (JSON.parse(fs.readFileSync(timesFile, 'utf8')) as { files?: Record<string, number> }).files ?? {} } catch { return null }
  let best: { file: string; seconds: number } | null = null
  for (const [file, seconds] of Object.entries(times)) {
    if (best && seconds <= best.seconds) continue
    let text = ''
    try { text = fs.readFileSync(path.join(specDir, file), 'utf8') } catch { continue }
    if (uses.test(text)) best = { file, seconds }
  }
  return best
}
