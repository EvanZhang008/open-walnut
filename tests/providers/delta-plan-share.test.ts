/**
 * A Walnut server update's delta plan is computed once per new file and old file, however many hosts ask
 * (src/providers/delta-plan-share.ts), one heavy buffer job runs at a time process-wide
 * (src/core/observability/heavy-buffers.ts), and a plan copies the file's bytes little.
 *
 * 2026-12-16, after a wake on the Mac: three hosts on the same old build planned the same delta at
 * once, each unpacking the 172.5 MB file and copying each block twice more (three identical plans
 * of 1295 pieces), and the footprint went 4.6 to 10 GB in 30 s.
 *
 * MACHINE SAFETY: in memory only; the host's block hashes are answered by a fake `run`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { DELTA_BLOCK_BYTES, planDeltaAgainst, planWalnutFileDelta, type WalnutFileDelta } from '../../src/providers/walnut-file-delta.js'
import { createDeltaPlanShare, _resetSharedDeltaPlansForTesting, type ComputeDeltaPlan } from '../../src/providers/delta-plan-share.js'
import { heavyBufferJobsNow, withHeavyBuffers, _heavyBuffersMostAtOnceForTesting } from '../../src/core/observability/heavy-buffers.js'
import { BURST_RISE_MB, watchMemoryBurst, _resetMemoryLedgerForTesting } from '../../src/core/observability/memory-ledger.js'
import { log } from '../../src/logging/index.js'

const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex')

/** A made-up file of `blocks` blocks, each block's bytes seeded by `seed(index)`. */
function fileOf(blocks: number, seed: (i: number) => number): Buffer {
  const b = Buffer.alloc(blocks * DELTA_BLOCK_BYTES)
  for (let i = 0; i < blocks; i++) {
    let x = (seed(i) * 2654435761) >>> 0
    for (let j = 0; j < DELTA_BLOCK_BYTES; j += 4) { x = (x * 1103515245 + 12345) >>> 0; b.writeUInt32LE(x, i * DELTA_BLOCK_BYTES + j) }
  }
  return b
}

const blockHashes = (file: Buffer): string[] =>
  Array.from({ length: Math.ceil(file.length / DELTA_BLOCK_BYTES) }, (_, i) => sha(file.subarray(i * DELTA_BLOCK_BYTES, (i + 1) * DELTA_BLOCK_BYTES)))

/** A host whose slot holds `file`: answers blockHashScript as the real script prints. */
const hostWith = (file: Buffer) => async (command: string): Promise<string> => {
  expect(command).toContain('delta=hashed')
  return [`size=${file.length}`, ...blockHashes(file).map((h, i) => `b ${i} ${h}`), 'delta=hashed'].join('\n')
}

const BLOCKS = 24
const OLD = fileOf(BLOCKS, (i) => i)
/** The new build: every third block changed (8 of 24). */
const NEW = fileOf(BLOCKS, (i) => (i % 3 === 0 ? i + 1000 : i))
/** Another old build: two more blocks differ from the new one (10 of 24 changed). */
const OTHER_OLD = fileOf(BLOCKS, (i) => (i === 1 || i === 2 ? i + 7000 : i))
const GZ = zlib.gzipSync(NEW)

/** planWalnutFileDelta, counting its calls and how many ran at once (a fake gz job counts too). */
function counted() {
  const c = { calls: 0, active: 0, most: 0 }
  const compute: ComputeDeltaPlan = async (gz, hashes, o) => {
    c.calls++
    c.active++
    c.most = Math.max(c.most, c.active)
    try { return await planWalnutFileDelta(gz, hashes, o) } finally { c.active-- }
  }
  return { c, compute }
}

/** The changed blocks' bytes the plan's pieces unpack to, checked against the new file. */
function expectPlanOf(plan: WalnutFileDelta, changed: number[]): void {
  expect(plan.changed).toEqual(changed)
  const raw = zlib.gunzipSync(Buffer.concat(plan.pieces!.map((p) => p.gz)))
  expect(raw.equals(Buffer.concat(changed.map((i) => NEW.subarray(i * DELTA_BLOCK_BYTES, (i + 1) * DELTA_BLOCK_BYTES))))).toBe(true)
  expect(plan.sha256).toBe(sha(NEW))
}

beforeEach(() => { _resetSharedDeltaPlansForTesting(); _heavyBuffersMostAtOnceForTesting(true) })
afterEach(() => { vi.restoreAllMocks() })

