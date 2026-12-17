/**
 * No read brings an archived session back to disk (src/providers/transcript-read-through.ts).
 * 2026-12-14: the file commands restored before they answered, and one reader that walked
 * every session brought 664 of them back plain in a morning, 7.6 GB written.
 *
 * Each of the process manager's file commands (fs.stat, fs.read, fs.readRange, fs.readBounded,
 * fs.ls, fs.find) answers for an archived session what it answered while the session was
 * plain, byte for byte, both when its `.gz` files are here and when only remote storage holds
 * them, and leaves the folder exactly as it was: no plain file, the archive still there, no
 * restore logged. The readers that run on the host and open the transcript themselves (the
 * changes parse, the rewind probe) answer the same too. A start still restores.
 *
 * Every session here is made up, in a temp folder: no real transcript is read.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDaemonFsRead } from '../../src/providers/daemon-fs-read.js'
import { MANIFEST_SUFFIX, archiveTranscripts, restoreForStart, setArchiveInfo, type Manifest } from '../../src/providers/transcript-archive.js'
import { RemoteReadUnsupportedError, openForRead, readThrough, readdirPlain, resetReadThrough, setRemotePartBytes, setRemoteReader, statForRead, streamForRead } from '../../src/providers/transcript-read-through.js'
import { readRemoteArchiveFile, type FetchStore } from '../../src/providers/transcript-offload.js'
import { recentRemoteFailure, resetRemoteFailures } from '../../src/providers/transcript-remote-retry.js'
import { computeHostLocalChanges, encodeProjectPathCore, resolveJsonlPathHostLocal } from '../../src/providers/session-changes-core.js'
import { probeTranscriptRewindHostLocal } from '../../src/providers/transcript-rewind-core.js'

const DAY = 86_400_000
const OLD = { olderThanMs: 60 * DAY, now: Date.now() + 100 * DAY }
const SID = 's-arch'

let root = ''
let claudeHome = ''
/** The made-up transcripts folder of this test's temp home. */
let madeUp = ''
let repo = ''
let proj = ''
let restores: Array<Record<string, unknown>> = []
let run: (name: string, cmd: Record<string, unknown>) => Promise<Record<string, unknown>>

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-read-through-')))
  claudeHome = path.join(root, 'claude')
  madeUp = path.join(claudeHome, 'projects')
  repo = path.join(root, 'repo')
  proj = path.join(madeUp, encodeProjectPathCore(repo))
  fs.mkdirSync(proj, { recursive: true })
  fs.mkdirSync(repo)
  restores = []
  setArchiveInfo((msg, fields) => restores.push({ msg, ...fields }))
  const cmds = createDaemonFsRead({ HOME_DIR: root, CLAUDE_CONFIG_HOME: claudeHome, CLAUDE_PROJECTS_DIRS: [madeUp], childUse: {} as never })
  run = async (name, cmd) => {
    const a = await (cmds.answers[name] as unknown as (c: Record<string, unknown>, from: null) => Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }>)(cmd, null)
    return a.ok ? { ok: true, ...a.data } : { ok: false, error: a.error }
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  setArchiveInfo(() => {})
  setRemoteReader(null)
  resetReadThrough()
  resetRemoteFailures()
  fs.rmSync(root, { recursive: true, force: true })
})

const filler = (i: number) => JSON.stringify({ type: 'assistant', uuid: `u-${i}`, parentUuid: i ? `u-${i - 1}` : null, cwd: repo, message: { content: `reply ${i} é中 ${'x'.repeat(40)}${(i * 2654435761 % 1e9).toString(36).repeat(12)}` } }) + '\n'
const toolLine = (name: string, input: Record<string, unknown>) => JSON.stringify({ type: 'assistant', cwd: repo, message: { content: [{ type: 'tool_use', name, input }] } }) + '\n'

