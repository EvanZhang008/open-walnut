/**
 * On the leader an automatic takeover made (docs/reference/leader-switch.md, "When the old leader comes back"), for
 * each takeover its home records (`cache/leader-takeover/<id>/takeover.json`, takeover-job.ts) once it leads:
 *
 *   - Walnut Health says once that the lead moved, from which machine, and from which moment the copy was, and the
 *     person gets one letter saying so (its push reaches the phone: walnut-letters/leader-takeover.ts);
 *   - while the old machine is gone, nothing more. Once it is back, its standby captured its tail (takeover-tail.ts) in
 *     its own standby folder, where this leader's batches go: read over the same copy link (peer.ts readFile);
 *   - each op the witnesses hold as outcome unknown (the old leader registered it, never reported) that the tail
 *     proves sent or surely not sent is settled by its op id (runtime settleUnknownOp: rides the next renew). Every
 *     other op stays unknown: never sent again;
 *   - the tail's summary goes into this home (`cache/leader-takeover/<id>/tail.json`, leader data), and Walnut Health
 *     lists what a person must look at: the files the old home wrote after the copy (saved apart there, never merged
 *     here: this data is newer) and the sends left unknown.
 * It runs in the leader's server from its first lead (boot.ts), every SETTLE_EVERY_MS while a takeover is unsettled; a
 * settled one's outcomes are asked again once per process that leads (one that ended before its renew carried them).
 */
import fs from 'node:fs'
import path from 'node:path'
import { readTakeovers, takeoverDir, type TakeoverRecord } from './takeover-job.js'
import { tailName, type TakeoverTail } from './takeover-tail.js'
import { writeDurableJson } from './records.js'
import { machineById, readHomeConfigRaw, readHomeSwitchConfig } from './settings.js'
import { dropFence, readFence } from '../../standby/fence.js'
import { carryTargetDir } from '../../standby/target-files.js'
import type { PermitRuntime } from './runtime.js'
import type { SwitchPeer } from './peer.js'

export const SETTLE_EVERY_MS = 60_000

export interface SettledTail {
  v: 1
  id: string
  from: string
  capturedAt: string
  settledAt: string
  /** When its Walnut Health line was written; absent while it has not been (the file is written first). */
  saidAt?: string
  /** On the old machine: its home as kept, and the folder its tail's copies are in. */
  home: string
  savedIn: string
  files: { added: number; changed: number; deleted: number; notSaved: number }
  /** Settled here by op id, and left unknown (never sent again: a person checks). */
  settled: Array<{ id: string; state: 'sent' | 'not-sent' }>
  leftUnknown: string[]
}

