/**
 * A setup saved from Settings after the restart (core/leader/switch/setup-follow.ts), with stand-ins: the witnesses set
 * up and written into the record, followed each minute and then every five while one is missing (with no end before
 * this server first led, at most INIT_TRIES once it led), what the page is told of it, and the undo while no witness
 * was set up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../../helpers/mock-constants.js'

vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-setup-follow'))

import {
  INIT_FAST_TRIES, INIT_RETRY_MS, INIT_SLOW_MS, INIT_TRIES, UndoRefused, followSetupAtBoot, nextTryInMs, resumeSetupFollow, runSetupInit, setupFollowState, stopSetupFollow, undoSetup,
  type InitDeps, type UndoDeps,
} from '../../../../src/core/leader/switch/setup-follow.js'
import { readSetupRecord, writeSetupRecord } from '../../../../src/core/leader/switch/setup-record.js'

let home = ''
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-follow-')) })
afterEach(() => { stopSetupFollow(); vi.useRealTimers(); fs.rmSync(home, { recursive: true, force: true }) })

const saved = () => writeSetupRecord(home, { v: 1, host: 'cloud-box', machine: 'm-cloud', savedAt: 1, witnesses: [{ id: 'w1', at: 'cloud-box' }, { id: 'w2', at: 'companion' }] })
const initDeps = (init: InitDeps['init'], permit: () => string | null = () => 'waiting'): InitDeps => ({ home, now: () => Date.now(), permitState: permit, init })

describe('the witnesses\' setup after the restart', () => {
  it('writes what it did into the record; with no permission loaded it asks nothing', async () => {
    saved()
    const none = vi.fn(async () => ({ ok: true, results: [] }))
    expect((await runSetupInit(initDeps(none, () => null)))?.init).toBeUndefined()
    expect(none).not.toHaveBeenCalled()
    const r = await runSetupInit({ ...initDeps(async () => ({ ok: false, results: [{ witness: 'w1', ok: true, made: true }, { witness: 'w3', ok: false, error: 'no answer from spare-box' }] })), now: () => 5_000 })
    expect(r?.init).toEqual({ at: 5_000, ok: false, results: [{ witness: 'w1', ok: true, made: true }, { witness: 'w3', ok: false, error: 'no answer from spare-box' }] })
    expect(readSetupRecord(home)?.init?.ok).toBe(false)
  })

  it('a setup that throws is recorded with its reason; two asks at once share one run', async () => {
    saved()
    expect((await runSetupInit(initDeps(async () => { throw new Error('link gone') })))?.init).toMatchObject({ ok: false, why: 'link gone' })
    const init = vi.fn(async () => ({ ok: true, results: [] }))
    const [a, b] = await Promise.all([runSetupInit(initDeps(init)), runSetupInit(initDeps(init))])
    expect(init).toHaveBeenCalledTimes(1)
    expect(a).toEqual(b)
  })

  it('a record taken away (an undo) while a setup ran is not written back', async () => {
    saved()
    const r = await runSetupInit(initDeps(async () => { fs.rmSync(path.join(home, 'local'), { recursive: true, force: true }); return { ok: false, results: [] } }))
    expect(r).toBeNull()
    expect(readSetupRecord(home)).toBeNull()
  })

  it('at boot: again each minute while a witness is missing, the page told when, stopped once all are set up', async () => {
    vi.useFakeTimers()
    saved()
    let n = 0
    const init = vi.fn(async () => ({ ok: ++n >= 3, results: [] }))
    followSetupAtBoot(initDeps(init), 3_000)
    expect(setupFollowState()).toMatchObject({ state: 'waiting', tries: 0, nextAt: Date.now() + 3_000 })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(init).toHaveBeenCalledTimes(1)
    expect(setupFollowState()).toMatchObject({ state: 'waiting', tries: 1, nextAt: Date.now() + INIT_RETRY_MS })
    await vi.advanceTimersByTimeAsync(INIT_RETRY_MS)
    await vi.advanceTimersByTimeAsync(INIT_RETRY_MS)
    expect(init).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(INIT_RETRY_MS * 3)
    expect(init).toHaveBeenCalledTimes(3)
    expect(readSetupRecord(home)?.init?.ok).toBe(true)
    expect(setupFollowState().state).toBe('off')
  })

  it('each minute for the first tries, then every five; never ending before the first lead', async () => {
    expect(nextTryInMs(0)).toBe(INIT_RETRY_MS)
    expect(nextTryInMs(INIT_FAST_TRIES - 1)).toBe(INIT_RETRY_MS)
    expect(nextTryInMs(INIT_FAST_TRIES)).toBe(INIT_SLOW_MS)
    vi.useFakeTimers()
    saved()
    const init = vi.fn(async () => ({ ok: false, results: [] }))
    followSetupAtBoot(initDeps(init), 0)
    await vi.advanceTimersByTimeAsync(INIT_RETRY_MS * INIT_FAST_TRIES)
    expect(init).toHaveBeenCalledTimes(INIT_FAST_TRIES)
    // Far past INIT_TRIES, and still trying: the server never led (its sends are held meanwhile).
    await vi.advanceTimersByTimeAsync(INIT_SLOW_MS * (INIT_TRIES + 5))
    expect(init.mock.calls.length).toBeGreaterThan(INIT_TRIES)
    expect(setupFollowState().state).toBe('waiting')
  })

  it('once it led: at most INIT_TRIES tries, then stopped, said with when; Retry follows again', async () => {
    vi.useFakeTimers()
    saved()
    const init = vi.fn(async () => ({ ok: false, results: [] }))
    const d = initDeps(init, () => 'leading')
    followSetupAtBoot(d, 0)
    await vi.advanceTimersByTimeAsync(INIT_SLOW_MS * (INIT_TRIES + 5))
    expect(init).toHaveBeenCalledTimes(INIT_TRIES)
    expect(setupFollowState()).toMatchObject({ state: 'stopped', stoppedAt: expect.any(Number) })
    resumeSetupFollow(d)
    expect(setupFollowState()).toMatchObject({ state: 'waiting', nextAt: Date.now() + INIT_RETRY_MS })
    await vi.advanceTimersByTimeAsync(INIT_RETRY_MS)
    expect(init).toHaveBeenCalledTimes(INIT_TRIES + 1)
  })

  it('at boot: nothing with no record, or with every witness set up', async () => {
    vi.useFakeTimers()
    const init = vi.fn(async () => ({ ok: false, results: [] }))
    followSetupAtBoot(initDeps(init), 0)
    await vi.advanceTimersByTimeAsync(INIT_RETRY_MS)
    expect(init).not.toHaveBeenCalled()
    saved()
    writeSetupRecord(home, { ...readSetupRecord(home)!, init: { at: 1, ok: true, results: [] } })
    followSetupAtBoot(initDeps(init), 0)
    await vi.advanceTimersByTimeAsync(INIT_RETRY_MS)
    expect(init).not.toHaveBeenCalled()
  })
})

describe('undoing a setup', () => {
  const undoDeps = (over: Partial<UndoDeps> = {}) => {
    const d: UndoDeps & { removed: number; reads: number } = {
      removed: 0, reads: 0, home, leads: () => false, removeSections: async () => { d.removed++ },
      readWitnesses: async () => { d.reads++; return [{ id: 'w1', seen: 'absent' }, { id: 'w2', seen: 'absent' }] }, ...over,
    }
    return d
  }
  const code = (p: Promise<unknown>) => p.then(() => 'undone', (e: UndoRefused) => e.code)

  it('while no witness was set up: both sections and the record go, and the follow stops', async () => {
    vi.useFakeTimers()
    saved()
    const init = vi.fn(async () => ({ ok: false, results: [{ witness: 'w1', ok: false, error: 'not made: it did not answer' }] }))
    followSetupAtBoot(initDeps(init), 0)
    await vi.advanceTimersByTimeAsync(0)
    expect(init).toHaveBeenCalledTimes(1)
    const d = undoDeps()
    expect((await undoSetup(d)).host).toBe('cloud-box')
    // A setup of the witnesses had begun: each was read with its key first, and every one held nothing.
    expect(d.reads).toBe(1)
    expect(d.removed).toBe(1)
    expect(readSetupRecord(home)).toBeNull()
    await vi.advanceTimersByTimeAsync(INIT_RETRY_MS * 3)
    expect(init).toHaveBeenCalledTimes(1)
  })

  it('before any setup of the witnesses began (the restart not yet), nothing is read: none can have been made', async () => {
    saved()
    const d = undoDeps({ readWitnesses: async () => { throw new Error('not reached') } })
    await undoSetup(d)
    expect(d.reads).toBe(0)
    expect(d.removed).toBe(1)
  })

  it('a witness made whose answer was lost, or one that does not answer: refused, nothing removed, the follow goes on', async () => {
    saved()
    // The record says nothing was made (the reply was lost), but the setup had begun.
    writeSetupRecord(home, { ...readSetupRecord(home)!, initStartedAt: 1, init: { at: 2, ok: false, results: [{ witness: 'w2', ok: false, error: 'no answer' }] } })
    const kept = undoDeps({ readWitnesses: async () => [{ id: 'w1', seen: 'absent' }, { id: 'w2', seen: 'blank' }] })
    const e1 = await undoSetup(kept).catch((e: UndoRefused) => e)
    expect(e1).toMatchObject({ code: 'witnesses_set_up', message: 'the Cloud companion keeps a witness of this Walnut now: undoing here would leave it behind.' })
    expect(kept.removed).toBe(0)
    const silent = undoDeps({ readWitnesses: async () => [{ id: 'w1', seen: 'unreached', why: 'its Walnut service does not answer witness calls' }, { id: 'w2', seen: 'absent' }] })
    const e2 = await undoSetup(silent).catch((e: UndoRefused) => e)
    expect(e2).toMatchObject({ code: 'witnesses_unconfirmed' })
    expect((e2 as Error).message).toContain('cloud-box its Walnut service does not answer witness calls')
    expect(silent.removed).toBe(0)
    expect(readSetupRecord(home)).not.toBeNull()
  })

  it('no setup of the witnesses starts while an undo reads them, and a setup marks its start before it sends', async () => {
    saved()
    let release!: () => void
    const reading = new Promise<void>((r) => { release = r })
    const init = vi.fn(async () => ({ ok: false, results: [] }))
    writeSetupRecord(home, { ...readSetupRecord(home)!, initStartedAt: 1 })
    const undo = undoSetup(undoDeps({ readWitnesses: async () => { await reading; return [{ id: 'w1', seen: 'absent' }, { id: 'w2', seen: 'absent' }] } }))
    expect((await runSetupInit(initDeps(init)))?.init).toBeUndefined()
    expect(init).not.toHaveBeenCalled()
    release()
    await undo
    saved()
    let startedSeen: number | undefined
    await runSetupInit({ ...initDeps(async () => { startedSeen = readSetupRecord(home)?.initStartedAt; return { ok: false, results: [] } }), now: () => 7_000 })
    expect(startedSeen).toBe(7_000)
    expect(readSetupRecord(home)?.initStartedAt).toBe(7_000)
  })

  it('refused with no record, once a witness was set up, while this Walnut leads, and while the setup runs', async () => {
    expect(await code(undoSetup(undoDeps()))).toBe('no_setup')
    saved()
    writeSetupRecord(home, { ...readSetupRecord(home)!, init: { at: 1, ok: false, results: [{ witness: 'w2', ok: true, made: true }, { witness: 'w1', ok: false, error: 'no answer' }] } })
    const made = await undoSetup(undoDeps()).catch((e: UndoRefused) => e)
    expect(made).toMatchObject({ code: 'witnesses_set_up' })
    expect((made as Error).message).toContain('companion')
    saved()
    expect(await code(undoSetup(undoDeps({ leads: () => true })))).toBe('witnesses_set_up')
    let release!: () => void
    const running = runSetupInit(initDeps(() => new Promise((r) => { release = () => r({ ok: false, results: [] }) })))
    expect(await code(undoSetup(undoDeps()))).toBe('setup_running')
    release()
    await running
    expect(readSetupRecord(home)).not.toBeNull()
  })
})