/** A made-up session of about 700 KB with a subagent file, a tool result and a file too small to archive. */
function makeSession(sid = SID): { main: string; agent: string; tool: string } {
  const main = Array.from({ length: 1500 }, (_, i) => filler(i)).join('')
    + toolLine('Edit', { file_path: path.join(repo, 'a.ts'), old_string: 'a = 1', new_string: 'a = 2' })
    + Array.from({ length: 1500 }, (_, i) => filler(i + 1500)).join('')
  const agent = Array.from({ length: 80 }, (_, i) => filler(i + 9000)).join('')
    + toolLine('Edit', { file_path: path.join(repo, 'b.ts'), old_string: 'b = 1', new_string: 'b = 2' })
  const tool = 'tool output é中 '.repeat(3000)
  const old = (Date.now() - 5 * DAY) / 1000
  const put = (rel: string, body: string) => {
    const p = path.join(proj, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, body)
    fs.utimesSync(p, old, old)
  }
  put(`${sid}.jsonl`, main)
  put(`${sid}/subagents/agent-a1.jsonl`, agent)
  put(`${sid}/tool-results/r1.txt`, tool)
  put(`${sid}/tool-results/tiny.txt`, 'small')
  return { main, agent, tool }
}

/** Both steps of the archive: compress and set aside, then remove the originals. */
async function archive(): Promise<void> {
  const first = await archiveTranscripts([madeUp], OLD)
  expect(first.failed).toBe(0)
  const second = await archiveTranscripts([madeUp], OLD)
  expect(second.finalized).toBe(first.sessions)
}

const manifestOf = (sid = SID): Manifest => JSON.parse(fs.readFileSync(path.join(proj, sid + MANIFEST_SUFFIX), 'utf8'))

/** Every file and folder of the made-up home with its size and mtime: what a read must leave as it was. */
function snapshot(dir = madeUp, out: string[] = []): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
  entries.forEach((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { out.push(path.relative(madeUp, p) + '/'); snapshot(p, out) }
    else { const s = fs.statSync(p); out.push(`${path.relative(madeUp, p)} ${s.size} ${s.mtimeMs}`) }
  })
  return out
}

const names = (ls: Record<string, unknown>) =>
  (ls.entries as Array<{ name: string; type: string; size?: number; mtimeMs?: number }>).map((e) => `${e.name} ${e.type} ${e.size ?? '-'} ${e.mtimeMs ?? '-'}`).sort()

/** What every file command answers about the session, in one comparable value. */
async function answers(sid = SID): Promise<Record<string, unknown>> {
  const main = path.join(proj, `${sid}.jsonl`)
  const agent = path.join(proj, sid, 'subagents', 'agent-a1.jsonl')
  const tool = path.join(proj, sid, 'tool-results', 'r1.txt')
  const stat = async (p: string) => { const s = await run('fs.stat', { path: p }); return { ok: s.ok, exists: s.exists, size: s.size, mtimeMs: s.mtimeMs } }
  const range = async (p: string, start: number, length: number, gz = false) => {
    const r = await run('fs.readRange', { path: p, start, length, ...(gz ? { gz: true } : {}) })
    const data = r.dataGz ? gunzipSync(Buffer.from(r.dataGz as string, 'base64')).toString('base64') : r.data
    return { ok: r.ok, error: r.error, data, bytesRead: r.bytesRead, fileSize: r.fileSize, eof: r.eof }
  }
  const size = Number((await stat(main)).size)
  // A reader's walk of the whole file, 64 KB at a time, put back together.
  const walked: Buffer[] = []
  let at = 0
  let more = true
  while (more) {
    const r = await run('fs.readRange', { path: main, start: at, length: 64 * 1024 })
    more = r.ok === true && Number(r.bytesRead) > 0 && r.eof !== true
    if (r.ok && r.bytesRead) { walked.push(Buffer.from(r.data as string, 'base64')); at += Number(r.bytesRead) }
  }
  const bounded = await run('fs.readBounded', { path: tool })
  const first = await run('fs.readBounded', { path: main, range: true, offset: 0, length: 1000 })
  const next = await run('fs.readBounded', { path: main, range: true, offset: 1000, length: 5000, expectedVersion: first.version })
  const stale = await run('fs.readBounded', { path: main, range: true, offset: 0, length: 10, expectedVersion: 'another-version' })
  return {
    stat: [await stat(main), await stat(agent), await stat(tool), await stat(path.join(proj, sid, 'tool-results', 'tiny.txt')), await stat(path.join(proj, 'no-such.jsonl'))],
    readUtf8: await run('fs.read', { path: main, encoding: 'utf-8' }),
    readBase64: await run('fs.read', { path: agent }),
    ranges: [
      await range(main, 0, 100), await range(main, 70_000, 200_000), await range(main, size - 500, 4096), await range(main, 300_000, 64 * 1024, true),
      // Back before where the last one ended, and past the end.
      await range(main, 10, 50), await range(main, size, 100), await range(main, size + 5, 100), await range(agent, 5, 9000),
    ],
    walked: Buffer.concat(walked).toString('utf8'),
    bounded: { ok: bounded.ok, data: bounded.data, size: bounded.size },
    boundedRange: [
      { ok: first.ok, data: first.data, size: first.size, offset: first.offset, mtimeMs: first.mtimeMs },
      { ok: next.ok, data: next.data, size: next.size, offset: next.offset },
      { ok: stale.ok, error: stale.error },
    ],
    ls: [
      names(await run('fs.ls', { path: proj })), names(await run('fs.ls', { path: proj, detail: true })),
      names(await run('fs.ls', { path: path.join(proj, sid) })),
      names(await run('fs.ls', { path: path.join(proj, sid, 'subagents'), detail: true })),
      names(await run('fs.ls', { path: path.join(proj, sid, 'tool-results'), detail: true })),
    ],
    find: await run('fs.find', { path: madeUp, name: `${sid}.jsonl`, maxDepth: 3 }).then((f) => f.files),
  }
}

