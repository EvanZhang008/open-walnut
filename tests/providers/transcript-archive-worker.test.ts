/**
 * An archive pass whose files are read, compressed and checked in a lowest-priority child
 * (transcript-archive-worker.ts): the same archive as in one process, and a child that dies or
 * never starts costs no session a byte.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MANIFEST_SUFFIX, archiveTranscripts } from '../../src/providers/transcript-archive.js'
import { createArchiveWorker, type ArchiveWorker, type ArchiveWorkerStart } from '../../src/providers/transcript-archive-worker.js'
import { spawn as offThreadSpawn } from '../../src/lib/spawn-off-thread.js'
import { restorePlain } from '../helpers/restore-archived.js'

const DAY = 86_400_000
// Files made by a test have a ctime of now, so the pass runs "100 days from now".
const OLD = { olderThanMs: 60 * DAY, now: Date.now() + 100 * DAY }
const FILE = fileURLToPath(new URL('../../src/providers/transcript-archive-worker.ts', import.meta.url))
const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: os.homedir() }
const real = (): ArchiveWorkerStart => ({ command: process.execPath, args: ['-e', `require(${JSON.stringify(FILE)}).runArchiveWorker().then(() => process.exit(0))`], env })
const sh = (script: string) => (): ArchiveWorkerStart => ({ command: '/bin/sh', args: ['-c', script], env })
/** Says it is ready, then dies at the first file it is given. */
const dying = sh(`echo '{"ready":true}'; read line; exit 3`)

let root: string
let proj: string
let worker: ArchiveWorker | null = null
let fallbacks: string[] = []
/** What the server's disk-write ledger heard. */
let noted: Array<[string, number]> = []
const make = (start: () => ArchiveWorkerStart) => (worker = createArchiveWorker(start, spawn, { onFallback: (why) => fallbacks.push(why), noteWrite: (file, bytes) => noted.push([file, bytes]) }))
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-worker-'))
  proj = path.join(root, 'projects', '-Users-someone-repo')
  fs.mkdirSync(proj, { recursive: true })
  fallbacks = []
  noted = []
})
afterEach(() => { worker?.close(); worker = null; fs.rmSync(root, { recursive: true, force: true }) })

function makeSession(sid: string): string {
  const body = Array.from({ length: 400 }, (_, i) => JSON.stringify({ uuid: `${sid}-${i}`, text: 'x'.repeat(200) }) + '\n').join('')
  const p = path.join(proj, `${sid}.jsonl`)
  fs.writeFileSync(p, body)
  fs.utimesSync(p, Date.now() / 1000, Date.now() / 1000)
  return body
}
const pass = (ops: ArchiveWorker) => archiveTranscripts([path.join(root, 'projects')], { ...OLD, ops })
const names = () => fs.readdirSync(proj).sort()

