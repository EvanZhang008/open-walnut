/**
 * A move of a conversation to another folder moves the session's files, so an archived one comes
 * back plain first. When it cannot come back (its history is only in remote storage, and the
 * storage is out of reach) the move is refused with that reason and nothing moves: before, the
 * restore's result was not looked at, and the rename then failed on a file that was not there.
 * Made-up sessions in a temp folder only.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-move-archived'))
vi.mock('../../../src/core/session-file-reader.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/core/session-file-reader.js')>(),
  findLocalJsonlPath: vi.fn(),
}))

// Another host, made up: what its Walnut server answers to the move's calls.
const host = { restore: null as string | null, plainThere: false, renamed: [] as string[][] }
const HOST_FOUND = '/made-up/transcripts/-made-up-old/s-move.jsonl'
vi.mock('../../../src/core/transfer/daemon-transfer-client.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/core/transfer/daemon-transfer-client.js')>(),
  restoreTranscriptOn: vi.fn(async () => host.restore),
  realpathOn: vi.fn(async (_h: string, p: string) => p),
}))
vi.mock('../../../src/core/daemon-file-reader.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/core/daemon-file-reader.js')>(),
  DaemonFileReader: class {
    findSessionPath = async () => HOST_FOUND
    stat = async (p: string) => (p === HOST_FOUND && host.plainThere ? { mtimeMs: 1, size: 1 } : null)
    ensureDir = async () => {}
    renamePath = async (a: string, b: string) => { host.renamed.push([a, b]) }
  },
}))

import { moveConversation } from '../../../src/core/sessions/folder-gone.js'
import { encodeProjectPath, findLocalJsonlPath } from '../../../src/core/session-file-reader.js'
import { MANIFEST_SUFFIX, archiveTranscripts, setRemoteFetcher } from '../../../src/providers/transcript-archive.js'
import { resetRemoteFailures } from '../../../src/providers/transcript-remote-retry.js'
import type { SessionRecord } from '../../../src/core/types.js'

const DAY = 86_400_000
const SID = 's-move'
let root = ''
let madeUp = ''
let proj = ''
let from = ''
let to = ''
let body = ''

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-move-archived-')))
  madeUp = path.join(root, 'transcripts')
  from = path.join(root, 'old-folder')
  to = path.join(root, 'new-folder')
  fs.mkdirSync(from)
  fs.mkdirSync(to)
  proj = path.join(madeUp, encodeProjectPath(from))
  fs.mkdirSync(proj, { recursive: true })
  const main = path.join(proj, `${SID}.jsonl`)
  body = Array.from({ length: 4000 }, (_, i) => JSON.stringify({ type: 'assistant', uuid: `u-${i}`, text: `line ${i} ${(i * 2654435761 % 1e9).toString(36)}` }) + '\n').join('')
  fs.writeFileSync(main, body)
  const old = (Date.now() - 5 * DAY) / 1000
  fs.utimesSync(main, old, old)
  const pass = { olderThanMs: 60 * DAY, now: Date.now() + 100 * DAY }
  expect((await archiveTranscripts([madeUp], pass)).sessions).toBe(1)
  await archiveTranscripts([madeUp], pass)
  expect(fs.existsSync(main)).toBe(false)
  // The lookup answers an archived session's plain path, nothing restored.
  vi.mocked(findLocalJsonlPath).mockResolvedValue(main)
})
afterEach(() => {
  setRemoteFetcher(null)
  resetRemoteFailures()
  vi.mocked(findLocalJsonlPath).mockReset()
  fs.rmSync(root, { recursive: true, force: true })
})

const record = () => ({ claudeSessionId: SID, cwd: from, taskId: 'task-1' }) as unknown as SessionRecord

describe('a move of an archived conversation', () => {
  it('brings it back plain and moves it whole', async () => {
    expect(await moveConversation(record(), to)).toBe('moved')
    const target = path.join(madeUp, encodeProjectPath(to), `${SID}.jsonl`)
    expect(fs.readFileSync(target, 'utf8')).toBe(body)
    expect(fs.readdirSync(proj).filter((n) => !n.startsWith('.'))).toEqual([])
  })

  it('whose history cannot come back is refused with the reason, and nothing moves', async () => {
    // Only remote storage holds its `.gz`, and the storage is out of reach.
    const gzPath = path.join(proj, `${SID}.jsonl.gz`)
    const gz = fs.readFileSync(gzPath)
    const manifest = path.join(proj, SID + MANIFEST_SUFFIX)
    const m = JSON.parse(fs.readFileSync(manifest, 'utf8'))
    fs.writeFileSync(manifest, JSON.stringify({ ...m, remote: { bucket: 'made-up', uploadedAt: 1, offloadedAt: 2, files: [{ rel: `${SID}.jsonl`, key: `made-up/${SID}.jsonl.gz`, gzSize: gz.length, gzSha256: createHash('sha256').update(gz).digest('hex'), md5: 'unused' }] } }))
    fs.rmSync(gzPath)
    setRemoteFetcher(async () => { throw new Error('storage unreachable') })

    await expect(moveConversation(record(), to)).rejects.toMatchObject({ statusCode: 503, extra: { code: 'history_not_restored' } })

    expect(fs.readdirSync(proj).filter((n) => !n.startsWith('.'))).toEqual([SID + MANIFEST_SUFFIX])
    expect(fs.existsSync(path.join(madeUp, encodeProjectPath(to), `${SID}.jsonl`))).toBe(false)
  })

  it('on a host whose older Walnut server answers a failed restore with no path: refused, nothing renamed', async () => {
    const remote = { claudeSessionId: SID, cwd: '/made-up/old', host: 'made-up-box', taskId: 'task-1' } as unknown as SessionRecord
    Object.assign(host, { restore: null, plainThere: false, renamed: [] })
    await expect(moveConversation(remote, '/made-up/new')).rejects.toMatchObject({ statusCode: 503, extra: { code: 'history_not_restored' } })
    expect(host.renamed).toEqual([])

    // No path is also the answer for a conversation that was never archived: its plain file is there, and it moves.
    Object.assign(host, { restore: null, plainThere: true, renamed: [] })
    expect(await moveConversation(remote, '/made-up/new')).toBe('moved')
    expect(host.renamed.map((r) => r[0])).toEqual([HOST_FOUND])
  })
})