/** Remote storage, made up: the session's `.gz` files go into a map and leave the folder, as an offload does. */
function offloadByHand(sid = SID) {
  const objects = new Map<string, Buffer>()
  const asked: string[] = []
  const state = { down: false, downFor: '' }
  const m = manifestOf(sid)
  const files = m.files.map((f) => {
    const gz = path.join(proj, f.rel + '.gz')
    const data = fs.readFileSync(gz)
    const key = `made-up/${f.rel}.gz`
    objects.set(key, data)
    fs.rmSync(gz)
    return { rel: f.rel, key, gzSize: data.length, gzSha256: createHash('sha256').update(data).digest('hex'), md5: 'unused' }
  })
  fs.writeFileSync(path.join(proj, sid + MANIFEST_SUFFIX), JSON.stringify({ ...m, remote: { bucket: 'made-up', uploadedAt: 1, offloadedAt: 2, files } }))
  const store: FetchStore = {
    get: async () => { throw new Error('a read never downloads to disk') },
    getBytes: async (_remote, key, offset, length) => {
      asked.push(`${key}@${offset}`)
      if (state.down || (state.downFor && key.includes(state.downFor))) throw new Error('storage unreachable')
      return objects.get(key)!.subarray(offset, offset + length)
    },
  }
  setRemoteReader((dir, s, rel, offset, length) => readRemoteArchiveFile(dir, s, rel, store, offset, length))
  return { asked, state, objects, store }
}

