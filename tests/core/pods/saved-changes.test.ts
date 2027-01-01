/**
 * The Changes page of a pod that is gone (src/core/pods/saved-changes.ts): kept with its text while the
 * pod answers, and read from there once it is gone, instead of computed again from a checkout that is not there.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

const w = vi.hoisted(() => ({ hosts: {} as Record<string, object>, conn: null as null | { send: (cmd: string, p: Record<string, unknown>) => Promise<unknown> }, asked: [] as string[] }))
vi.mock('../../../src/constants.js', () => createMockConstants())
vi.mock('../../../src/core/config-manager.js', async (orig) => ({ ...await orig<object>(), getConfig: async () => ({ hosts: w.hosts }) }))
vi.mock('../../../src/core/daemon-capable-connection.js', async (orig) => ({ ...await orig<object>(), connectedDaemonWith: async () => w.conn }))
// What the list falls back to when the pod's own Walnut server does not answer: nothing dials from here.
vi.mock('../../../src/core/daemon-file-reader.js', async (orig) => {
  const real = await orig<Record<string, unknown>>()
  return { ...real, DaemonFileReader: class { constructor() { throw new Error('the pod does not answer') } } }
})
vi.mock('../../../src/core/session-tracker.js', async (orig) => ({ ...await orig<object>(), getSessionByClaudeId: async (id: string) => ({ claudeSessionId: id, cwd: '/home/w/demo', host: POD }) }))

const POD = 'pod-demo-1'
const SID = '11111111-2222-4333-8444-555555555555'
const { saveChanges, savedChanges } = await import('../../../src/core/pods/saved-changes.js')
const { savedRoot } = await import('../../../src/core/pods/saved.js')
const { _resetChangesCacheForTesting, computeSessionChanges, computeSessionChangesSwr } = await import('../../../src/core/session-changes.js')
const { getSessionFileChange } = await import('../../../src/core/sessions/session-lifecycle.js')

const row = (name: string) => ({ filePath: `/home/w/demo/${name}`, relPath: name, before: '', after: '', status: 'modified', ops: 1, partial: false, additions: 1, deletions: 1 })
let text: Record<string, [string, string]>

beforeEach(async () => {
  _resetChangesCacheForTesting()
  await fsp.rm(savedRoot(POD), { recursive: true, force: true })
  w.hosts = { [POD]: {} }; w.asked = []
  text = { 'a.txt': ['one\n', 'two\n'], 'b.txt': ['', 'new\n'] }
  w.conn = { send: async (cmd, p) => {
    w.asked.push(cmd)
    if (cmd === 'changes.compute') return { ok: true, found: true, mtimeMs: 1, jsonlPath: '/x.jsonl', result: { sessionId: SID, fileCount: 2, anyPartial: false, groups: [{ repoRoot: '/home/w/demo', label: 'demo', kind: 'cwd', files: [row('a.txt'), row('b.txt')] }] } }
    const [before, after] = text[path.basename(String(p.path))]
    return { ok: true, found: true, repoRoot: '/home/w/demo', file: { ...row(path.basename(String(p.path))), before, after } }
  } }
})
const gone = () => { w.hosts = {}; w.conn = null; _resetChangesCacheForTesting() }

describe('the Changes page of a deleted pod', () => {
  it('lists its files and shows each diff as before the delete, without asking anything of the pod', async () => {
    await saveChanges(POD, [SID]); gone(); w.asked = []
    const list = await computeSessionChangesSwr(SID, '/home/w/demo', POD)
    expect(list).toMatchObject({ fileCount: 2, anyPartial: false }); expect(list.stale).toBeUndefined()
    expect(list.groups[0].files.map((f) => [f.relPath, f.before, f.after])).toEqual([['a.txt', 'one\n', 'two\n'], ['b.txt', '', 'new\n']])
    expect((await computeSessionChanges(SID, '/home/w/demo', POD)).groups[0].files[0].after).toBe('two\n')
    expect(await getSessionFileChange(SID, '/home/w/demo/a.txt')).toMatchObject({ file: { before: 'one\n', after: 'two\n' } })
    expect(w.asked).toEqual([])
  })
  it('a pod that is still a host is read itself: it may have gone on since', async () => {
    await saveChanges(POD, [SID])
    expect(await savedChanges(POD, SID)).toBeNull()
    expect(await savedChanges('devbox', SID)).toBeNull()
  })
  it('a file too large to keep is listed, and says its text is not all there', async () => {
    text['a.txt'] = ['', 'x'.repeat(5 * 1024 * 1024)]
    await saveChanges(POD, [SID]); gone()
    const [a, b] = (await savedChanges(POD, SID))!.groups[0].files
    expect(a).toMatchObject({ after: '', partial: true }); expect(b).toMatchObject({ after: 'new\n', partial: false })
  })
  it('a second delete, from a new checkout without the old text, keeps the diffs of the first', async () => {
    await saveChanges(POD, [SID]); text = { 'a.txt': ['two\n', 'two\n'], 'b.txt': ['new\n', 'newer\n'] }
    await saveChanges(POD, [SID]); gone()
    expect((await savedChanges(POD, SID))!.groups[0].files.map((f) => [f.before, f.after])).toEqual([['one\n', 'two\n'], ['new\n', 'newer\n']])
  })
  it('out of time, the list is kept and says what is missing', async () => {
    await saveChanges(POD, [SID], 0); gone()
    expect((await savedChanges(POD, SID))!.groups[0].files.map((f) => f.partial)).toEqual([true, true])
  })
  it('a pod that does not answer stops nothing', async () => {
    w.conn = { send: async () => { throw new Error('the link was lost') } }
    await expect(saveChanges(POD, [SID, '../x'])).resolves.toBeUndefined()
  })
})
