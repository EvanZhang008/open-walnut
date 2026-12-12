/**
 * Witnesses in directories of this computer: a one-computer switch's own witnesses, and the
 * records a machine serves for others (witness-route.ts). Each witness is a directory holding
 * the permit core's record file; any process may serve a request to it, one at a time under a
 * cross-process lock on that file. How a request reaches a witness (this file for a local one,
 * the network for a remote one) is witness-transport.ts.
 *
 * Several processes (the old leader's server, the new one's, the switch command) serve the
 * same witness, so each keeps its own PermitWitness and reloads it whenever the file differs
 * from what that process last saw. A reload counts the record as accepted at the reload, as
 * a restarted witness does (witness.ts): a hold measured from then lasts at least as long as
 * the real one, so a grant to another machine only ever comes late, never early. The record
 * itself is always the file's: the numbers, kinds and holders the rules judge are never
 * taken from memory.
 *
 * A witness whose directory is missing does not answer (it is unreachable); one whose
 * directory exists but holds no record answers that it is not set up. Directories are set up
 * once with `setUpLocalWitnesses`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { withFileLock } from '../../../utils/file-lock.js'
import { createWitnessClock } from '../permit/clock.js'
import { bootstrapWitnessStore, createFilePermitStore, prepareJoiningWitness } from '../permit/store.js'
import { PermitWitness } from '../permit/witness.js'
import type { PermitParams, PermitReply, PermitRequest } from '../permit/types.js'
import type { LocalWitnessPlace } from './settings.js'
import { parseSwitchNote, type SwitchNote } from './witness-wire.js'

import { registerMemoryHolder } from '../../observability/memory-ledger.js'
import { WITNESS_NOTES_FILE, WITNESS_RECORD_FILE } from '../../../lib/witness-record-files.js'

const RECORD = WITNESS_RECORD_FILE
/** The witness's own key beside its record (witness-route.ts writes it at the setup). */
export const WITNESS_KEY_FILE = 'witness-key'

export function witnessRecordFile(place: LocalWitnessPlace): string {
  return path.join(place.dir, RECORD)
}

interface Cached { witness: PermitWitness; text: string }
/** One entry per witness directory this process served (three in a setup): its record's text. */
const cache = new Map<string, Cached>()
registerMemoryHolder({
  name: 'leader-switch.local-witnesses',
  budgetBytes: 1024 * 1024,
  read: () => ({ entries: cache.size, bytes: [...cache.values()].reduce((n, c) => n + c.text.length, 0) }),
})

function readText(file: string): string {
  try { return fs.readFileSync(file, 'utf8') } catch { return '' }
}

/**
 * Every serve of a witness file in this process still under way (a request, a switch note): each
 * holds `<file>.lock` in the witness's directory until it ends. One that outlives the permit client
 * that asked would make that lock inside a directory being removed or set up again (2026-12-11: a
 * stand-down test's cleanup hit ENOENT on `permit-record.json.lock` of a request its stopped runtime
 * had sent). Read by localWitnessesIdle, and by the test harness through this globalThis key (one set
 * for every copy of this module), which fails a test that ends while one still runs
 * (tests/setup/witness-serves-end.ts).
 */
const SERVES_KEY = Symbol.for('open-walnut.localWitnessServes')
const serving: Set<Promise<unknown>> = ((globalThis as { [k: symbol]: Set<Promise<unknown>> | undefined })[SERVES_KEY] ??= new Set())

function tracked<T>(work: Promise<T>): Promise<T> {
  serving.add(work)
  const done = () => { serving.delete(work) }
  work.then(done, done)
  return work
}

/** Resolves once no serve of a witness file runs in this process (a serve that starts meanwhile is waited for too). */
export async function localWitnessesIdle(): Promise<void> {
  while (serving.size) await Promise.allSettled([...serving])
}

/**
 * Whether a witness directory holds nothing of a witness: no record and no key (witness-route.ts). Only
 * then may an answer say "no witness here" (a setup's evidence `absent`): a key with no record, or a record
 * this process cannot read, is a witness that may hold something, so it is no such answer.
 */
export function witnessDirEmpty(dir: string): boolean {
  return !fs.existsSync(path.join(dir, RECORD)) && !fs.existsSync(path.join(dir, WITNESS_KEY_FILE))
}

/**
 * Serve one request at a local witness; null when its directory or its record is missing (no answer). The lock
 * is the async one (a server's event loop never waits on it), held a short while: a witness whose
 * lock is busy that long gives no answer, as a slow one on a network would.
 * `holderOnly`: the machine that keeps it has the experiment off (PermitWitness.handleHolderOnly): null too when it
 * holds no record or its file is broken.
 */