describe('a read of an archived session answers from the archive and restores nothing', () => {
  it('local .gz: every file command answers what it answered while the session was plain', async () => {
    const body = makeSession()
    const plain = await answers()
    expect((plain.readUtf8 as { data: string }).data).toBe(body.main)
    expect(plain.walked).toBe(body.main)
    await archive()
    expect(fs.existsSync(path.join(proj, `${SID}.jsonl`))).toBe(false)
    const before = snapshot()

    expect(await answers()).toEqual(plain)

    expect(snapshot()).toEqual(before)
    expect(before.some((l) => l.startsWith(path.join(path.basename(proj), `${SID}.jsonl.gz`)))).toBe(true)
    expect(restores).toEqual([])
  })

  it('only in remote storage: the same answers, read into memory, nothing written', async () => {
    const body = makeSession()
    const plain = await answers()
    await archive()
    const remote = offloadByHand()
    const before = snapshot()
    expect(before.filter((l) => l.includes('.gz'))).toEqual([])

    expect(await answers()).toEqual(plain)

    expect(snapshot()).toEqual(before)
    expect(restores).toEqual([])
    // Each object was asked for once, however many ranges were read of it.
    expect(remote.asked.length).toBeGreaterThan(0)
    expect(remote.asked.slice().sort()).toEqual([...new Set(remote.asked)].sort())

    // A sidecar folder whose files all went to remote storage is no longer on this disk: its file still reads.
    fs.rmSync(path.join(proj, SID, 'subagents'), { recursive: true })
    const agent = await run('fs.readBounded', { path: path.join(proj, SID, 'subagents', 'agent-a1.jsonl') })
    expect(agent).toMatchObject({ ok: true })
    expect(Buffer.from(agent.data as string, (agent.encoding as BufferEncoding) ?? 'utf8').toString('utf8')).toBe(body.agent)
    expect(restores).toEqual([])
  })

  it('an object of any size: it comes part by part, each asked for once, and the same answers come out', async () => {
    makeSession()
    const plain = await answers()
    await archive()
    const remote = offloadByHand()
    // A made-up transcript compresses to far less than one real part: small parts stand in for a large object.
    setRemotePartBytes(16 * 1024)
    const before = snapshot()

    expect(await answers()).toEqual(plain)

    const mainParts = remote.asked.filter((a) => a.startsWith(`made-up/${SID}.jsonl.gz@`))
    expect(mainParts.length).toBeGreaterThan(3)
    expect(mainParts.length).toBe(Math.ceil(remote.objects.get(`made-up/${SID}.jsonl.gz`)!.length / (16 * 1024)))
    expect(remote.asked.slice().sort()).toEqual([...new Set(remote.asked)].sort())
    expect(snapshot()).toEqual(before)
    expect(restores).toEqual([])
  })

  it('an object whose bytes are not what was uploaded fails the read, never answers other bytes as whole', async () => {
    const body = makeSession()
    await archive()
    const remote = offloadByHand()
    setRemotePartBytes(16 * 1024)
    const key = `made-up/${SID}.jsonl.gz`
    const bad = Buffer.from(remote.objects.get(key)!)
    bad[bad.length - 20_000] ^= 0xff
    remote.objects.set(key, bad)
    const read = await run('fs.read', { path: path.join(proj, `${SID}.jsonl`), encoding: 'utf-8' })
    expect(read.ok).toBe(false)
    expect(read.data).not.toBe(body.main)
    expect(read.error).not.toMatch(/ENOENT/)
  })

  it('an object whose hash does not match is remembered: the reads that follow do not download its parts again', async () => {
    makeSession()
    await archive()
    const remote = offloadByHand()
    setRemotePartBytes(16 * 1024)
    // The bytes inflate, and are not what the manifest says was uploaded.
    const m = manifestOf()
    m.remote!.files.find((f) => f.rel === `${SID}.jsonl`)!.gzSha256 = '0'.repeat(64)
    fs.writeFileSync(path.join(proj, SID + MANIFEST_SUFFIX), JSON.stringify(m))
    const main = path.join(proj, `${SID}.jsonl`)
    const first = await run('fs.read', { path: main, encoding: 'utf-8' })
    expect(first.ok).toBe(false)
    expect(first.error).toMatch(/does not match what was uploaded/)
    const asked = remote.asked.length
    expect(asked).toBeGreaterThan(3)
    const again = await run('fs.read', { path: main, encoding: 'utf-8' })
    expect(again.ok).toBe(false)
    expect(again.error).toMatch(/does not match what was uploaded/)
    expect(remote.asked.length).toBe(asked)
    // The read's own memo, by file: a restore's (by session) knows nothing of it.
    expect(recentRemoteFailure(path.join(proj, SID))).toBeNull()
  })

  it('one file that cannot be read stops neither the reads of the others nor a restore', async () => {
    const body = makeSession()
    await archive()
    const remote = offloadByHand()
    remote.state.downFor = 'tool-results'
    const tool = path.join(proj, SID, 'tool-results', 'r1.txt')
    const failed = await run('fs.readBounded', { path: tool })
    expect(failed.ok).toBe(false)
    expect(failed.error).toMatch(/remote storage|storage unreachable/)
    // The transcript and the subagent file still read, and the restore's own memo (by session) knows no failure.
    expect(await run('fs.read', { path: path.join(proj, `${SID}.jsonl`), encoding: 'utf-8' })).toMatchObject({ ok: true, data: body.main })
    expect(await run('fs.read', { path: path.join(proj, SID, 'subagents', 'agent-a1.jsonl'), encoding: 'utf-8' })).toMatchObject({ ok: true, data: body.agent })
    expect(recentRemoteFailure(path.join(proj, SID))).toBeNull()
    // The file that failed is not asked again at once.
    const asked = remote.asked.length
    expect((await run('fs.readBounded', { path: tool })).ok).toBe(false)
    expect(remote.asked.length).toBe(asked)
  })

  it('a server too old to read a part says so, and is asked again by the next read', async () => {
    const body = makeSession()
    await archive()
    const remote = offloadByHand()
    const main = path.join(proj, `${SID}.jsonl`)
    let old = true
    let calls = 0
    setRemoteReader(async (dir, s, rel, offset, length) => {
      calls++
      if (old) throw new RemoteReadUnsupportedError('the server cannot read remote history in parts')
      return readRemoteArchiveFile(dir, s, rel, remote.store, offset, length)
    })
    const first = await run('fs.read', { path: main, encoding: 'utf-8' })
    expect(first.ok).toBe(false)
    expect(first.error).toMatch(/too old to read it from there/)
    expect(first.error).not.toMatch(/ENOENT/)
    expect(recentRemoteFailure(path.join(proj, SID))).toBeNull()
    old = false
    expect(await run('fs.read', { path: main, encoding: 'utf-8' })).toMatchObject({ ok: true, data: body.main })
    expect(calls).toBeGreaterThan(1)
  })

  it('remote storage out of reach: the read fails with its reason, never as a missing file, and is not asked again at once', async () => {
    makeSession()
    await archive()
    const remote = offloadByHand()
    remote.state.down = true
    const main = path.join(proj, `${SID}.jsonl`)

    // What is known from the manifest needs no storage.
    expect(await run('fs.stat', { path: main })).toMatchObject({ ok: true, exists: true, archived: true })
    expect(await run('fs.find', { path: madeUp, name: `${SID}.jsonl` })).toMatchObject({ ok: true, files: [main] })
    const read = await run('fs.read', { path: main, encoding: 'utf-8' })
    expect(read.ok).toBe(false)
    expect(read.error).toMatch(/remote storage/)
    expect(read.error).not.toMatch(/ENOENT/)
    const asked = remote.asked.length
    expect(asked).toBe(1)
    const again = await Promise.all([1, 2, 3, 4, 5].map(() => run('fs.readRange', { path: main, start: 0, length: 100 })))
    expect(again.map((r) => r.ok)).toEqual([false, false, false, false, false])
    expect(again.every((r) => /remote storage|storage unreachable/.test(String(r.error)) && !/ENOENT/.test(String(r.error)))).toBe(true)
    expect(remote.asked.length).toBe(asked)
    expect(restores).toEqual([])
  })

  it('forward ranges of one file continue one stream instead of decompressing from the start each time', async () => {
    const body = makeSession()
    await archive()
    const main = path.join(proj, `${SID}.jsonl`)
    const opened = vi.spyOn(fs, 'createReadStream')
    const total = Buffer.byteLength(body.main)
    const starts = Array.from({ length: Math.ceil(total / (32 * 1024)) }, (_, i) => i * 32 * 1024)
    const got: Buffer[] = []
    await starts.reduce(async (prev, at) => {
      await prev
      const r = await run('fs.readRange', { path: main, start: at, length: 32 * 1024 })
      got.push(Buffer.from(r.data as string, 'base64'))
    }, Promise.resolve())
    expect(Buffer.concat(got).toString('utf8')).toBe(body.main)
    expect(got.length).toBeGreaterThan(10)
    expect(opened.mock.calls.filter((c) => String(c[0]).endsWith('.jsonl.gz')).length).toBe(1)
  })

  it('a restore between a read\'s look and its open: the read answers the plain file, never "missing"', async () => {
    // A session id of its own: a start marks its session opened, and a pass then leaves it plain for a while.
    makeSession('s-raced')
    await archive()
    const main = path.join(proj, 's-raced.jsonl')
    // The look, then a start's restore, then the read: the archive it began on is gone.
    const looked = await readThrough(main)
    expect(looked.archived).toBeTruthy()
    expect(await restoreForStart([madeUp], 's-raced')).toBe(main)
    await expect(looked.archived!.read(0, 10)).rejects.toMatchObject({ code: 'EARCHIVEGONE' })
    await expect(looked.archived!.readAll()).rejects.toMatchObject({ code: 'EARCHIVEGONE' })
    await expect(looked.archived!.stream()).rejects.toMatchObject({ code: 'EARCHIVEGONE' })

  })

  it('the same inside one file command: the restore lands just as the command opens the `.gz`', async () => {
    const body = makeSession()
    await archive()
    const main = path.join(proj, `${SID}.jsonl`)
    const real = fs.createReadStream.bind(fs)
    const opened = vi.spyOn(fs, 'createReadStream')
    opened.mockImplementationOnce(((p: fs.PathLike, o?: unknown) => {
      // What a finished restore leaves, done by hand in the gap: the plain file in place, the archive gone.
      fs.writeFileSync(main, gunzipSync(fs.readFileSync(String(p))))
      fs.rmSync(String(p))
      fs.rmSync(path.join(proj, SID + MANIFEST_SUFFIX))
      return real(p, o as never)
    }) as typeof fs.createReadStream)
    expect(await run('fs.read', { path: main, encoding: 'utf-8' })).toMatchObject({ ok: true, data: body.main })
    expect(opened).toHaveBeenCalled()
  })

  it('the first hour after a pass the original sits aside: a read answers it, with what was written into it since', async () => {
    const body = makeSession()
    expect((await archiveTranscripts([madeUp], OLD)).sessions).toBe(1)
    const aside = path.join(proj, `${SID}.jsonl.walnut-orig`)
    expect(fs.existsSync(aside)).toBe(true)
    fs.appendFileSync(aside, filler(77777))
    const before = snapshot()
    const read = await run('fs.read', { path: path.join(proj, `${SID}.jsonl`), encoding: 'utf-8' })
    expect(read.data).toBe(body.main + filler(77777))
    expect(names(await run('fs.ls', { path: proj }))).toEqual([`${SID} dir - -`, `${SID}.jsonl file - -`])
    // Nothing is at the plain path, and the stat says so: a reader that opens the path itself would find no file.
    expect(await statForRead(path.join(proj, `${SID}.jsonl`))).toMatchObject({ archived: false, direct: false, size: Buffer.byteLength(body.main + filler(77777)) })
    // The rewind probe reads it through (2026-12-15: it took the stat's "not archived" as "a file is there" and failed ENOENT).
    const probe = await probeTranscriptRewindHostLocal({ sessionId: SID, cwd: repo, claudeHome })
    expect(probe!.lineCount).toBeGreaterThan(3001)
    expect(snapshot()).toEqual(before)
    expect(restores).toEqual([])
  })

  it('a restore renames the original back between a read\'s look and its open: the read answers the plain file', async () => {
    const body = makeSession()
    expect((await archiveTranscripts([madeUp], OLD)).sessions).toBe(1)
    const main = path.join(proj, `${SID}.jsonl`)
    const aside = main + '.walnut-orig'
    // What a restore does to the set-aside original, done by hand in the gap: it is the plain file again.
    const putBack = () => { if (fs.existsSync(aside)) fs.renameSync(aside, main) }
    const setAside = () => fs.renameSync(main, aside)

    const realOpen = fsp.open.bind(fsp)
    vi.spyOn(fsp, 'open').mockImplementationOnce(((p: string, flags?: string) => { putBack(); return realOpen(p, flags) }) as typeof fsp.open)
    const fh = await openForRead(main)
    try {
      const buf = Buffer.alloc(64)
      expect((await fh.read(buf, 0, 64, 0)).bytesRead).toBe(64)
      expect(buf.toString('utf8')).toBe(body.main.slice(0, 64))
    } finally { await fh.close() }

    setAside()
    const realStat = fsp.stat.bind(fsp)
    vi.spyOn(fsp, 'stat').mockImplementationOnce(((p: string) => { putBack(); return realStat(p) }) as typeof fsp.stat)
    expect(await statForRead(main)).toMatchObject({ archived: false, direct: true, size: Buffer.byteLength(body.main) })

    setAside()
    vi.spyOn(fsp, 'stat').mockImplementationOnce(((p: string) => { putBack(); return realStat(p) }) as typeof fsp.stat)
    const chunks: Buffer[] = []
    for await (const c of await streamForRead(main)) chunks.push(c as Buffer)
    expect(Buffer.concat(chunks).toString('utf8')).toBe(body.main)
  })

  it('the same inside every file command: the file is renamed between the command\'s look and its open, and it answers the file, never "missing"', async () => {
    const body = makeSession()
    expect((await archiveTranscripts([madeUp], OLD)).sessions).toBe(1)
    const main = path.join(proj, `${SID}.jsonl`)
    const aside = main + '.walnut-orig'
    const size = Buffer.byteLength(body.main)
    // What a restore does to the original set aside (it is the plain file again), what a pass does to
    // a plain file (it is set aside), and what a pass does an hour later (the original is removed, the archive answers).
    const putBack = () => { if (fs.existsSync(aside)) fs.renameSync(aside, main) }
    const setAside = () => { if (fs.existsSync(main)) fs.renameSync(main, aside) }
    const removeAside = () => fs.rmSync(aside, { force: true })
    const realStat = fsp.stat.bind(fsp)
    const realRealpath = fsp.realpath.bind(fsp)
    /** `move` happens once, just before the command's first stat (or realpath) of the file its look answered. */
    const inTheGap = (move: () => void) => {
      const stat = vi.spyOn(fsp, 'stat').mockImplementationOnce(((p: string) => { move(); return realStat(p) }) as typeof fsp.stat)
      const real = vi.spyOn(fsp, 'realpath').mockImplementationOnce(((p: string) => { move(); return realRealpath(p) }) as typeof fsp.realpath)
      return () => { stat.mockRestore(); real.mockRestore() }
    }
    const commands: Array<[string, () => Promise<Record<string, unknown>>, Record<string, unknown>]> = [
      ['fs.stat', () => run('fs.stat', { path: main }), { ok: true, exists: true, size }],
      ['fs.read', () => run('fs.read', { path: main, encoding: 'utf-8' }), { ok: true, data: body.main }],
      ['fs.readRange', () => run('fs.readRange', { path: main, start: 100, length: 50 }), { ok: true, data: Buffer.from(body.main).subarray(100, 150).toString('base64'), fileSize: size }],
      ['fs.readBounded', () => run('fs.readBounded', { path: main, range: true, offset: 100, length: 50 }), { ok: true, data: Buffer.from(body.main).subarray(100, 150).toString('base64'), size }],
    ]
    const moves: Array<[string, () => void, () => void]> = [
      ['a restore puts the original back', setAside, putBack],
      ['a pass sets the plain file aside', putBack, setAside],
      ['a pass removes the original it set aside', setAside, removeAside],
    ]
    const got: string[] = []
    const want: string[] = []
    for (const [moveName, arrange, move] of moves) {
      for (const [name, call, answer] of commands) {
        // The original is put back from the archive's copy when the move before removed it.
        if (!fs.existsSync(main) && !fs.existsSync(aside)) fs.writeFileSync(aside, gunzipSync(fs.readFileSync(main + '.gz')))
        arrange()
        const restore = inTheGap(move)
        const a = await call()
        restore()
        want.push(`${moveName}, ${name}: ok`)
        got.push(`${moveName}, ${name}: ${Object.entries(answer).every(([k, v]) => a[k] === v) ? 'ok' : JSON.stringify({ ok: a.ok, exists: a.exists, error: a.error, size: a.size, fileSize: a.fileSize })}`)
      }
    }
    expect(got).toEqual(want)
    expect(restores).toEqual([])
  })

  it('a file that is simply missing is looked at once, and answers as missing', async () => {
    makeSession()
    const looks = vi.spyOn(fsp, 'lstat')
    const none = path.join(proj, 'no-such.jsonl')
    expect(await run('fs.stat', { path: none })).toEqual({ ok: true, exists: false })
    const perLook = looks.mock.calls.filter((c) => String(c[0]) === none).length
    expect(perLook).toBe(1)
    expect((await run('fs.readRange', { path: none, start: 0, length: 10 })).error).toMatch(/ENOENT/)
    expect(looks.mock.calls.filter((c) => String(c[0]) === none).length).toBe(2)
  })

  it('a plain file a writer put there always wins over the archive', async () => {
    makeSession()
    await archive()
    const main = path.join(proj, `${SID}.jsonl`)
    fs.writeFileSync(main, 'written since\n')
    expect(await run('fs.read', { path: main, encoding: 'utf-8' })).toMatchObject({ ok: true, data: 'written since\n' })
    expect(await run('fs.stat', { path: main })).toMatchObject({ ok: true, size: 14 })
    expect(restores).toEqual([])
  })

  it('a file no archive names reads as it always did, and the archive\'s own files keep their names', async () => {
    makeSession()
    await archive()
    expect(await run('fs.stat', { path: path.join(proj, SID, 'subagents', 'agent-none.jsonl') })).toEqual({ ok: true, exists: false })
    const missing = await run('fs.read', { path: path.join(proj, 'no-such.jsonl') })
    expect(missing.ok).toBe(false)
    expect(missing.error).toMatch(/ENOENT/)
    // A lookup stats the manifest by its own name.
    expect(await run('fs.stat', { path: path.join(proj, SID + MANIFEST_SUFFIX) })).toMatchObject({ ok: true, exists: true })
  })
})

