/**
 * The approvals store parses its file once per version of it, for every looking reader.
 *
 * 2026-12-15, the Mac after a wake: approvals.json (0.8 MB) was parsed 64 times in ten minutes
 * (50 MB of text, every object of it garbage a moment later) for 6 writes, by the waits, the
 * status passes and the held sweep; the memory burst line named it among its biggest files. A
 * looking read now shares one parse (utils/json-kept.ts readJsonFileKept), and what the store
 * hands out is still a copy of the caller's own.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-approvals-read-once'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { answerApproval, createApproval, getApproval, listApprovals, _resetApprovalTimersForTesting } from '../../../src/core/approvals/store.js'
import { _setFenceDepsForTest } from '../../../src/core/approvals/single-use-fence.js'
import { RACY_MS, _resetJsonKeptForTesting } from '../../../src/utils/json-kept.js'
import { _resetJsonIoForTesting, jsonIoTop } from '../../../src/core/observability/json-io.js'

const asksPath = () => path.join(WALNUT_HOME, 'approvals', 'approvals.json')
const parses = () => jsonIoTop(50).find((r) => r.file === asksPath())?.reads ?? 0
/** A file changed this moment is read, never kept (json-kept.ts RACY_MS): wait until it is older. */
const pastRacyWindow = () => vi.waitFor(async () => {
  const s = await fs.stat(asksPath())
  expect(Date.now() - Math.max(s.mtimeMs, s.ctimeMs)).toBeGreaterThanOrEqual(RACY_MS)
})

beforeEach(async () => {
  _resetApprovalTimersForTesting()
  _resetJsonKeptForTesting()
  _setFenceDepsForTest({ activity: async () => ({ lastSeenAt: Date.now(), streaming: false }) })
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

async function seed(): Promise<string[]> {
  const ids: string[] = []
  for (const what of ['Publish the acme notes', 'Rotate the marina token', 'Deploy the sample site']) {
    ids.push((await createApproval({ what, requester: { host: 'build-box' } })).approval.id)
  }
  await pastRacyWindow()
  _resetJsonIoForTesting()
  return ids
}

describe('approvals store reads', () => {
  it('forty looking reads of an unchanged file parse it once (each one parsed it before)', async () => {
    const ids = await seed()
    for (let i = 0; i < 20; i += 1) {
      expect((await getApproval(ids[i % ids.length]!))?.id).toBe(ids[i % ids.length])
      expect((await listApprovals({ status: 'pending' })).map((a) => a.id).sort()).toEqual([...ids].sort())
    }
    expect(parses()).toBe(1)
  })

  it('a record handed out is the caller\'s own: changing it changes nothing for the next reader', async () => {
    const [id] = await seed()
    const rec = (await getApproval(id!))!
    rec.what = 'changed by a caller'
    rec.requester.host = 'another-box'
    const view = (await listApprovals({ status: 'pending' })).find((a) => a.id === id)!
    view.what = 'changed by a caller'
    expect((await getApproval(id!))?.what).toBe('Publish the acme notes')
    expect((await getApproval(id!))?.requester.host).toBe('build-box')
    expect((await listApprovals({ status: 'pending' })).find((a) => a.id === id)?.what).toBe('Publish the acme notes')
  })

  it('another process renaming in a file of the same size with a new state: the next read has it', async () => {
    const [id] = await seed()
    expect((await getApproval(id!))?.status).toBe('pending')
    const before = await fs.stat(asksPath())
    // 'pending' and 'expired' have one length: the file's size stays, its inode and times do not.
    const stored = await fs.readFile(asksPath(), 'utf8')
    const raw = JSON.parse(stored) as { approvals: Array<{ id: string; status: string }> }
    // Written back as the store writes it: the format that gives the stored text again.
    const write = [(v: unknown) => JSON.stringify(v, null, 2) + '\n', (v: unknown) => JSON.stringify(v, null, 2), (v: unknown) => JSON.stringify(v)]
      .find((f) => f(raw) === stored)!
    expect(write).toBeDefined()
    raw.approvals.find((a) => a.id === id)!.status = 'expired'
    const text = write(raw)
    const tmp = `${asksPath()}.other-process`
    await fs.writeFile(tmp, text)
    await fs.rename(tmp, asksPath())
    expect((await fs.stat(asksPath())).size).toBe(before.size)
    await pastRacyWindow()
    expect((await getApproval(id!))?.status).toBe('expired')
  })

  it('a write is read at once: the answered ask reads answered', async () => {
    const [id] = await seed()
    const asked = (await getApproval(id!))!
    expect(asked.status).toBe('pending')
    await answerApproval(id!, { decision: 'approve', digest: asked.digest, device: { name: 'Web console', kind: 'web' } })
    expect((await getApproval(id!))?.status).toBe('approved')
    expect((await listApprovals({ status: 'pending' })).map((a) => a.id)).not.toContain(id)
  })
})