export function serveLocalWitness(place: LocalWitnessPlace, req: PermitRequest, params: PermitParams, o: { holderOnly?: boolean } = {}): Promise<PermitReply | null> {
  const file = witnessRecordFile(place)
  if (!fs.existsSync(file)) return Promise.resolve(null)
  return tracked(withFileLock(file, async () => {
    const text = readText(file)
    let c = cache.get(place.dir)
    if (!c || c.text !== text) {
      c = { witness: new PermitWitness({ id: place.id, store: createFilePermitStore(file), clock: createWitnessClock(), params }), text }
      cache.set(place.dir, c)
    }
    const reply = o.holderOnly ? c.witness.handleHolderOnly(req) : c.witness.handle(req)
    c.text = readText(file)
    return reply
  }, { timeoutMs: 2_000 }))
}

/**
 * Whether the witness in `dir` holds a record some machine took (a grant, a renew, a release...), not only its setup:
 * what a machine with the experiment off still answers for (permit/rules.ts holderOnlyAnswer). A file that cannot be
 * read counts as none: such a witness answers nothing then.
 */
export function witnessHoldsRecord(dir: string): boolean {
  try { return !!createFilePermitStore(path.join(dir, RECORD)).load()?.held } catch { return false }
}

/** Switch notes beside the record (witness-wire.ts SwitchNote): never read by the permit core. */
export const NOTES_FILE = WITNESS_NOTES_FILE
/** The newest note of each machine in each switch, at most this many (the oldest go first). */
const MAX_NOTES = 32

function readNotesFile(file: string): SwitchNote[] {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { notes?: unknown[] }
    return (Array.isArray(j.notes) ? j.notes : []).map(parseSwitchNote).filter((n): n is SwitchNote => !!n)
  } catch { return [] }
}

/**
 * A switch note at the witness in `dir` (its own file, its own lock: the record is never opened), or the
 * notes of `switchId` it keeps. Null when the directory holds no witness record (no answer): a note is
 * kept only where a witness is.
 */
export function serveSwitchNote(dir: string, op: { op: 'write'; note: SwitchNote } | { op: 'read'; switchId: string }): Promise<SwitchNote[] | null> {
  if (!fs.existsSync(path.join(dir, RECORD))) return Promise.resolve(null)
  const file = path.join(dir, NOTES_FILE)
  if (op.op === 'read') return Promise.resolve(readNotesFile(file).filter((n) => n.switchId === op.switchId))
  // Way a's note is checked as the door checks way b's (witness-wire.ts parseSwitchNote): a watch's id with a job's step,
  // or a field out of bounds, is kept by no witness.
  const n = parseSwitchNote(op.note)
  if (!n) return Promise.resolve(null)
  return tracked(withFileLock(file, async () => {
    const kept = readNotesFile(file).filter((x) => !(x.switchId === n.switchId && x.machine === n.machine))
    const all = [...kept, n].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(-MAX_NOTES)
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, `${JSON.stringify({ v: 1, notes: all })}\n`, { mode: 0o600 })
    fs.renameSync(tmp, file)
    return all.filter((x) => x.switchId === n.switchId)
  }, { timeoutMs: 2_000 }))
}

/**
 * Forget the witnesses this process loaded (tests: a "restart" of the witnesses): every one, or only those in `dirs`
 * (one restarted server's own witness: it counts its record from then on, the others keep their time).
 */
export function forgetLocalWitnesses(dirs?: readonly string[]): void {
  if (!dirs) { cache.clear(); return }
  for (const d of dirs) cache.delete(d)
}

/**
 * Set up witness directories that have never held a record, with the first list (`list`: the
 * whole fixed list when `places` are only the ones on this machine). A directory that already
 * holds one is left as it is (a witness that lost its record rejoins through a list change,
 * never by starting over: store.ts).
 */
export function setUpLocalWitnesses(places: LocalWitnessPlace[], list: string[] = places.map((p) => p.id)): { made: string[]; kept: string[] } {
  const made: string[] = []
  const kept: string[] = []
  for (const p of places) {
    fs.mkdirSync(p.dir, { recursive: true, mode: 0o700 })
    const store = createFilePermitStore(witnessRecordFile(p))
    if (fs.existsSync(witnessRecordFile(p))) { kept.push(p.id); continue }
    bootstrapWitnessStore(store, list)
    made.push(p.id)
  }
  return { made, kept }
}

/**
 * Set up a witness that joins a Walnut already running (permit/store.ts prepareJoiningWitness): it takes
 * nothing until a list change from generation `epoch` or later names it. Kept when a record is there.
 */
export function prepareLocalJoiningWitness(place: LocalWitnessPlace, epoch: number): { made: boolean } {
  fs.mkdirSync(place.dir, { recursive: true, mode: 0o700 })
  if (fs.existsSync(witnessRecordFile(place))) return { made: false }
  prepareJoiningWitness(createFilePermitStore(witnessRecordFile(place)), epoch)
  return { made: true }
}
