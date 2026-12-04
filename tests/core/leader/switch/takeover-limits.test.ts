/**
 * The automatic takeover's wait and copy limit saved from Settings (core/leader/switch/takeover-limits.ts): only while
 * the takeover is on, each one of the page's choices, never during a switch; and what the standby's copy has, against
 * what is saved, by the batch it holds (two saves before a batch keep the first one's "before").
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  saveTakeoverLimits, takeoverInUse, takeoverLimitsStore, TakeoverLimitsRefused,
  type LimitsRecord, type TakeoverLimits, type TakeoverLimitsDeps,
} from '../../../../src/core/leader/switch/takeover-limits.js'

function world(o: { on?: TakeoverLimits | null; copyTakenAt?: number | null; switching?: string | null; configChangedAt?: number | null } = {}) {
  let clock = 1_000_000
  const state = {
    cur: o.on === undefined ? { afterS: 600, maxBehindS: 300 } : o.on, copyTakenAt: ('copyTakenAt' in o ? o.copyTakenAt : 900_000) as number | null | undefined,
    configChangedAt: o.configChangedAt === undefined ? 800_000 : o.configChangedAt, record: null as LimitsRecord | null, writes: [] as TakeoverLimits[],
  }
  const deps: TakeoverLimitsDeps = {
    now: () => (clock += 1_000),
    current: () => state.cur,
    switchUnderWay: () => o.switching ?? null,
    copyTakenAt: () => state.copyTakenAt,
    configChangedAt: async () => state.configChangedAt,
    write: async (l) => { if (!state.cur) return false; state.cur = l; state.writes.push(l); state.configChangedAt = clock; return true },
    record: { read: async () => state.record, write: async (r) => { state.record = r } },
  }
  return { deps, state }
}

const refusal = async (p: Promise<unknown>) => {
  try { await p } catch (err) { expect(err).toBeInstanceOf(TakeoverLimitsRefused); return (err as TakeoverLimitsRefused).code }
  throw new Error('not refused')
}

describe('saveTakeoverLimits', () => {
  it('writes the chosen wait and keeps the limit, with what the copy had before', async () => {
    const w = world()
    const r = await saveTakeoverLimits(w.deps, { afterS: 1_800 })
    expect(r).toMatchObject({ saved: { afterS: 1_800, maxBehindS: 300 }, changed: true })
    expect(w.state.writes).toEqual([{ afterS: 1_800, maxBehindS: 300 }])
    expect(w.state.record).toEqual({ v: 1, before: { afterS: 600, maxBehindS: 300 }, saves: [{ at: r.savedAt, after: { afterS: 1_800, maxBehindS: 300 } }] })
  })

  it('refuses a value that is not one of the choices, and a call with neither', async () => {
    const w = world()
    expect(await refusal(saveTakeoverLimits(w.deps, { afterS: 601 }))).toBe('bad_value')
    expect(await refusal(saveTakeoverLimits(w.deps, { maxBehindS: '300' }))).toBe('bad_value')
    expect(await refusal(saveTakeoverLimits(w.deps, {}))).toBe('bad_value')
    expect(w.state.writes).toEqual([])
  })

  it('refuses while the takeover is off: turning it on is not this route', async () => {
    const w = world({ on: null })
    expect(await refusal(saveTakeoverLimits(w.deps, { afterS: 300 }))).toBe('takeover_off')
  })

  it('refuses while a switch runs from this home', async () => {
    const w = world({ switching: 'switch s1 to m-b is under way (step handover)' })
    expect(await refusal(saveTakeoverLimits(w.deps, { maxBehindS: 60 }))).toBe('switch_under_way')
    expect(w.state.writes).toEqual([])
  })

  it('writes nothing when the values are already saved', async () => {
    const w = world()
    const r = await saveTakeoverLimits(w.deps, { afterS: 600, maxBehindS: 300 })
    expect(r).toMatchObject({ changed: false, savedAt: null })
    expect(w.state.writes).toEqual([])
    expect(w.state.record).toBeNull()
  })

  it('two saves before the copy takes a batch keep the first one\'s before and both saves; after a batch the next save starts again', async () => {
    const w = world()
    await saveTakeoverLimits(w.deps, { afterS: 1_800 })
    await saveTakeoverLimits(w.deps, { afterS: 300 })
    expect(w.state.record!.before).toEqual({ afterS: 600, maxBehindS: 300 })
    expect(w.state.record!.saves.map((x) => x.after.afterS)).toEqual([1_800, 300])
    // The copy took a batch after the last save: it has 300 now, though config.yaml changed since in another setting.
    w.state.copyTakenAt = w.state.record!.saves.at(-1)!.at + 1
    w.state.configChangedAt = w.state.copyTakenAt + 5_000
    await saveTakeoverLimits(w.deps, { maxBehindS: 900 })
    expect(w.state.record).toMatchObject({ before: { afterS: 300, maxBehindS: 300 }, saves: [{ after: { afterS: 300, maxBehindS: 900 } }] })
  })

  it('a change by hand after the copy\'s batch, or no batch yet, or the copy not read yet: before is not known', async () => {
    const hand = world({ copyTakenAt: 900_000, configChangedAt: 950_000 })
    await saveTakeoverLimits(hand.deps, { afterS: 1_800 })
    expect(hand.state.record!.before).toBeNull()
    const none = world({ copyTakenAt: null })
    await saveTakeoverLimits(none.deps, { afterS: 1_800 })
    expect(none.state.record!.before).toBeNull()
    const unread = world({ copyTakenAt: undefined })
    await saveTakeoverLimits(unread.deps, { afterS: 1_800 })
    expect(unread.state.record!.before).toBeNull()
  })

  it('past eight saves the copy has not taken, the oldest goes and before is not known', async () => {
    const w = world()
    const values = [300, 1_800]
    for (let i = 0; i < 9; i++) await saveTakeoverLimits(w.deps, { afterS: values[i % 2] })
    expect(w.state.record!.saves).toHaveLength(8)
    expect(w.state.record!.before).toBeNull()
  })
})

describe('takeoverInUse', () => {
  const saved = { afterS: 1_800, maxBehindS: 300 }
  const record: LimitsRecord = { v: 1, before: { afterS: 600, maxBehindS: 300 }, saves: [{ at: 8_000, after: { afterS: 300, maxBehindS: 300 } }, { at: 10_000, after: saved }] }

  it('a save the copy has not taken: the last save before its batch, else the values before the first', () => {
    expect(takeoverInUse({ saved, record, copyTakenAt: 9_000, configChangedAt: 9_990 })).toEqual({ standby: { afterS: 300, maxBehindS: 300 }, savedAt: 10_000 })
    expect(takeoverInUse({ saved, record, copyTakenAt: 7_000, configChangedAt: 9_990 })).toEqual({ standby: record.before, savedAt: 10_000 })
    // No batch yet: the copy has none of them.
    expect(takeoverInUse({ saved, record, copyTakenAt: null, configChangedAt: 9_990 })).toEqual({ standby: null, savedAt: 10_000 })
  })

  it('a batch after the last save: what is saved, whatever else config.yaml changed since', () => {
    expect(takeoverInUse({ saved, record, copyTakenAt: 12_000, configChangedAt: 15_000 })).toEqual({ standby: saved, savedAt: null })
  })

  it('no save of the page to go by: what is saved once the batch came after the config\'s last change, else not known', () => {
    expect(takeoverInUse({ saved, record: null, copyTakenAt: 12_000, configChangedAt: 11_000 })).toEqual({ standby: saved, savedAt: null })
    expect(takeoverInUse({ saved, record: null, copyTakenAt: 12_000, configChangedAt: 13_000 })).toEqual({ standby: null, savedAt: null })
    // A record of other values (the config was changed by hand after the page's save) says nothing of these.
    expect(takeoverInUse({ saved: { afterS: 300, maxBehindS: 60 }, record, copyTakenAt: 9_000, configChangedAt: 13_000 })).toEqual({ standby: null, savedAt: null })
  })

  it('the copy\'s state not read yet (a restart): not known', () => {
    expect(takeoverInUse({ saved, record, copyTakenAt: undefined, configChangedAt: 1 })).toEqual({ standby: null, savedAt: null })
  })

  it('off: nothing', () => {
    expect(takeoverInUse({ saved: null, record, copyTakenAt: 1, configChangedAt: 1 })).toBeNull()
  })
})

describe('takeoverLimitsStore', () => {
  it('keeps the record beside the home, in the machine\'s own folder, and reads back only a whole one', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'takeover-limits-'))
    try {
      const store = takeoverLimitsStore(home)
      await expect(store.read()).rejects.toThrow()
      const r: LimitsRecord = { v: 1, before: { afterS: 600, maxBehindS: 300 }, saves: [{ at: 5, after: { afterS: 300, maxBehindS: 300 } }] }
      await store.write(r)
      expect(fs.existsSync(path.join(home, 'local', 'leader-switch', 'takeover-limits.json'))).toBe(true)
      expect(await store.read()).toEqual(r)
      await store.write({ ...r, before: null })
      expect(await store.read()).toEqual({ ...r, before: null })
      const file = path.join(home, 'local', 'leader-switch', 'takeover-limits.json')
      for (const bad of [{ v: 1, before: { afterS: 600 }, saves: [] }, { v: 1, before: null, saves: [{ at: 5 }] }, { v: 1, before: null }, { v: 2, before: null, saves: [] }]) {
        fs.writeFileSync(file, JSON.stringify(bad))
        expect(await store.read(), JSON.stringify(bad)).toBeNull()
      }
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })
})