describe('the readers on the session\'s own host read an archived session through too', () => {
  it('finds its transcript without restoring, and opens, stats and lists it from the archive', async () => {
    const body = makeSession()
    await archive()
    const before = snapshot()
    const main = path.join(proj, `${SID}.jsonl`)
    expect(await resolveJsonlPathHostLocal(SID, repo, claudeHome)).toBe(main)
    expect(await resolveJsonlPathHostLocal(SID, undefined, claudeHome)).toBe(main)
    // A reader that only takes plain files is told there is none.
    expect(await resolveJsonlPathHostLocal(SID, repo, claudeHome, { archived: false })).toBeNull()
    expect(await resolveJsonlPathHostLocal(SID, undefined, claudeHome, { archived: false })).toBeNull()

    const want = Buffer.from(body.main)
    expect(await statForRead(main)).toMatchObject({ size: want.length, archived: true, direct: false })
    expect(await readdirPlain(path.join(proj, SID, 'subagents'))).toEqual(['agent-a1.jsonl'])
    const fh = await openForRead(main)
    try {
      const buf = Buffer.alloc(100_000)
      expect((await fh.read(buf, 0, 100_000, 200_000)).bytesRead).toBe(100_000)
      expect(buf.equals(want.subarray(200_000, 300_000))).toBe(true)
      // Just behind where it is (a parser's hash of the tail it passed), then far back, then the end.
      expect((await fh.read(buf, 0, 4096, 300_000 - 4096)).bytesRead).toBe(4096)
      expect(buf.subarray(0, 4096).equals(want.subarray(300_000 - 4096, 300_000))).toBe(true)
      expect((await fh.read(buf, 0, 10, 0)).bytesRead).toBe(10)
      expect(buf.subarray(0, 10).equals(want.subarray(0, 10))).toBe(true)
      expect((await fh.read(buf, 0, 100_000, want.length - 7)).bytesRead).toBe(7)
      expect((await fh.read(buf, 0, 10, want.length)).bytesRead).toBe(0)
    } finally { await fh.close() }
    await expect(openForRead(path.join(proj, 'no-such.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(snapshot()).toEqual(before)
    expect(restores).toEqual([])
  })

  it('the changes parse and the rewind probe answer the same for the archived session as for the plain one', async () => {
    execFileSync('git', ['-C', repo, 'init', '-q'])
    fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 2;\n')
    fs.writeFileSync(path.join(repo, 'b.ts'), 'export const b = 2;\n')
    makeSession()
    const files = (out: Awaited<ReturnType<typeof computeHostLocalChanges>>) => out!.result.groups.flatMap((g) => g.files).map((f) => [f.relPath, f.before, f.after]).sort()
    const plainChanges = files(await computeHostLocalChanges({ sessionId: SID, cwd: repo, claudeHome }))
    expect(plainChanges.map((f) => f[0])).toEqual(['a.ts', 'b.ts'])
    const probe = async () => { const p = await probeTranscriptRewindHostLocal({ sessionId: SID, cwd: repo, claudeHome }); return p && { ...p, mtimeMs: Math.round(p.mtimeMs) } }
    const plainProbe = await probe()
    expect(plainProbe!.lineCount).toBeGreaterThan(3000)

    await archive()
    const before = snapshot()
    expect(files(await computeHostLocalChanges({ sessionId: SID, cwd: repo, claudeHome }))).toEqual(plainChanges)
    expect(await probe()).toEqual(plainProbe)
    expect(snapshot()).toEqual(before)
    expect(restores).toEqual([])
  })
})

describe('what still restores', () => {
  it('a start or resume brings the session back plain, whole, and says so', async () => {
    const body = makeSession()
    await archive()
    expect(await restoreForStart([madeUp], SID)).toBe(path.join(proj, `${SID}.jsonl`))
    expect(fs.readFileSync(path.join(proj, `${SID}.jsonl`), 'utf8')).toBe(body.main)
    expect(fs.readFileSync(path.join(proj, SID, 'subagents', 'agent-a1.jsonl'), 'utf8')).toBe(body.agent)
    expect(fs.readdirSync(proj).filter((n) => n.endsWith('.gz') || n.endsWith(MANIFEST_SUFFIX))).toEqual([])
    expect(restores).toEqual([{ msg: 'transcript restored', sessionId: SID, dir: path.basename(proj), why: 'a start or resume' }])
  })
})
