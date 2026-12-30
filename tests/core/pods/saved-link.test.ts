/**
 * The copy of a pod that is gone, asked like its host (src/core/pods/saved-link.ts): what is given,
 * what is refused, and that every read of the file reader takes it (the routes: tests/e2e/
 * pod-gone-saved-copy-e2e.test.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'
import { createMockConstants } from '../../helpers/mock-constants.js'

const config = vi.hoisted(() => ({ hosts: {} as Record<string, unknown> }))
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-saved-link'))
vi.mock('../../../src/core/config-manager.js', async (orig) => ({ ...await orig<object>(), getConfig: async () => config }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { DaemonFileReader } from '../../../src/core/daemon-file-reader.js'
import { savedLink, type ReadLink } from '../../../src/core/pods/saved-link.js'
import { savedRoot } from '../../../src/core/pods/saved.js'

const POD = 'pod-demo-1'
const HOME = '/home/demo'
const SID = 'aaaaaaaa-0000-4000-8000-000000000001'
const PROJECT = '.claude/projects/-home-demo-work'
let link: ReadLink

beforeAll(async () => {
  const files: Array<{ path: string; bytes: number; sha256: string }> = []
  const put = async (rel: string, data: string | Buffer, listed = true) => {
    const file = path.join(savedRoot(POD), 'home', rel)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, data)
    if (listed) files.push({ path: rel, bytes: data.length, sha256: '0'.repeat(64) })
  }
  await put(`${PROJECT}/${SID}.jsonl`, 'the talk\n')
  await put(`${PROJECT}/${SID}/subagents/agent-a.jsonl`, 'the helper\n')
  await put(`${PROJECT}/${SID}/subagents/agent-b.jsonl`, 'left over\n', false)
  await put('out/report.md', 'the report\n')
  await put('out/packed.txt.gz', zlib.gzipSync('packed'))
  await put('out/left-over.txt', 'left over\n', false)
  await fs.writeFile(path.join(savedRoot(POD), 'manifest.json'), JSON.stringify({ version: 1, pod: POD, task: 'demo-1', home: HOME, at: '2030-05-01T00:00:00.000Z', files }))
  link = (await savedLink(POD))!
})
afterAll(() => fs.rm(WALNUT_HOME, { recursive: true, force: true }))

const ask = (cmd: string, p: string, more: Record<string, unknown> = {}) => link.send(cmd, { path: p, encoding: 'utf-8', ...more })

describe('what the copy gives', () => {
  it('a listed file, by its path on the pod and from ~', async () => {
    for (const p of [`${HOME}/out/report.md`, '~/out/report.md', `${HOME}/work/../out/report.md`]) expect(await ask('fs.read', p), p).toMatchObject({ ok: true, data: 'the report\n' })
    expect(await ask('fs.stat', '~/out/report.md')).toMatchObject({ ok: true, exists: true, size: 11 })
  })

  it('a folder\'s listed files only, and paths as the pod had them', async () => {
    expect(await ask('fs.ls', '~/out')).toMatchObject({ resolvedPath: `${HOME}/out` })
    expect(((await ask('fs.ls', '~/out')).entries as Array<{ name: string }>).map((e) => e.name).sort()).toEqual(['packed.txt.gz', 'report.md'])
    expect((await link.send('fs.find', { name: `${SID}.jsonl` })).files).toEqual([`${HOME}/${PROJECT}/${SID}.jsonl`])
    expect((await link.send('fs.find', { path: '~/out', name: 'left-over.txt' })).files).toEqual([])
  })

  it('nothing it does not list, nothing outside the pod\'s home, no folder as a file, and no word of where it is kept', async () => {
    for (const p of ['~/out/left-over.txt', '~/../manifest.json', `${HOME}/../../etc/hostname`, '/etc/hostname', 'out/report.md', `${HOME}-2/out/report.md`, '', '~/out', path.join(savedRoot(POD), 'home/out/report.md')]) {
      for (const cmd of ['fs.read', 'fs.readRange', 'fs.stat']) expect((await ask(cmd, p)).ok, `${cmd} ${p}`).toBe(false)
    }
    expect((await ask('fs.ls', '/etc')).ok).toBe(false)
    expect(String((await ask('fs.read', '~/out/left-over.txt')).error)).toContain(`was not kept when ${POD} was deleted`)
    // Conversations are kept whole: one not listed was not there.
    expect(await ask('fs.stat', `~/${PROJECT}/${SID}/subagents/agent-b.jsonl`)).toEqual({ ok: true, exists: false })
  })

  it('no command but a read', async () => {
    for (const cmd of ['fs.write', 'fs.rename', 'fs.delete', 'exec', 'git.diff']) expect((await ask(cmd, '~/out/report.md')).ok, cmd).toBe(false)
    expect(await fs.readFile(path.join(savedRoot(POD), 'home/out/report.md'), 'utf8')).toBe('the report\n')
  })
})

/** Every read of a file: what it finds in the copy. */
const READS: Record<string, (r: DaemonFileReader) => Promise<unknown>> = {
  readFile: (r) => r.readFile('~/out/report.md'),
  readFileBytes: async (r) => String(await r.readFileBytes('~/out/report.md', 100)),
  readFileRange: async (r) => (await r.readFileRange('~/out/report.md', 0))?.content,
  readFileRangeBuffer: async (r) => String((await r.readFileRangeBuffer('~/out/report.md', 0))?.buf),
  readRangeBytes: async (r) => String((await r.readRangeBytes('~/out/report.md', 0, 100))?.buf),
  stat: async (r) => (await r.stat('~/out/report.md'))?.size === 11 && 'the report\n',
  listDir: async (r) => (await r.listDir('~/out')).includes('report.md') && 'the report\n',
  listDirStrict: async (r) => (await r.listDirStrict('~/out')).includes('report.md') && 'the report\n',
  listDirDetailed: async (r) => (await r.listDirDetailed('~/out')).some((e) => e.name === 'report.md' && e.size === 11) && 'the report\n',
  findSessionPath: async (r) => await r.findSessionPath(SID) === `${HOME}/${PROJECT}/${SID}.jsonl` && 'the report\n',
  findSession: async (r) => (await r.findSession(SID))?.content === 'the talk\n' && 'the report\n',
  batchReadSubagents: async (r) => [...(await r.batchReadSubagents(`~/${PROJECT}/${SID}/subagents`)).values()].join() === 'the helper\n' && 'the report\n',
}
/** What asks a host that is there: writes, git, its usage figures, and a resume's proof of a conversation. */
const HOST_ONLY = [
  'writeFile', 'writeFileAtomic', 'ensureGitExcluded', 'renamePath', 'removePath', 'copyPath', 'ensureDir', 'mkdirExclusive', 'createEmptyFile', 'createFile',
  'gitFileLog', 'gitFileShow', 'readCostState', 'readSessionCost', 'readCodexOutside', 'ownSessionPath', 'probeSessionPath', 'streamHeldConversation',
]

