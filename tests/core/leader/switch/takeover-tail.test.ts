/**
 * The old leader's tail after an automatic takeover (takeover-tail.ts, on the old machine) and its settle on the new
 * leader (takeover-settle.ts), over real standby copies in temp folders: what the old home wrote after the batch the
 * takeover started from is saved apart and listed, the home is never written, and only sends its data proves are
 * settled, by op id, on a real permit runtime.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from '../../../../src/lib/sqlite.js'
import { snapshotTo } from '../../../../src/core/standby/index.js'
import { carryTargetDir } from '../../../../src/core/standby/target-files.js'
import { removeTreeUntilGone } from '../../../helpers/remove-tree-until-gone.js'
import { dropFence, readFence, writeFence } from '../../../../src/core/standby/fence.js'
import { readTakeovers, recordTakeover } from '../../../../src/core/leader/switch/takeover-job.js'
import { captureTails, tailName, type TakeoverTail } from '../../../../src/core/leader/switch/takeover-tail.js'
import { CARRY_FENCE_HOLD_MS, followTakeoversOnce, readSettledTail, settleTail } from '../../../../src/core/leader/switch/takeover-settle.js'
import { LocalPeer } from '../../../../src/core/leader/switch/peer.js'
import { readSwitchFile } from '../../../../src/core/leader/switch/ticket.js'
import { appendMayAct, opOutcomesFile, readOpOutcomes } from '../../../../src/core/leader/switch/records.js'
import { setUpLocalWitnesses, forgetLocalWitnesses, localWitnessesIdle } from '../../../../src/core/leader/switch/local-witnesses.js'
import { startPermitRuntime, type PermitRuntime } from '../../../../src/core/leader/switch/runtime.js'
import { setOutwardDoorChecker } from '../../../../src/core/leader/switch/doors.js'
import { openPermitClient, proposeAndWait } from '../../../../src/core/leader/switch/permit-ops.js'
import type { TargetState } from '../../../../src/core/leader/switch/flow.js'
import type { LeaderSwitchSettings, LocalWitnessPlace } from '../../../../src/core/leader/switch/settings.js'
import { DEFAULT_PERMIT_PARAMS } from '../../../../src/core/leader/permit/types.js'

let root = ''
const home = (m: string) => path.join(root, m, 'home')
const standby = (m: string) => path.join(root, m, 'standby')
const put = (h: string, rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(h, rel)), { recursive: true }); fs.writeFileSync(path.join(h, rel), text) }
const runtimes: PermitRuntime[] = []

/** Every file of a tree and its hash: the old home before and after the capture. */
function treeHash(dir: string): string {
  const h = crypto.createHash('sha256')
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else { const st = fs.statSync(p); h.update(`${path.relative(dir, p)}:${st.size}:${st.mtimeMs}:`); h.update(fs.readFileSync(p)) }
    }
  }
  walk(dir)
  return h.digest('hex')
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'leader-tail-'))
  for (const m of ['machine-a', 'machine-b']) fs.mkdirSync(home(m), { recursive: true })
})

afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.stop()
  setOutwardDoorChecker(null)
  forgetLocalWitnesses()
  await localWitnessesIdle()
  await removeTreeUntilGone(root)
})

/**
 * machine-b led and its batch reached machine-a's standby; machine-a took over with it (its record and the batch list
 * in its home), and machine-a's own batch carried them back into machine-b's standby copy.
 */
async function tookOver(id = 'takeover-t1'): Promise<void> {
  put(home('machine-b'), 'notes/a.md', 'a\n')
  put(home('machine-b'), 'notes/b.md', 'b\n')
  put(home('machine-b'), 'notes/c.md', 'c\n')
  expect((await snapshotTo(home('machine-b'), standby('machine-a'))).ok).toBe(true)
  const st = { id, from: 'machine-b', to: 'machine-a', handover: 4, finalBatch: 1, takeover: { record: 4, from: 'machine-b', batch: 1, takenAt: new Date().toISOString(), goneForMs: 12_000, by: 'watch' } } as unknown as TargetState
  await recordTakeover({ home: home('machine-a'), st, standbyDir: standby('machine-a'), led: { commit: 5 } })
  expect((await snapshotTo(home('machine-a'), standby('machine-b'))).ok).toBe(true)
}

