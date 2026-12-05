/**
 * The job ids this server sent (host-exec-sent-ids.ts): rows older than a day are dropped when the file
 * is read and the file is rewritten compactly; a row taken back stays gone.
 *
 * MACHINE SAFETY: a temp home only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-exec-sent-ids'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { forgetSentId, noteSentId, resetSentIdsForTest, sentIdOf } from '../../../src/core/hosts/host-exec-sent-ids.js'

const file = () => path.join(WALNUT_HOME, 'cache', 'host-exec-sent-ids.jsonl')
const row = (jobId: string, startedAt: number) => ({ jobId, taskId: 't', host: 'h', command: 'true', startedAt })
const lines = () => fs.readFileSync(file(), 'utf8').split('\n').filter(Boolean)

beforeEach(() => { resetSentIdsForTest(); fs.rmSync(file(), { force: true }) })

describe('the sent ids on disk', () => {
  it('drops rows older than a day and taken-back rows when read, and rewrites the file with what is left', async () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true })
    const day = 24 * 60 * 60_000
    fs.writeFileSync(file(), [
      row('hx-old-0001', Date.now() - day - 60_000), row('hx-keep-001', Date.now() - 1_000), row('hx-gone-001', Date.now() - 2_000), { jobId: 'hx-gone-001', removed: true },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n')
    expect(await sentIdOf('hx-old-0001')).toBeUndefined()
    expect(await sentIdOf('hx-gone-001')).toBeUndefined()
    expect(await sentIdOf('hx-keep-001')).toMatchObject({ jobId: 'hx-keep-001' })
    expect(lines().map((l) => JSON.parse(l).jobId)).toEqual(['hx-keep-001'])
  })

  it('a noted id is found, and one taken back is not, across a restart', async () => {
    await noteSentId(row('hx-note-001', Date.now()))
    await noteSentId(row('hx-note-002', Date.now()))
    await forgetSentId('hx-note-002')
    resetSentIdsForTest()
    expect(await sentIdOf('hx-note-001')).toBeDefined()
    expect(await sentIdOf('hx-note-002')).toBeUndefined()
  })

  it('prunes on every write: a row that aged out goes, and the file is rewritten once it holds far more lines than rows', async () => {
    const day = 24 * 60 * 60_000
    await noteSentId(row('hx-aged-0001', Date.now() - day - 5_000))
    await noteSentId(row('hx-live-0001', Date.now()))
    expect(await sentIdOf('hx-aged-0001')).toBeUndefined()
    // Many sends and taken-back marks: the file never grows without end.
    for (let i = 0; i < 120; i++) { await noteSentId(row(`hx-churn-${i}`, Date.now())); await forgetSentId(`hx-churn-${i}`) }
    await noteSentId(row('hx-live-0002', Date.now()))
    expect(lines().length).toBeLessThan(120)
    resetSentIdsForTest()
    expect(await sentIdOf('hx-live-0001')).toBeDefined()
    expect(await sentIdOf('hx-live-0002')).toBeDefined()
    expect(await sentIdOf('hx-churn-3')).toBeUndefined()
  })
})