describe('one delta plan per new file and old file', () => {
  it('three hosts on the same old build updating at once: the plan is computed exactly once, and all three get it', async () => {
    const { c, compute } = counted()
    const share = createDeltaPlanShare({ compute, underPressure: () => false })
    // The first host's gz is the server's; the others read their own copy of the same bytes.
    const gzOf = [() => GZ, () => Buffer.from(GZ), async () => Buffer.from(GZ)]
    const got = await Promise.all(gzOf.map((gz) => planDeltaAgainst(hostWith(OLD), '/slot/walnut', gz, { pieces: true, share })))
    expect(c.calls).toBe(1)
    expect(share.computed).toBe(1)
    expect(got[1]!.plan).toBe(got[0]!.plan)
    expect(got[2]!.plan).toBe(got[0]!.plan)
    expect(got.map((g) => g!.baseSize)).toEqual([OLD.length, OLD.length, OLD.length])
    expectPlanOf(got[0]!.plan, [0, 3, 6, 9, 12, 15, 18, 21])
    // Shared, so read only.
    expect(Object.isFrozen(got[0]!.plan.changed)).toBe(true)
  })

  it('the process share does the same with no share passed (the Walnut server update path)', async () => {
    const got = await Promise.all([0, 1, 2].map(() => planDeltaAgainst(hostWith(OLD), '/slot/walnut', () => GZ, { pieces: true })))
    expect(got[1]!.plan).toBe(got[0]!.plan)
    expect(got[2]!.plan).toBe(got[0]!.plan)
  })

  it('two different old builds: computed twice, never at the same time, nor beside a gz job', async () => {
    const { c, compute } = counted()
    const share = createDeltaPlanShare({ compute, underPressure: () => false })
    const gzJob = withHeavyBuffers('gz of a made-up file', 1, async () => {
      c.active++
      c.most = Math.max(c.most, c.active)
      await new Promise((resolve) => setTimeout(resolve, 20))
      c.active--
    })
    const [a, b] = await Promise.all([
      planDeltaAgainst(hostWith(OLD), '/slot/walnut', () => GZ, { pieces: true, share }),
      planDeltaAgainst(hostWith(OTHER_OLD), '/slot/walnut', () => GZ, { pieces: true, share }),
      gzJob,
    ])
    expect(c.calls).toBe(2)
    expect(c.most).toBe(1)
    expect(_heavyBuffersMostAtOnceForTesting()).toBe(1)
    expectPlanOf(a!.plan, [0, 3, 6, 9, 12, 15, 18, 21])
    expectPlanOf(b!.plan, [0, 1, 2, 3, 6, 9, 12, 15, 18, 21])
    expect(heavyBufferJobsNow()).toEqual({ running: [], waiting: [] })
  })

  it('a host that asks just after gets the kept plan; it goes after its keep time, at most two are kept, none under pressure', async () => {
    const { c, compute } = counted()
    let t = 0
    let pressure = false
    const share = createDeltaPlanShare({ compute, now: () => t, keepMs: 1_000, maxKept: 2, underPressure: () => pressure, weakly: () => ({ deref: () => undefined }) })
    const ask = (base: Buffer) => share.plan(GZ, blockHashes(base), { pieces: true })
    await ask(OLD)
    t = 900
    await ask(OLD)
    expect(c.calls).toBe(1)
    t = 1_900
    await ask(OLD)
    expect(c.calls).toBe(2)
    await ask(OTHER_OLD)
    await ask(fileOf(BLOCKS, (i) => (i === 4 ? i + 9000 : i)))
    expect(share.kept().entries).toBe(2)
    expect(c.calls).toBe(4)
    pressure = true
    t = 10_000
    await ask(OLD)
    await ask(OLD)
    expect(c.calls).toBe(6)
    expect(share.kept().entries).toBe(0)
  })

  it('a plan an upload still holds is shared by every later host, memory short or its keep time over; once none does it is computed again', async () => {
    for (const pressure of [true, false]) {
      const { c, compute } = counted()
      let t = 0
      let used = true
      const share = createDeltaPlanShare({ compute, now: () => t, keepMs: 1_000, underPressure: () => pressure, weakly: (plan) => ({ deref: () => (used ? plan : undefined) }) })
      const ask = () => share.plan(GZ, blockHashes(OLD), { pieces: true })
      const first = await ask()
      for (let host = 0; host < 3; host++) {
        t += 5_000
        expect(await ask()).toBe(first)
      }
      expect(c.calls).toBe(1)
      expect(share.kept().entries).toBe(0)
      used = false
      expect(await ask()).not.toBe(first)
      expect(c.calls).toBe(2)
    }
  })

  it('a failed plan is not kept: the next ask computes again', async () => {
    let calls = 0
    const share = createDeltaPlanShare({ compute: async () => { calls++; throw new Error('made-up failure') }, underPressure: () => false })
    await expect(share.plan(GZ, blockHashes(OLD))).rejects.toThrow('made-up failure')
    // planDeltaAgainst answers null then: the whole file goes.
    vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    expect(await planDeltaAgainst(hostWith(OLD), '/slot/walnut', () => GZ, { share })).toBeNull()
    expect(calls).toBe(2)
  })
})