describe('an archive pass through its low-priority helper', () => {
  it('compresses, checks and finalizes in one child at the lowest priority, which ends with the pass', async () => {
    const body = makeSession('s1'); makeSession('s2')
    const ops = make(real)
    expect(await pass(ops)).toMatchObject({ sessions: 2, failed: 0 })
    const pid = ops.pid!
    expect(os.getPriority(pid)).toBe(19)
    expect(await pass(ops)).toMatchObject({ finalized: 2, failed: 0, conflicts: 0 })
    expect(ops.pid).toBe(pid)
    expect(names()).toEqual(['s1', 's2'].flatMap((s) => [`${s}.jsonl.gz`, `${s}${MANIFEST_SUFFIX}`]).sort())
    expect(fallbacks).toEqual([])
    ops.close()
    await expect.poll(() => ops.pid, { timeout: 10_000 }).toBeNull()
    await restorePlain(path.join(proj, 's1.jsonl'))
    expect(fs.readFileSync(path.join(proj, 's1.jsonl'), 'utf8')).toBe(body)
  })

  it('a child started off the loop, as inside a server, does the same', async () => {
    makeSession('s1')
    worker = createArchiveWorker(real, offThreadSpawn as unknown as typeof spawn, { onFallback: (why) => fallbacks.push(why) })
    expect(await pass(worker)).toMatchObject({ sessions: 1, failed: 0 })
    expect(await pass(worker)).toMatchObject({ finalized: 1, failed: 0, conflicts: 0 })
    expect(os.getPriority(worker.pid!)).toBe(19)
    expect(fallbacks).toEqual([])
    worker.close()
    await expect.poll(() => worker!.pid, { timeout: 10_000 }).toBeNull()
  })

  it('names every byte it writes in the ledger, in the child and in this process alike', async () => {
    makeSession('s1')
    const size = () => fs.statSync(path.join(proj, 's1.jsonl.gz')).size
    await pass(make(real))
    expect(noted).toEqual([[expect.stringContaining('walnut-tmp-'), size()]])
    await restorePlain(path.join(proj, 's1.jsonl'))
    worker!.close()
    await pass(make(sh('exit 1')))
    expect(noted).toHaveLength(2)
    expect(noted[1]![1]).toBe(size())
  })

  it('a child that dies during a file leaves the session plain and whole', async () => {
    const body = makeSession('s1')
    expect(await pass(make(dying))).toMatchObject({ sessions: 0, failed: 1, errors: [expect.stringContaining('helper process ended')] })
    expect(names()).toEqual(['s1.jsonl'])
    expect(fs.readFileSync(path.join(proj, 's1.jsonl'), 'utf8')).toBe(body)
  })

  it('a child that dies during the check before the originals go keeps them: no mismatch is read into it', async () => {
    makeSession('s1')
    await pass(make(real))
    const before = names()
    expect(before.some((n) => n.endsWith('.walnut-orig'))).toBe(true)
    worker!.close()
    expect(await pass(make(dying))).toMatchObject({ finalized: 0, conflicts: 0, failed: 1 })
    expect(names()).toEqual(before)
  })

  it('a child that dies while it decompresses the archive for that check keeps them too', async () => {
    makeSession('s1')
    await pass(make(real))
    const before = names()
    worker!.close()
    const p = path.join(proj, 's1.jsonl.walnut-orig')
    const sha256 = createHash('sha256').update(fs.readFileSync(p)).digest('hex')
    const answers = sh(`echo '{"ready":true}'; read line; echo '{"id":1,"ok":{"sha256":"${sha256}","size":${fs.statSync(p).size}}}'; read line; exit 3`)
    expect(await pass(make(answers))).toMatchObject({ finalized: 0, conflicts: 0, failed: 1 })
    expect(names()).toEqual(before)
  })

  it('a child that dies halfway through its temp file leaves none', async () => {
    makeSession('s1')
    const half = sh(`echo '{"ready":true}'; read line; tmp=$(echo "$line" | sed 's/.*,"\\([^"]*\\)"\\]}$/\\1/'); echo part > "$tmp"; ls "$tmp" > ${JSON.stringify(path.join(root, 'wrote'))}; exit 3`)
    expect(await pass(make(half))).toMatchObject({ sessions: 0, failed: 1 })
    expect(fs.readFileSync(path.join(root, 'wrote'), 'utf8')).toContain('walnut-tmp-')
    expect(names()).toEqual(['s1.jsonl'])
  })

  it('a child that goes silent is ended, and the session stays plain', async () => {
    makeSession('s1')
    const ops = (worker = createArchiveWorker(sh(`echo '{"ready":true}'; read line; exec sleep 600`), spawn, { onFallback: (why) => fallbacks.push(why), silentMaxMs: 300 }))
    expect(await pass(ops)).toMatchObject({ sessions: 0, failed: 1, errors: [expect.stringContaining('said nothing')] })
    expect(names()).toEqual(['s1.jsonl'])
    expect(ops.pid).toBeNull()
  })

  it('a line that is no answer is passed over, and a start without pipes is a failed start, never an answer about the bytes', async () => {
    makeSession('s1')
    await pass(make(real))
    worker!.close()
    const noPipes = (() => Object.assign(new EventEmitter(), { stdin: undefined, stdout: undefined, pid: undefined, kill: () => false })) as unknown as typeof spawn
    worker = createArchiveWorker(real, noPipes, { onFallback: (why) => fallbacks.push(why) })
    expect(await pass(worker)).toMatchObject({ finalized: 1, conflicts: 0, failed: 0 })
    expect(fallbacks).toEqual(['started without its pipes'])
    makeSession('s2')
    const odd = sh(`echo null; echo 7; echo '{"ready":true}'; echo null; echo '"x"'; read line; echo null; exit 3`)
    expect(await pass(make(odd))).toMatchObject({ sessions: 0, failed: 1 })
  })

  it('the child ends when its caller is gone', async () => {
    const { command, args } = real()
    const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'ignore'] })
    await once(child.stdout, 'data')
    child.stdin.destroy()
    const [code] = await once(child, 'exit')
    expect(code).toBe(0)
  })

  it('a child that keeps dying hands the rest of the pass to this process', async () => {
    for (const s of ['s1', 's2', 's3', 's4', 's5']) makeSession(s)
    const r = await pass(make(dying))
    expect(r).toMatchObject({ failed: 3, sessions: 2 })
    expect(fallbacks).toHaveLength(1)
  })

  it.each([['a program that knows no such argument', sh('exit 1')], ['a program that is not there', () => ({ command: '/no/such/program', args: [], env })]])(
    '%s: the pass runs in this process', async (_what, start) => {
      makeSession('s1'); makeSession('s2')
      expect(await pass(make(start as () => ArchiveWorkerStart))).toMatchObject({ sessions: 2, failed: 0 })
      expect(fallbacks).toHaveLength(1)
    })
})