/** What machine-b's home wrote after that batch: files, a mail send that left and one it never saw end, op outcomes. */
async function wroteAfter(): Promise<void> {
  await new Promise((r) => setTimeout(r, 20))
  put(home('machine-b'), 'notes/a.md', 'a, edited after the copy\n')
  fs.rmSync(path.join(home('machine-b'), 'notes', 'c.md'))
  put(home('machine-b'), 'notes/d.md', 'd, new after the copy\n')
  fs.mkdirSync(path.join(home('machine-b'), 'plugins', 'mail'), { recursive: true })
  const db = new Database(path.join(home('machine-b'), 'plugins', 'mail', 'mail.sqlite'))
  db.exec("CREATE TABLE sends (idempotency_key TEXT PRIMARY KEY, state TEXT); INSERT INTO sends VALUES ('k0', 'sent'), ('k1', 'sent'), ('k2', 'sending')")
  db.close()
  fs.mkdirSync(path.dirname(opOutcomesFile(home('machine-b'))), { recursive: true })
  // op-old ended before the copy (no door line after it): the new leader's data holds it, the tail lists it not.
  fs.writeFileSync(opOutcomesFile(home('machine-b')), JSON.stringify([{ id: 'op-x', state: 'sent', by: 'machine-b', at: new Date().toISOString() }, { id: 'op-y', state: 'not-sent', by: 'machine-b', at: new Date().toISOString() }, { id: 'op-old', state: 'sent', by: 'machine-b', at: new Date().toISOString() }]))
  for (const opId of ['op-x', 'op-y']) appendMayAct(home('machine-b'), { machine: 'machine-b', event: 'door', mayAct: true, kind: 'trigger-fire', opId, why: 'send' })
  appendMayAct(home('machine-b'), { machine: 'machine-b', event: 'door', mayAct: true, kind: 'mail-send', opId: 'mail:k2', why: 'send' })
  appendMayAct(home('machine-b'), { machine: 'machine-b', event: 'door', mayAct: true, kind: 'mail-send', opId: 'mail:k1', why: 'send' })
}

describe('the old home\'s tail, on the old machine', () => {
  it('saves apart what the home wrote after the batch, lists it with the sends its data proves, and never writes the home', async () => {
    // mail:k0 began before the copy and ended after it (its row says sent): the witnesses may hold it unknown.
    appendMayAct(home('machine-b'), { machine: 'machine-b', event: 'door', mayAct: true, kind: 'mail-send', opId: 'mail:k0', why: 'send' })
    await new Promise((r) => setTimeout(r, 5))
    await tookOver()
    await wroteAfter()
    const before = treeHash(home('machine-b'))
    const got = await captureTails({ home: home('machine-b'), standbyDir: standby('machine-b'), me: 'machine-b' })
    expect(treeHash(home('machine-b'))).toBe(before)
    expect(got).toHaveLength(1)
    const t = readSwitchFile<TakeoverTail>(standby('machine-b'), tailName('takeover-t1'))!
    expect(t).toMatchObject({ id: 'takeover-t1', from: 'machine-b', to: 'machine-a', record: 4, base: { batch: 1 } })
    const by = Object.fromEntries(t.files.map((f) => [f.p, f]))
    expect(by['notes/a.md']).toMatchObject({ how: 'changed', saved: true })
    expect(by['notes/c.md']).toMatchObject({ how: 'deleted' })
    expect(by['notes/d.md']).toMatchObject({ how: 'added', saved: true })
    expect(by['notes/b.md']).toBeUndefined()
    expect(by['plugins/mail/mail.sqlite']).toMatchObject({ how: 'added', db: 1, saved: true })
    expect(fs.readFileSync(path.join(t.savedIn, 'notes', 'a.md'), 'utf8')).toBe('a, edited after the copy\n')
    expect(fs.readFileSync(path.join(t.savedIn, 'notes', 'd.md'), 'utf8')).toBe('d, new after the copy\n')
    // The mail row that left and the outcomes the data holds: provable; the send it began and never saw end: unknown.
    expect(t.ops.sent).toEqual(['mail:k0', 'mail:k1', 'op-x'])
    expect(t.ops.notSent).toEqual(['op-y'])
    expect(t.ops.begun).toEqual(['mail:k2'])
    // Once: a later round finds it captured.
    expect(await captureTails({ home: home('machine-b'), standbyDir: standby('machine-b'), me: 'machine-b' })).toEqual([])
  }, 30_000)

  it('waits for the takeover\'s record to reach the copy, captures only takeovers from this machine, and lists past the cap', async () => {
    expect(await captureTails({ home: home('machine-b'), standbyDir: standby('machine-b'), me: 'machine-b' })).toEqual([])
    await tookOver()
    expect(await captureTails({ home: home('machine-b'), standbyDir: standby('machine-b'), me: 'machine-c' })).toEqual([])
    await wroteAfter()
    const { captureTail } = await import('../../../../src/core/leader/switch/takeover-tail.js')
    const t = (await captureTail({ home: home('machine-b'), standbyDir: standby('machine-b'), me: 'machine-b', id: 'takeover-t1', maxBytes: 10 }))!
    expect(t.notSaved?.files).toBeGreaterThan(0)
    expect(t.files.filter((f) => f.how !== 'deleted' && !f.saved).length).toBe(t.notSaved!.files)
  }, 30_000)
})