describe('the file reader of a pod that is gone', () => {
  it('reads the copy with every read it has', async () => {
    for (const [name, read] of Object.entries(READS)) expect(await read(new DaemonFileReader(POD)), name).toBe('the report\n')
  })

  it('has no public method that is in neither list: a new read must open the copy too', async () => {
    const source = await fs.readFile(new URL('../../../src/core/daemon-file-reader.ts', import.meta.url), 'utf8')
    const hidden = [...source.matchAll(/^\s+private\s+(?:async\s+)?(\w+)/gm)].map((m) => m[1])
    const open = Object.getOwnPropertyNames(DaemonFileReader.prototype).filter((n) => n !== 'constructor' && !hidden.includes(n))
    expect(open.sort()).toEqual([...Object.keys(READS), ...HOST_ONLY].sort())
  })

  it('says a conversation it lacks was not kept, and asks the host while the pod has its row', async () => {
    await expect(new DaemonFileReader(POD).findSessionPath('aaaaaaaa-0000-4000-8000-000000000002')).rejects.toThrow('not in what was kept')
    config.hosts = { [POD]: { hostname: 'demo.invalid', enabled: false } }
    try {
      expect(await savedLink(POD)).toBeNull()
      await expect(new DaemonFileReader(POD).readFile('~/out/report.md')).rejects.toThrow('turned off')
    } finally { config.hosts = {} }
    await expect(new DaemonFileReader('pod-demo-2').readFile('~/out/report.md')).rejects.toThrow('Unknown host')
  })
})
