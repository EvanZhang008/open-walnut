/** The runner's state of its copy (core/standby/copy-state.ts): a batch under way, landed, failed, then landed again. */
import { describe, expect, it } from 'vitest'
import { CopyStateKeeper } from '../../../src/core/standby/copy-state.js'

describe('copy state', () => {
  it('says the batch under way with its bytes, then what landed, a failure with its reason, and clears it on the next landing', () => {
    let bytes: { stagedBytes: number; sentBytes: number } | null = null
    const k = new CopyStateKeeper('cloud-box', '/srv/standby', () => bytes)
    expect(k.read()).toEqual({ host: 'cloud-box', dir: '/srv/standby' })
    k.started(1_000)
    bytes = { stagedBytes: 6_000, sentBytes: 4_000 }
    expect(k.read().underWay).toEqual({ since: 1_000, stagedBytes: 6_000, sentBytes: 4_000 })
    k.ended({ landed: true, held: { batch: 1, takenAt: '2026-12-01T21:00:00.000Z' } }, 2_000)
    expect(k.read()).toEqual({ host: 'cloud-box', dir: '/srv/standby', held: { batch: 1, takenAt: '2026-12-01T21:00:00.000Z' }, landedAt: 2_000, unreachable: false })
    k.started(3_000)
    k.ended({ landed: false, reason: 'the link dropped', unreachable: true }, 4_000)
    expect(k.read()).toMatchObject({ held: { batch: 1 }, lastFailure: { at: 4_000, reason: 'the link dropped' }, unreachable: true, landedAt: 2_000 })
    expect(k.read().underWay).toBeUndefined()
    k.started(5_000)
    k.ended({ landed: true, held: { batch: 2, takenAt: '2026-12-01T21:01:00.000Z' } }, 6_000)
    expect(k.read().lastFailure).toBeUndefined()
    expect(k.read().held).toEqual({ batch: 2, takenAt: '2026-12-01T21:01:00.000Z' })
  })

  it('a reader cannot change what it keeps', () => {
    const k = new CopyStateKeeper(null, '/srv/standby')
    k.ended({ landed: false, reason: 'void', held: { batch: 1, takenAt: 't' } })
    const r = k.read()
    r.held!.batch = 9
    r.lastFailure!.reason = 'x'
    expect(k.read()).toMatchObject({ held: { batch: 1 }, lastFailure: { reason: 'void' } })
  })
})