describe('a plan copies the file little', () => {
  for (const pieces of [true, false]) {
    it(`${pieces ? 'pieces' : 'one gzip stream'}: bytes copied stay under 1.25x the file, counted and through Buffer's copying calls`, async () => {
      let counted = 0
      let viaBuffer = 0
      const concat = Buffer.concat
      const from = Buffer.from
      vi.spyOn(Buffer, 'concat').mockImplementation(((list: readonly Uint8Array[], total?: number) => {
        viaBuffer += total ?? list.reduce((n, b) => n + b.length, 0)
        return concat.call(Buffer, list, total)
      }) as unknown as typeof Buffer.concat)
      vi.spyOn(Buffer, 'from').mockImplementation(((value: unknown, ...rest: unknown[]) => {
        if (value instanceof Uint8Array) viaBuffer += value.length
        return (from as unknown as (...a: unknown[]) => Buffer).apply(Buffer, [value, ...rest])
      }) as unknown as typeof Buffer.from)
      const plan = await planWalnutFileDelta(GZ, blockHashes(OLD), { pieces, copied: (n) => { counted += n } })
      vi.restoreAllMocks()
      expect(plan!.changed).toEqual([0, 3, 6, 9, 12, 15, 18, 21])
      if (pieces) expectPlanOf(plan!, plan!.changed)
      else expect(zlib.gunzipSync(plan!.payload!).length).toBe(8 * DELTA_BLOCK_BYTES)
      expect(counted).toBeLessThanOrEqual(1.25 * NEW.length)
      // Before 2026-12-16 a plan copied every block twice: over 2x the file here.
      expect(viaBuffer).toBeLessThanOrEqual(1.25 * NEW.length)
    })
  }
})

describe('the memory burst line names the heavy buffer work', () => {
  it('a running job and a waiting one, with their bytes', async () => {
    _resetMemoryLedgerForTesting()
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {})
    let release!: () => void
    const first = withHeavyBuffers('delta plan of the walnut file (made-up)', 96 * 1024 * 1024, () => new Promise<void>((resolve) => { release = resolve }))
    const second = withHeavyBuffers('gz of the walnut file for made-up-target', 0, async () => {})
    await new Promise((resolve) => setImmediate(resolve))
    const t = 50_000_000
    await watchMemoryBurst(t, 2000)
    expect(await watchMemoryBurst(t + 30_000, 2000 + BURST_RISE_MB * 2)).toBe(true)
    const line = warn.mock.calls.find((call) => call[0] === 'memory burst')?.[1] as { context: Record<string, unknown> }
    expect(line.context.heavyBuffers).toMatchObject({
      running: [{ name: 'delta plan of the walnut file (made-up)', mb: 96 }],
      waiting: [{ name: 'gz of the walnut file for made-up-target', mb: 0 }],
    })
    release()
    await Promise.all([first, second])
    expect(heavyBufferJobsNow()).toEqual({ running: [], waiting: [] })
  })
})

describe('a stuck heavy job never holds the others', () => {
  it('a job running past its limit lets the next one start, and is logged once', async () => {
    const warn = vi.spyOn(log.obs, 'warn').mockImplementation(() => {})
    let releaseStuck!: () => void
    const stuck = withHeavyBuffers('made-up stuck job', 1, () => new Promise<void>((resolve) => { releaseStuck = resolve }), 30)
    let nextRan = false
    const next = withHeavyBuffers('made-up next job', 1, async () => { nextRan = true })
    await new Promise((resolve) => setImmediate(resolve))
    expect(nextRan).toBe(false)
    await next
    expect(nextRan).toBe(true)
    expect(warn.mock.calls.filter((call) => String(call[0]).startsWith('heavy buffer job ran past its limit'))).toHaveLength(1)
    releaseStuck()
    await stuck
    warn.mockRestore()
  })
})

describe('kept plans go when memory runs short', () => {
  it('a plan kept before the pressure is dropped at the next ask under pressure', async () => {
    const { c, compute } = counted()
    let pressure = false
    const share = createDeltaPlanShare({ compute, underPressure: () => pressure })
    await share.plan(GZ, blockHashes(OLD), { pieces: true })
    expect(share.kept().entries).toBe(1)
    pressure = true
    await share.plan(GZ, blockHashes(OTHER_OLD), { pieces: true })
    expect(share.kept().entries).toBe(0)
    expect(c.calls).toBe(2)
  })
})