type Log = (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void

const settledFile = (home: string, id: string) => path.join(takeoverDir(home, id), 'tail.json')

export function readSettledTail(home: string, id: string): SettledTail | null {
  try { return JSON.parse(fs.readFileSync(settledFile(home, id), 'utf8')) as SettledTail } catch { return null }
}

/** Settle one tail now (pure over the runtime: the tests drive it). */
export function settleTail(o: { home: string; tail: TakeoverTail; runtime: Pick<PermitRuntime, 'settleUnknownOp'>; unknownBefore: string[] }): SettledTail {
  const settled: SettledTail['settled'] = []
  for (const id of o.tail.ops.sent) if (o.runtime.settleUnknownOp(id, true)) settled.push({ id, state: 'sent' })
  for (const id of o.tail.ops.notSent) if (!o.tail.ops.sent.includes(id) && o.runtime.settleUnknownOp(id, false)) settled.push({ id, state: 'not-sent' })
  const done = new Set(settled.map((s) => s.id))
  const leftUnknown = [...new Set([...o.unknownBefore, ...o.tail.ops.begun])].filter((id) => !done.has(id)).sort()
  const count = (how: string) => o.tail.files.filter((f) => f.how === how).length
  const out: SettledTail = {
    v: 1, id: o.tail.id, from: o.tail.from, capturedAt: o.tail.capturedAt, settledAt: new Date().toISOString(),
    home: o.tail.home, savedIn: o.tail.savedIn,
    files: { added: count('added'), changed: count('changed'), deleted: count('deleted'), notSaved: o.tail.notSaved?.files ?? 0 },
    settled, leftUnknown,
  }
  writeDurableJson(settledFile(o.home, o.tail.id), out)
  return out
}

function tookOverLine(r: TakeoverRecord): { title: string; body: string } {
  const behind = r.acceptedBehind ? 'taken over by hand past the copy\'s proof' : r.behindAtMostMs === undefined ? 'how far behind not known' : `at most ${Math.round(r.behindAtMostMs / 1000)} s behind`
  return {
    title: `Machine ${r.to} took over the lead from ${r.from}`,
    body: `${r.from} stopped answering (its write permission ran out ${Math.round(r.goneForMs / 1000)} s before). ${r.to} leads with its standby copy of ${r.takenAt} (${behind}). What ${r.from} wrote after that is kept there and listed here once it is back; sends it may have begun are never sent again.`,
  }
}

function tailLine(r: TakeoverRecord, s: SettledTail): { title: string; body: string; severity: 'info' | 'warning' } {
  const f = s.files
  const files = f.added + f.changed + f.deleted
  const parts = [
    files ? `${files} file(s) it wrote after the copy (${f.added} added, ${f.changed} changed, ${f.deleted} deleted) are saved apart on ${r.from} in ${s.savedIn}${f.notSaved ? ` (${f.notSaved} too large to save apart: still in ${s.home})` : ''}; none is merged here, where the data is newer` : 'its home wrote nothing after the copy',
    s.settled.length ? `${s.settled.length} send(s) settled by op id (${s.settled.map((x) => `${x.id} ${x.state}`).join(', ')})` : '',
    s.leftUnknown.length ? `${s.leftUnknown.length} send(s) of unknown outcome, never sent again: check ${s.leftUnknown.join(', ')}` : '',
  ].filter(Boolean)
  return { title: `${r.from} is back after the takeover`, body: `${parts.join('. ')}.`, severity: files || s.leftUnknown.length ? 'warning' : 'info' }
}

async function raise(key: string, line: { title: string; body: string; severity?: 'info' | 'warning' }): Promise<void> {
  const { raiseHealthItem } = await import('../../notifications/health-items.js')
  const wrote = await raiseHealthItem({ kind: 'operation-error', severity: line.severity ?? 'info', title: line.title, body: line.body, dedupKey: key, category: 'Leader switch' }, 'leader-switch', { once: true })
  // The store could not be written (raiseHealthItem logged why): the caller that marks a line as said must not.
  if (wrote === false) throw new Error('the Walnut Health store could not be written')
}

/** The copy link from this leader to `machine` (the one its standby batches go to), or why none. */
async function peerTo(home: string, machine: string): Promise<SwitchPeer | { refused: string }> {
  const cfg = readHomeSwitchConfig(home)
  const to = cfg.settings ? machineById(cfg.settings, machine) : undefined
  if (!to) return { refused: `machine ${machine} is not in leader_switch.machines` }
  const raw = (readHomeConfigRaw(home).standby ?? {}) as Record<string, unknown>
  const walnut = typeof raw.walnut === 'string' ? [raw.walnut] : Array.isArray(raw.walnut) ? raw.walnut.map(String) : undefined
  const { peerFor } = await import('./peer.js')
  return peerFor({ to, standby: { ...(cfg.standbyDir ? { dir: cfg.standbyDir } : {}), ...(cfg.standbyHost ? { host: cfg.standbyHost } : {}), ...(walnut ? { walnut } : {}) }, home })
}

/**
 * The person hears of the takeover at once, on the phone (design section 7): one letter per takeover, marked by its
 * id (a later round, a restart, finds it sent and writes nothing). Not from a test run's server.
 */
async function tellPerson(r: TakeoverRecord): Promise<void> {
  const { ambientTestRun } = await import('../../test-run.js')
  if (ambientTestRun()) return
  const [{ sendLetterOnce }, { walnutLetterLanguage }, { LEADER_TAKEOVER }, { letterOpKey }] = await Promise.all([
    import('../../human-inbox/store.js'), import('../../human-inbox/walnut-letters/languages.js'),
    import('../../human-inbox/walnut-letters/leader-takeover.js'), import('../../human-inbox/walnut-letters/kind.js'),
  ])
  const { subject, markdown } = LEADER_TAKEOVER.render(await walnutLetterLanguage(), {
    to: r.to, from: r.from, takenAt: r.takenAt, goneForMs: r.goneForMs, ...(r.acceptedBehind ? { byHand: true } : r.behindAtMostMs === undefined ? {} : { behindAtMostMs: r.behindAtMostMs }),
  })
  await sendLetterOnce({ subject, type: 'review', markdown, sender: { sessionId: 'external', host: 'local' } }, { opKey: letterOpKey(LEADER_TAKEOVER.id, r.id) })
}

/**
 * How long the carry stays fenced after the takeover led: the new leader places the data home's sessions' records from
 * it at its lead (home-session-runtime.ts placeAfterCommit, seconds); a batch of the old leader still in flight from
 * before its lease ran out would land in it meanwhile.
 */
export const CARRY_FENCE_HOLD_MS = 10 * 60_000

/**
 * The carry's fence of takeover `r` in `standbyDir` (the folder the takeover ran on: its record names it) is dropped
 * once it led CARRY_FENCE_HOLD_MS ago; true while it still stands.
 */
export function carryFenceHeld(standbyDir: string | undefined, r: Pick<TakeoverRecord, 'id' | 'ledAt'>, now = Date.now()): boolean {
  if (!standbyDir || readFence(carryTargetDir(standbyDir))?.id !== r.id) return false
  if (now - Date.parse(r.ledAt ?? '') < CARRY_FENCE_HOLD_MS) return true
  dropFence(standbyDir, r.id, 'nested')
  return false
}

/**
 * The standby folder takeover `r` fenced: the one its record names (the watch's `--standby-dir`, or the folder a
 * person typed), else, for a record written before it named one, this machine's as the home's config names it.
 */
function fencedStandbyDir(home: string, me: string, r: Pick<TakeoverRecord, 'standbyDir'>): string | undefined {
  if (r.standbyDir) return r.standbyDir
  const cfg = readHomeSwitchConfig(home)
  return cfg.settings ? machineById(cfg.settings, me)?.standbyDir : undefined
}

/** One round: what is left to tell and settle. True when nothing is left (the loop ends). */
export async function followTakeoversOnce(o: { home: string; me: string; runtime: () => PermitRuntime | null | undefined; log?: Log; peerOf?: (machine: string) => Promise<SwitchPeer | { refused: string }>; tellPerson?: (r: TakeoverRecord) => Promise<void>; /** Tests: where a Walnut Health line goes. */ raise?: typeof raise }): Promise<boolean> {
  const log = o.log ?? (() => {})
  const say = o.raise ?? raise
  let left = false
  /** The tail's Walnut Health line, then its mark in the settled file; a line that could not be written is tried next round. */
  const sayTail = async (r: TakeoverRecord, s: SettledTail): Promise<void> => {
    try {
      await say(`leader-takeover-tail:${r.id}`, tailLine(r, s))
      writeDurableJson(settledFile(o.home, r.id), { ...s, saidAt: new Date().toISOString() })
    } catch (err) {
      left = true
      log('warn', 'leader takeover: the line about the old leader\'s tail could not be written; tried again next round', { id: r.id, error: err instanceof Error ? err.message : String(err) })
    }
  }
  for (const r of readTakeovers(o.home)) {
    if (r.to !== o.me) continue
    // Recorded at the promotion; the job adds ledAt once it reads the commit at a majority, which can be a moment
    // after this server's first lead (a read of door witnesses takes about a second). Not led yet is still to follow,
    // never done: a failed promotion takes its home's record aside with it (promote.ts demoteTrialHome).
    if (!r.ledAt) { left = true; continue }
    await say(`leader-takeover:${r.id}`, tookOverLine(r)).catch(() => {})
    await (o.tellPerson ?? tellPerson)(r).catch((err: unknown) => { left = true; log('warn', 'leader takeover: the letter to the person could not be sent; tried again next round', { id: r.id, error: err instanceof Error ? err.message : String(err) }) })
    if (carryFenceHeld(fencedStandbyDir(o.home, o.me, r), r)) left = true
    const had = readSettledTail(o.home, r.id)
    const rt = o.runtime()
    if (had) {
      // The tail's file is written before its line: a process that ended between the two never said what the old
      // leader left. Said by the next round that finds the file without its mark, never again after it (a line the
      // person dismissed stays dismissed).
      if (!had.saidAt) await sayTail(r, had)
      // Its outcomes ride a renew after they were asked: a process that ended first left them unknown at the witnesses.
      // Asked again by each process that leads (a no-op for an op the witnesses hold settled).
      if (!rt?.mayAct()) { left = true; continue }
      const again = had.settled.filter((x) => rt.settleUnknownOp(x.id, x.state === 'sent'))
      if (again.length) log('info', 'leader takeover: outcomes settled before were not at the witnesses yet; asked again', { id: r.id, ops: again.map((x) => x.id) })
      continue
    }
    if (!rt?.mayAct()) { left = true; continue }
    const peer = await (o.peerOf ?? ((m) => peerTo(o.home, m)))(r.from).catch((err: unknown) => ({ refused: err instanceof Error ? err.message : String(err) }))
    if ('refused' in peer) { left = true; log('info', 'leader takeover: no copy link to the old leader to read its tail over', { id: r.id, from: r.from, why: peer.refused }); continue }
    const tail = await peer.readFile<TakeoverTail>(tailName(r.id)).catch(() => null)
    if (!tail || tail.v !== 1 || tail.id !== r.id) { left = true; continue }
    const { readUnresolvedOps } = await import('./records.js')
    const s = settleTail({ home: o.home, tail, runtime: rt, unknownBefore: readUnresolvedOps(o.home).map((e) => e.id) })
    log('warn', 'leader takeover: the old leader is back; its tail is read and its sends settled by op id', { id: r.id, from: r.from, files: s.files, settled: s.settled.length, leftUnknown: s.leftUnknown.length })
    await sayTail(r, s)
  }
  return !left
}

/** From this server's first lead: rounds every SETTLE_EVERY_MS until every takeover of this home is settled. */
export function followTakeovers(o: Parameters<typeof followTakeoversOnce>[0] & { everyMs?: number }): { stop(): void } {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const round = async () => {
    if (stopped) return
    // A switch stop under way: this home is not written (its final batch is being taken); the next round asks again.
    const { homeWritesStopped } = await import('../../../lib/leader-clocks.js')
    const done = homeWritesStopped() ? false : await followTakeoversOnce(o).catch((err: unknown) => { o.log?.('warn', 'leader takeover: a round of the follow-up failed', { error: err instanceof Error ? err.message : String(err) }); return false })
    if (done || stopped) return
    timer = setTimeout(() => { void round() }, o.everyMs ?? SETTLE_EVERY_MS)
    timer.unref?.()
  }
  // Nothing to follow: no takeover recorded (every home that never was taken over).
  if (!fs.existsSync(path.join(o.home, 'cache', 'leader-takeover'))) return { stop: () => {} }
  timer = setTimeout(() => { void round() }, 1_000)
  timer.unref?.()
  return { stop: () => { stopped = true; if (timer) clearTimeout(timer) } }
}
