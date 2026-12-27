/**
 * The texts a session was told are held once, not once per session record (src/core/told-texts.ts): on a
 * server with 9,200 sessions they were 28 MB of 50 (2026-12-26). Equal strings cannot be told apart in
 * JavaScript, so the memory test measures the heap: 400 rows with 40,000 characters each of the same words.
 */
import { describe, expect, it } from 'vitest'
import { rowToSession } from '../../src/core/session-db.js'
import { TOLD_TEXTS_MAX_CHARS, _toldTextCharsForTesting, shareToldTexts } from '../../src/core/told-texts.js'

const LONG = 40_000
const words = (seed: string) => `${seed} ${'prune the pear trees before the frost '.repeat(LONG / 38)}`
const payload = (i: number) => ({
  hintState: { send: i, told: { 'team-guidance': { send: i, at: `t${i}`, hash: words('guidance'), prior: { send: 1, at: 't', hash: words('before') } } } },
  taskRoutingNoted: { version: 'v1', promptHash: `p${i}`, texts: [words('line one'), `own line of session ${i} ${'x'.repeat(60)}`], blocks: { 'user-profile': { version: 'v2', words: [words('profile')] } } },
  taskRoutingNotedByLeader: { version: 'v1', promptHash: 'p', texts: [words('line one')] },
  summary: `summary ${i}`,
})
const row = (i: number) => ({ claude_session_id: `s-${i}`, task_id: 't', started_at: '2026-01-01T00:00:00Z', payload: JSON.stringify(payload(i)) })

describe('the texts sessions were told', () => {
  it('leave every record as it was written', () => {
    for (const i of [1, 2]) {
      const r = rowToSession(row(i)) as unknown as ReturnType<typeof payload>
      const { hintState, taskRoutingNoted, taskRoutingNotedByLeader, summary } = r
      expect({ hintState, taskRoutingNoted, taskRoutingNotedByLeader, summary }).toEqual(payload(i))
    }
  })

  it('take the memory of one record, however many were told them', () => {
    const { gc } = (globalThis as unknown as { Bun: { gc(full: boolean): void } }).Bun
    const used = () => { gc(true); gc(true); return process.memoryUsage().heapUsed }
    const N = 400
    const before = used()
    const records = Array.from({ length: N }, (_, i) => rowToSession(row(i)))
    const grown = used() - before
    expect(records).toHaveLength(N)
    // Six texts of 40,000 characters a record: 96 MB as copies.
    expect(grown / 1048576).toBeLessThan(15)
  })

  it('are kept up to a bound, whatever comes', () => {
    for (let i = 0; i < 600; i++) shareToldTexts({ taskRoutingNoted: { texts: [words(`text ${i}`)] } })
    expect(_toldTextCharsForTesting()).toBeLessThanOrEqual(TOLD_TEXTS_MAX_CHARS + LONG)
  })

  it('may be missing or of another shape in an old row', () => {
    for (const p of [{}, { hintState: null }, { hintState: { told: 'x' } }, { taskRoutingNoted: 'v1' }, { taskRoutingNoted: [] }]) {
      const copy = structuredClone(p) as Record<string, unknown>
      shareToldTexts(copy)
      expect(copy).toEqual(p)
    }
  })
})
