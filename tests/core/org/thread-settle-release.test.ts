/**
 * A thread Walnut closed as settled (src/core/org/thread-settle.ts) keeps its reason in an optional
 * field of its close (`closed.settled`). Back and forth with the last release: its own reader (git
 * show of the newest release tag's threads-model.ts) reads the new file with that thread closed as
 * an ordinary close and the field kept, and the new reader reads a close the release wrote as before.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { emptyThreads, fileMessage, normalizeThreads, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { settleFile } from '../../../src/core/org/thread-settle.js'

const TASK = 'orchard-settle-release'
const T0 = Date.parse('2026-11-30T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ROOT = path.resolve(__dirname, '../../..')
const SID = 'sess-orchard-1'

/** He asks about the pear tree, reads the chat reply and says so, then asks about the gate: the first one settles. */
function settled(): { file: ThreadsFile; id: string } {
  const one = fileMessage(emptyThreads(TASK), { text: 'When should the pear tree be pruned?', via: 'chat', sid: SID, at: at(0) })
  const t: OrgThread = { ...one.thread, state: 'answered', known: { through: one.thread.messages[0].id, by: 'agent', at: at(11) }, messages: [{ ...one.thread.messages[0], readAt: at(10), answer: { text: 'Late winter, before the buds open.', at: at(1), sid: SID } }] }
  const two = fileMessage({ ...one.file, threads: [t] }, { text: 'Is the gate latch fixed?', via: 'chat', sid: SID, at: at(10) })
  const r = settleFile(two.file, { now: T0 + 20 * 60_000, except: new Set([two.thread.id]) })
  expect(r.closed).toEqual([t.id])
  return { file: r.file, id: t.id }
}

function releaseReader(): string | null {
  let tags: string[] = []
  try { tags = execFileSync('git', ['tag', '--list', 'v*', '--sort=-v:refname'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean) } catch { return null }
  let src = ''
  try { src = tags[0] ? execFileSync('git', ['show', `${tags[0]}:src/core/org/threads-model.ts`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) : '' } catch { return null }
  // A release that already knows the field proves nothing here.
  if (!src || src.includes('settled?:')) return null
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-release-reader-'))
  const org = path.join(ROOT, 'src/core/org/')
  const core = path.join(ROOT, 'src/core/')
  const file = path.join(dir, 'threads-model.ts')
  fs.writeFileSync(file, src.replace(/from '\.\/([^']+)'/g, (_m, p: string) => `from '${org}${p}'`).replace(/from '\.\.\/([^']+)'/g, (_m, p: string) => `from '${core}${p}'`))
  return file
}

describe('a settled close, back and forth with the last release', () => {
  const reader = releaseReader()

  it('reads back from disk with its reason', () => {
    const { file, id } = settled()
    const back = normalizeThreads(JSON.parse(JSON.stringify(file)), TASK).threads.find((t) => t.id === id)!
    expect(back.closed).toMatchObject({ how: 'acked', by: 'agent', settled: 'chat' })
  })

  it.skipIf(!reader)('the release reads it closed, an ordinary close of a kind it knows, the reason kept', async () => {
    const old = await import(reader!) as { normalizeThreads: (raw: unknown, taskId: string) => ThreadsFile; updateThread: typeof updateThread }
    const { file, id } = settled()
    const read = old.normalizeThreads(JSON.parse(JSON.stringify(file)), TASK)
    const t = read.threads.find((x) => x.id === id)!
    expect(t.closed).toMatchObject({ how: 'acked', by: 'agent', settled: 'chat' })
    // A later write of the release keeps the field, and the thread stays closed.
    const w = old.updateThread(read, id, { title: 'Pear tree pruning' }, `task:${TASK}`, at(30))
    expect(w.thread.closed).toMatchObject({ how: 'acked', settled: 'chat' })
  })

  it.skipIf(!reader)('the new reader reads a close the release wrote as before', async () => {
    const old = await import(reader!) as { fileMessage: typeof fileMessage; updateThread: typeof updateThread }
    const one = old.fileMessage(emptyThreads(TASK), { text: 'Water the seedlings today?', via: 'chat', at: at(0) })
    const theirs = old.updateThread(one.file, one.thread.id, { close: 'acked' }, 'human', at(5)).file
    const ours = normalizeThreads(JSON.parse(JSON.stringify(theirs)), TASK)
    expect(ours.threads[0].closed).toEqual({ how: 'acked', at: at(5), by: 'human' })
  })
})