describe('the settle, on the new leader', () => {
  it('settles by op id only what the tail proves and the witnesses hold as unknown; the rest stays unknown and listed', () => {
    const unknown = new Set(['mail:k1', 'mail:k2', 'op-y', 'op-z'])
    const runtime = { settleUnknownOp: (id: string) => unknown.delete(id) }
    const tail = { v: 1, id: 'takeover-t1', from: 'machine-b', to: 'machine-a', record: 4, base: { batch: 1, takenAt: '' }, capturedAt: '', home: '/b', savedIn: '/b/s', unreadable: [],
      files: [{ p: 'notes/a.md', how: 'changed', size: 1, saved: true }, { p: 'notes/d.md', how: 'added', size: 1, saved: true }],
      ops: { sent: ['mail:k1', 'op-x'], notSent: ['op-y'], begun: ['mail:k2'] } } as TakeoverTail
    const s = settleTail({ home: home('machine-a'), tail, runtime, unknownBefore: ['mail:k1', 'mail:k2', 'op-y', 'op-z'] })
    // op-x: not unknown here (already known): untouched.
    expect(s.settled).toEqual([{ id: 'mail:k1', state: 'sent' }, { id: 'op-y', state: 'not-sent' }])
    expect(s.leftUnknown).toEqual(['mail:k2', 'op-z'])
    expect(s.files).toEqual({ added: 1, changed: 1, deleted: 0, notSaved: 0 })
    expect(readSettledTail(home('machine-a'), 'takeover-t1')).toEqual(s)
  })

  it('a settled tail\'s outcomes are asked again by the next process that leads (one that ended before its renew carried them)', async () => {
    await tookOver()
    const tail = { v: 1, id: 'takeover-t1', from: 'machine-b', to: 'machine-a', record: 4, base: { batch: 1, takenAt: '' }, capturedAt: '', home: '/b', savedIn: '/b/s', unreadable: [], files: [],
      ops: { sent: ['mail:k1'], notSent: ['op-y'], begun: [] } } as unknown as TakeoverTail
    settleTail({ home: home('machine-a'), tail, runtime: { settleUnknownOp: () => true }, unknownBefore: [] })
    // The process that settled them ended first: the witnesses still hold both as unknown to the next one.
    const unknown = new Map<string, boolean | null>([['mail:k1', null], ['op-y', null]])
    const runtime = { mayAct: () => true, settleUnknownOp: (id: string, sent: boolean) => { if (!unknown.has(id) || unknown.get(id) !== null) return false; unknown.set(id, sent); return true } }
    const done = await followTakeoversOnce({ home: home('machine-a'), me: 'machine-a', runtime: () => runtime as unknown as PermitRuntime, peerOf: async () => ({ refused: 'not asked' }) })
    expect(done).toBe(true)
    expect([...unknown]).toEqual([['mail:k1', true], ['op-y', false]])
    // Once the witnesses hold them, asking again is a no-op.
    expect(await followTakeoversOnce({ home: home('machine-a'), me: 'machine-a', runtime: () => runtime as unknown as PermitRuntime, peerOf: async () => ({ refused: 'not asked' }) })).toBe(true)
  }, 30_000)

  it('a tail whose file was written by a process that ended before it said so is said by the next round (the file comes first, its Health line after)', async () => {
    await tookOver()
    const tail = { v: 1, id: 'takeover-t1', from: 'machine-b', to: 'machine-a', record: 4, base: { batch: 1, takenAt: '' }, capturedAt: '', home: '/b', savedIn: '/b/s', unreadable: [],
      files: [{ p: 'notes/a.md', how: 'changed', size: 1, saved: true }], ops: { sent: [], notSent: [], begun: ['mail:k2'] } } as unknown as TakeoverTail
    // The settle wrote its file and the process ended there: no line was raised.
    settleTail({ home: home('machine-a'), tail, runtime: { settleUnknownOp: () => false }, unknownBefore: [] })
    const said: Array<{ key: string; body: string }> = []
    const runtime = { mayAct: () => true, settleUnknownOp: () => false }
    const round = () => followTakeoversOnce({ home: home('machine-a'), me: 'machine-a', runtime: () => runtime as unknown as PermitRuntime, peerOf: async () => ({ refused: 'not asked' }),
      tellPerson: async () => {}, raise: async (key, line) => { said.push({ key, body: line.body }) } })
    const tailLines = () => said.filter((x) => x.key === 'leader-takeover-tail:takeover-t1')
    expect(readSettledTail(home('machine-a'), 'takeover-t1')?.saidAt).toBeUndefined()
    expect(await round()).toBe(true)
    expect(tailLines()).toHaveLength(1)
    // What the line says is the saved settle's own count, not a fresh one.
    expect(tailLines()[0].body).toContain('1 file(s)')
    expect(tailLines()[0].body).toContain('mail:k2')
    // Said once: the file carries the mark, and a later round (or process) never says it again, so a line the
    // person dismissed does not come back.
    expect(readSettledTail(home('machine-a'), 'takeover-t1')?.saidAt).toBeTruthy()
    expect(await round()).toBe(true)
    expect(tailLines()).toHaveLength(1)
  }, 30_000)

  it('a tail\'s line the store could not take is not marked as said: the next round says it', async () => {
    await tookOver()
    const tail = { v: 1, id: 'takeover-t1', from: 'machine-b', to: 'machine-a', record: 4, base: { batch: 1, takenAt: '' }, capturedAt: '', home: '/b', savedIn: '/b/s', unreadable: [],
      files: [], ops: { sent: [], notSent: [], begun: [] } } as unknown as TakeoverTail
    settleTail({ home: home('machine-a'), tail, runtime: { settleUnknownOp: () => false }, unknownBefore: [] })
    let fail = true
    const said: string[] = []
    const runtime = { mayAct: () => true, settleUnknownOp: () => false }
    const round = () => followTakeoversOnce({ home: home('machine-a'), me: 'machine-a', runtime: () => runtime as unknown as PermitRuntime, peerOf: async () => ({ refused: 'not asked' }),
      tellPerson: async () => {}, raise: async (key) => { if (fail && key.startsWith('leader-takeover-tail:')) throw new Error('disk full'); said.push(key) } })
    expect(await round()).toBe(false)
    expect(readSettledTail(home('machine-a'), 'takeover-t1')?.saidAt).toBeUndefined()
    fail = false
    expect(await round()).toBe(true)
    expect(said.filter((k) => k === 'leader-takeover-tail:takeover-t1')).toHaveLength(1)
    expect(readSettledTail(home('machine-a'), 'takeover-t1')?.saidAt).toBeTruthy()
  }, 30_000)

  it('a takeover its job has not recorded as led yet is followed on, never dropped (the job records the lead a moment after the server first leads)', async () => {
    // The remote rehearsal's kill: the first round ran 1 s after the first lead, the job wrote ledAt 0.2 s later, and
    // a round that counted the record as done ended the follow-up: no Health line, no letter, the tail never read.
    put(home('machine-b'), 'notes/a.md', 'a\n')
    expect((await snapshotTo(home('machine-b'), standby('machine-a'))).ok).toBe(true)
    const st = { id: 'takeover-t2', from: 'machine-b', to: 'machine-a', handover: 4, finalBatch: 1, takeover: { record: 4, from: 'machine-b', batch: 1, takenAt: new Date().toISOString(), goneForMs: 12_000, by: 'watch' } } as unknown as TargetState
    await recordTakeover({ home: home('machine-a'), st, standbyDir: standby('machine-a') })
    const asked: string[] = []
    const told: string[] = []
    const o = {
      home: home('machine-a'), me: 'machine-a', runtime: () => ({ mayAct: () => true, settleUnknownOp: () => false }) as unknown as PermitRuntime,
      peerOf: async (m: string) => { asked.push(m); return { refused: 'not back yet' } }, tellPerson: async (r: { id: string }) => { told.push(r.id) },
    }
    expect(await followTakeoversOnce(o)).toBe(false)
    expect([asked, told]).toEqual([[], []])
    await recordTakeover({ home: home('machine-a'), st, standbyDir: standby('machine-a'), led: { commit: 5 } })
    expect(await followTakeoversOnce(o)).toBe(false)
    expect([asked, told]).toEqual([['machine-b'], ['takeover-t2']])
  }, 30_000)

  it('the carry\'s fence is dropped in the folder the takeover ran on, which the home\'s config need not name (a person\'s --standby-dir)', async () => {
    // A folder of its own: this home's config names no standby folder at all (none is written here).
    const ran = path.join(root, 'machine-a', 'typed-standby')
    put(home('machine-b'), 'notes/a.md', 'a\n')
    expect((await snapshotTo(home('machine-b'), ran)).ok).toBe(true)
    fs.mkdirSync(carryTargetDir(ran), { recursive: true })
    writeFence(ran, { id: 'takeover-t3', from: 'machine-b', why: 'test' })
    dropFence(ran, 'takeover-t3', 'copy')
    const st = { id: 'takeover-t3', from: 'machine-b', to: 'machine-a', handover: 4, finalBatch: 1, takeover: { record: 4, from: 'machine-b', batch: 1, takenAt: new Date().toISOString(), goneForMs: 12_000, by: 'cli' } } as unknown as TargetState
    await recordTakeover({ home: home('machine-a'), st, standbyDir: ran, led: { commit: 5 } })
    expect(readTakeovers(home('machine-a')).find((r) => r.id === 'takeover-t3')?.standbyDir).toBe(path.resolve(ran))
    const o = {
      home: home('machine-a'), me: 'machine-a', runtime: () => ({ mayAct: () => false, settleUnknownOp: () => false }) as unknown as PermitRuntime,
      peerOf: async () => ({ refused: 'not asked' }), tellPerson: async () => {},
    }
    await followTakeoversOnce(o)
    expect(readFence(carryTargetDir(ran))?.id).toBe('takeover-t3')
    // Led past the hold: the next round drops it there.
    const file = path.join(home('machine-a'), 'cache', 'leader-takeover', 'takeover-t3', 'takeover.json')
    const r = JSON.parse(fs.readFileSync(file, 'utf8'))
    fs.writeFileSync(file, JSON.stringify({ ...r, ledAt: new Date(Date.now() - CARRY_FENCE_HOLD_MS - 1_000).toISOString() }))
    await followTakeoversOnce(o)
    expect(readFence(carryTargetDir(ran))).toBeNull()
  }, 30_000)

  it('over a real permit: an op the gone leader registered is unknown to its successor, never sent, and settled sent by the tail', async () => {
    const witnesses: LocalWitnessPlace[] = ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) }))
    setUpLocalWitnesses(witnesses)
    const params = { ...DEFAULT_PERMIT_PARAMS, validMs: 3_000, renewEveryMs: 750, holderMarginMs: 200, witnessMarginMs: 200, minSendRemainingMs: 500, backoffBaseMs: 100, backoffMaxMs: 200 }
    const settings: LeaderSwitchSettings = { witnesses, machines: ['machine-a', 'machine-b'].map((id, i) => ({ id, home: home(id), standbyDir: standby(id), port: 4960 + i })), backWindowHours: 24, params, commitWindowMs: 300_000, stopWaitMs: 120_000, relayCommit: false, takeover: { afterMs: 10_000, maxBehindMs: 60_000 } }
    // machine-b leads, registers mail:k1 and dies before it reports it.
    const b = openPermitClient('machine-b', witnesses, params)
    const g = await proposeAndWait(b, (c) => c.requestGrant())
    expect(g?.outcome).toBe('chosen')
    expect((await proposeAndWait(b, (c) => c.registerOps(['mail:k1']).record))?.outcome).toBe('chosen')
    b.client.stop('crashed')
    const a = await startPermitRuntime({ home: home('machine-a'), holderId: 'machine-a', settings, trial: false, commitHandover: g!.record.number + 1, commitKind: 'takeover' })
    runtimes.push(a)
    const end = Date.now() + 15_000
    while (!a.mayAct() && Date.now() < end) await new Promise((r) => setTimeout(r, 50))
    expect(a.mayAct()).toBe(true)
    await expect(a.beginSend('mail-send', 'mail:k1')).rejects.toThrow(/never sent again/)
    // The old machine is back with its tail: the copy link reads it, the settle reports mail:k1 sent.
    await tookOver()
    await wroteAfter()
    await captureTails({ home: home('machine-b'), standbyDir: standby('machine-b'), me: 'machine-b' })
    const done = await followTakeoversOnce({ home: home('machine-a'), me: 'machine-a', runtime: () => a, peerOf: async (m) => new LocalPeer(settings.machines.find((x) => x.id === m)!, standby(m)) })
    expect(done).toBe(true)
    const s = readSettledTail(home('machine-a'), 'takeover-t1')!
    expect(s.settled).toEqual([{ id: 'mail:k1', state: 'sent' }])
    // The outcome rode a renew: the witnesses hold it, and the new home's data records it.
    const until = Date.now() + 10_000
    while (readOpOutcomes(home('machine-a')).get('mail:k1')?.state !== 'sent' && Date.now() < until) await new Promise((r) => setTimeout(r, 100))
    expect(readOpOutcomes(home('machine-a')).get('mail:k1')?.state).toBe('sent')
    await expect(a.beginSend('mail-send', 'mail:k1')).rejects.toThrow(/sent already/)
    // A second round has nothing left.
    expect(await followTakeoversOnce({ home: home('machine-a'), me: 'machine-a', runtime: () => a, peerOf: async () => ({ refused: 'not asked' }) })).toBe(true)
    // The person heard it once, as a letter (its push reaches the phone): which machine took over, and the copy's moment.
    const { listLetters } = await import('../../../../src/core/human-inbox/store.js')
    const letters = (await listLetters()).letters.filter((l) => l.createdByOp === 'leader-takeover:takeover-t1')
    expect(letters).toHaveLength(1)
    expect(letters[0]!.subject).toMatch(/machine-a.*machine-b/)
    const { LEADER_TAKEOVER } = await import('../../../../src/core/human-inbox/walnut-letters/leader-takeover.js')
    const r = readTakeovers(home('machine-a'))[0]!
    expect(LEADER_TAKEOVER.render('en', { to: r.to, from: r.from, takenAt: r.takenAt, goneForMs: r.goneForMs, behindAtMostMs: 65_000 }).markdown)
      .toMatch(/The copy stops at \*\*\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC\*\*.*proven at most 65 s behind/s)
  }, 40_000)
})
