/**
 * host_copy's user-data gate (src/core/hosts/user-data-copy.ts, archive-names.ts): a copy of the
 * user's Walnut data never goes to a host other than the machine Walnut runs on. Every file here is
 * made up in a temp folder: an empty SQLite store with one Walnut table, a fake transcript line,
 * archives of made-up names. Nothing reads a real store.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import zlib from 'node:zlib'
import Database from '../../../src/lib/sqlite.js'
import { dataByName, dataOnThisMachine, refuseUserDataCopy, resetUserDataVerdictsForTest, sessionRecordIn, walnutTableIn } from '../../../src/core/hosts/user-data-copy.js'
import { archiveKind, scanArchiveNames } from '../../../src/core/hosts/archive-names.js'

/** The user's own tasks, as the task store would answer for them (made-up ids). */
const OWN_TASKS = new Set([
  ...Array.from({ length: 12 }, (_, i) => `aaaaaaaa-1111-5222-8333-${String(i).padStart(12, '0')}`),
  'mabcdefg-1234', 'mhijklmn-5678',
])
vi.mock('../../../src/core/task-manager.js', () => ({
  listTasksByIds: async (ids: string[]) => ids.filter((id) => OWN_TASKS.has(id)).map((id) => ({ id })),
}))

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-user-data-copy-')))
afterAll(() => { if (root.includes('walnut-user-data-copy-')) fs.rmSync(root, { recursive: true, force: true }) })
beforeEach(() => resetUserDataVerdictsForTest())

let n = 0
function dir(): string {
  const d = path.join(root, `case-${++n}`)
  fs.mkdirSync(d, { recursive: true })
  return d
}
function write(p: string, body: string | Buffer = 'x'): string {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, body)
  return p
}
/** An empty SQLite database with these tables, as a store of Walnut's (or another program) would make it. */
function sqlite(p: string, tables: string[]): string {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  const db = new Database(p)
  for (const t of tables) db.exec(`CREATE TABLE IF NOT EXISTS ${t} (id TEXT PRIMARY KEY, body TEXT)`)
  db.close()
  return p
}
function tar(cwd: string, out: string, args: string[], entries: string[]): string {
  const r = spawnSync('tar', [...args, '-cf', out, ...entries], { cwd })
  if (r.status !== 0) throw new Error(`tar failed: ${r.stderr}`)
  return out
}
/** A zip of stored entries (no compression), written by hand: local headers, central directory, end record. */
function zip(out: string, files: Record<string, string>): string {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, body] of Object.entries(files)) {
    const nm = Buffer.from(name)
    const data = Buffer.from(body)
    const crc = zlib.crc32 ? zlib.crc32(data) : 0
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc >>> 0, 14)
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nm.length, 26)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(crc >>> 0, 16)
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(offset, 42)
    locals.push(lh, nm, data)
    central.push(ch, nm)
    offset += 30 + nm.length + data.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  const count = Object.keys(files).length
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10)
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16)
  fs.writeFileSync(out, Buffer.concat([...locals, cd, end]))
  return out
}
const CLAUDE_LINE = JSON.stringify({ parentUuid: null, type: 'user', sessionId: '0b0b0b0b-1111-2222-3333-444444444444', uuid: 'u1', message: { role: 'user', content: 'made-up words' } })

describe('by name, on any sending host', () => {
  it.each([
    ['/w/a/sessions.sqlite', 'store'],
    ['/w/a/sessions.sqlite-wal', 'store'],
    ['/w/a/sessions.sqlite.backup-20261201', 'store'],
    ['/w/a/tasks.sqlite.gz', 'store'],
    ['/w/a/threads.sqlite', 'store'],
    ['/w/a/search.sqlite', 'store'],
    ['/w/a/usage.sqlite', 'store'],
    ['/w/a/chat-history.json', 'data file'],
    ['/w/a/hint-registry-since.json', 'data file'],
    ['/w/home/tasks/tasks.json', 'tasks/tasks.json'],
    ['/w/home/memory/USER.md', 'memory/USER.md'],
    ['/w/x/.open-walnut-x/human-inbox/letters/l-1.json', '.open-walnut-x/'],
    ['/tmp/open-walnut-eph-2/user-asks/t-1.json', 'user-asks'],
    ['/tmp/open-walnut-eph-2/boards/b.json', 'open-walnut-eph-2/'],
    ['/w/x/.open-walnut-host/data/boards/b.json', '.open-walnut-host/'],
    ['/w/home/org/threads/x.json', 'org/threads'],
    // Beside a data home: all of a transfer but the out folder of a subagent's run, and there every other rule holds.
    ['/w/h/.open-walnut-transfers/xf-0a0a0a0a-1111-4222-8333-444444444444/work/a.txt', '.open-walnut-transfers/'],
    ['/w/h/.open-walnut-transfers/xf-0a0a0a0a-1111-4222-8333-444444444444/pack/0/meta.json', '.open-walnut-transfers/'],
    ['/w/h/.open-walnut-transfers/xf-0a0a0a0a-1111-4222-8333-444444444444/out', '.open-walnut-transfers/'],
    ['/w/h/.open-walnut-transfers/xf-0a0a0a0a-1111-4222-8333-444444444444/claude/out/a.txt', '.open-walnut-transfers/'],
    ['/w/h/.open-walnut-transfers/es-0a0a0a0a-1111-4222-8333-444444444444/out/a.txt', '.open-walnut-transfers/'],
    ['/w/h/.open-walnut/out/a.txt', '.open-walnut/'],
    ['/w/h/.open-walnut-transfers/xf-0a0a0a0a-1111-4222-8333-444444444444/out/../work/a.txt', '.open-walnut-transfers/'],
    ['/w/datacopy/x-transfers/xf-0a0a0a0a-1111-4222-8333-444444444444/out/a.txt', 'datacopy/'],
    ['/w/h/.open-walnut-transfers/xf-0a0a0a0a-1111-4222-8333-444444444444/out/sessions.sqlite', 'store'],
    ['/w/h/.open-walnut-transfers/xf-0a0a0a0a-1111-4222-8333-444444444444/out/datacopy/a.txt', 'datacopy/'],
    ['/w/h/.open-walnut-transfers/xf-0a0a0a0a-1111-4222-8333-444444444444/out/home/tasks/tasks.json', 'tasks/tasks.json'],
    ['/w/h/.open-walnut-transfers/xf-0a0a0a0a-1111-4222-8333-444444444444/out/.claude/projects/-x/s.jsonl', 'claude-transcripts'],
    ['/w/t/datacopy/pristine/notes/a.md', 'datacopy/'],
    ['/w/t/data-copy/boards/b.json', 'data-copy/'],
    ['/tmp/open-walnut-eph-3/config.yaml', 'open-walnut-eph-3/'],
    ['/w/t/claude-cfg/.claude/projects/-x/0b0b0b0b-1111-2222-3333-444444444444.jsonl', 'claude-transcripts'],
    ['/w/t/c/.claude/projects/-x/0b0b0b0b/subagents/agent-a.jsonl', 'claude-transcripts'],
    ['~/.claude-work/projects/-y/s.jsonl', 'claude-transcripts'],
    ['/w/h/.claude/history.jsonl', 'claude-prompt-history'],
    ['/w/.codex/sessions/2026/12/rollout.jsonl', 'codex-sessions'],
    ['/w/h/.gemini/tmp/abc/chats/c.json', 'gemini-chats'],
    ['/w/h/.local/share/goose/sessions/s.jsonl', 'goose-sessions'],
    ['/tmp/open-walnut/streams/s.jsonl', 'walnut-streams'],
  ])('%s is the user\'s data (%s)', (p, word) => {
    expect(dataByName(p)).toContain(word)
  })

  it.each([
    '/w/repo/src/core/data-copy-compact.ts',
    '/w/repo/src/core/human-inbox/letters.ts',
    '/w/repo/src/core/org/threads-db.ts',
    '/w/repo/web/src/components/user-asks/list.tsx',
    '/w/t/data-copy-tool/a.json',
    '/w/h/.claude/projects/-p/memory/MEMORY.md',
    '/w/.open-walnut-worktrees/open-walnut/t1/src/core/a.ts',
    '/w/repo/opencode/project/readme.md',
    '/w/repo/config.yaml',
    '/w/t/proof/walk.mp4',
    '/w/t/shots/inbox.png',
    '/w/repo/tasks/notes.md',
    '/w/repo/memory/README.md',
    '/w/t/results.jsonl',
    '/w/t/sessions-report.txt',
    '/w/h/.open-walnut-transfers/xf-0a0a0a0a-1111-4222-8333-444444444444/out/video.mp4',
    '/w/h/.open-walnut-transfers/xf-0a0a0a0a-1111-4222-8333-444444444444/out/test-results/panel/report.txt',
    '/w/h/.open-walnut-host/data-transfers/xf-0a0a0a0a-1111-4222-8333-444444444444/out/video.mp4',
  ])('%s is not, by its name', (p) => {
    expect(dataByName(p)).toBeNull()
  })
})

describe('on this machine, by place and content', () => {
  it('a file of a folder that looks like a Walnut data home, whatever its own name', async () => {
    const home = dir()
    sqlite(path.join(home, 'snap', 'sessions.sqlite'), ['session_turn_ends'])
    write(path.join(home, 'snap', 'config.yaml'), 'x: 1')
    const f = write(path.join(home, 'snap', 'notes', 'deep', 'a.md'), '# made up')
    expect(await dataOnThisMachine(f)).toContain('a Walnut data home')
    // A folder with home names and no store file is no home: a source tree has human-inbox/ and tasks/ too.
    const other = dir()
    write(path.join(other, 'proj', 'config.yaml'))
    write(path.join(other, 'proj', 'human-inbox', 'letters.ts'))
    write(path.join(other, 'proj', 'tasks', 'index.ts'))
    write(path.join(other, 'proj', 'org', 'tree.ts'))
    const g = write(path.join(other, 'proj', 'notes', 'b.md'))
    expect(await dataOnThisMachine(g)).toBeNull()
    expect(await dataOnThisMachine(path.join(other, 'proj', 'human-inbox', 'letters.ts'))).toBeNull()
    // A home trimmed of its stores: a folder and a file only Walnut writes.
    const trimmed = dir()
    write(path.join(trimmed, 'h', 'chat-history-x.txt'))
    write(path.join(trimmed, 'h', 'hint-registry-since.json'), '{}')
    write(path.join(trimmed, 'h', 'human-inbox', 'l.json'), '{}')
    write(path.join(trimmed, 'h', 'config.yaml'))
    expect(await dataOnThisMachine(write(path.join(trimmed, 'h', 'boards', 'b.json'), '{}'))).toContain('a Walnut data home')
  })

  it('a SQLite file with a Walnut store table under another name, and not one of another program', async () => {
    const d = dir()
    expect(await dataOnThisMachine(sqlite(path.join(d, 's.sqlite'), ['session_turn_ends', 'other']))).toContain('session_turn_ends')
    expect(await dataOnThisMachine(sqlite(path.join(d, 'i.db'), ['thread_messages']))).toContain('thread_messages')
    expect(await dataOnThisMachine(sqlite(path.join(d, 'k.bin'), ['task_row_changes']))).toContain('task_row_changes')
    expect(await dataOnThisMachine(sqlite(path.join(d, 'app.sqlite'), ['messages', 'users']))).toBeNull()
  })

  it('a session transcript or stream by its first line, whatever its name; other JSON lines are not', async () => {
    const d = dir()
    expect(await dataOnThisMachine(write(path.join(d, 'real.jsonl'), `${CLAUDE_LINE}\n`))).toContain('transcript')
    expect(await dataOnThisMachine(write(path.join(d, 's.txt'), `${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'x' })}\n`))).toContain('transcript')
    expect(await dataOnThisMachine(write(path.join(d, 'c.jsonl'), `${JSON.stringify({ timestamp: 't', type: 'session_meta', payload: {} })}\n`))).toContain('transcript')
    expect(await dataOnThisMachine(write(path.join(d, 'r.jsonl'), `${JSON.stringify({ type: 'pass', test: 'a' })}\n`))).toBeNull()
    expect(sessionRecordIn(Buffer.from(CLAUDE_LINE.slice(0, 120)))).toBe(true)
    // A transcript that opens with a summary or a file snapshot line, renamed.
    const opener = `${JSON.stringify({ type: 'summary', summary: 'made up', leafUuid: 'u0' })}\n${JSON.stringify({ type: 'file-history-snapshot', messageId: 'm', snapshot: {} })}\n${CLAUDE_LINE}\n`
    expect(await dataOnThisMachine(write(path.join(d, 'notes.log'), opener))).toContain('transcript')
  })

  it('a gzip of a store or a transcript', async () => {
    const d = dir()
    const db = sqlite(path.join(d, 'x', 'a.sqlite'), ['doc_vec'])
    write(path.join(d, 'a.gz'), zlib.gzipSync(fs.readFileSync(db)))
    expect(await dataOnThisMachine(path.join(d, 'a.gz'))).toContain('gzip of')
    write(path.join(d, 'b.gz'), zlib.gzipSync(Buffer.from(`${CLAUDE_LINE}\n`)))
    expect(await dataOnThisMachine(path.join(d, 'b.gz'))).toContain('gzip of')
    write(path.join(d, 'c.gz'), zlib.gzipSync(Buffer.from('plain words\n')))
    expect(await dataOnThisMachine(path.join(d, 'c.gz'))).toBeNull()
  })

  it('a tar, a tar.gz and a zip of a data home or a transcript, by their entry names, under any file name', async () => {
    const d = dir()
    write(path.join(d, 'src', 'home', 'tasks', 'tasks.json'), '{}')
    write(path.join(d, 'src', 'home', 'config.yaml'))
    write(path.join(d, 'src', 'code', 'a.ts'))
    const long = path.join('src', 'deep'.repeat(30), 'sessions.sqlite')
    write(path.join(d, long))
    write(path.join(d, 'src', 'cfg', '.claude', 'projects', '-p', 'one.jsonl'), CLAUDE_LINE)
    expect(await dataOnThisMachine(tar(d, path.join(d, 'a.tar'), [], ['src/home']))).toContain('tasks/tasks.json')
    expect(await dataOnThisMachine(tar(d, path.join(d, 'b.tgz'), ['-z'], ['src/code', 'src/home']))).toContain('an archive holding')
    expect(await dataOnThisMachine(tar(d, path.join(d, 'renamed.bin'), ['-z'], ['src/home']))).toContain('an archive holding')
    expect(await dataOnThisMachine(tar(d, path.join(d, 'long.tar'), [], [long]))).toContain('sessions.sqlite')
    expect(await dataOnThisMachine(tar(d, path.join(d, 'pax.tar'), ['--format=pax'], [long]))).toContain('sessions.sqlite')
    expect(await dataOnThisMachine(tar(d, path.join(d, 'cfg.tgz'), ['-z'], ['src/cfg']))).toContain('transcript')
    expect(await dataOnThisMachine(zip(path.join(d, 'z.zip'), { 'a.txt': 'x', 'snap/.open-walnut/human-inbox/l.json': '{}' }))).toContain('.open-walnut/')
    // Code and results stay copyable.
    expect(await dataOnThisMachine(tar(d, path.join(d, 'code.tgz'), ['-z'], ['src/code']))).toBeNull()
    expect(await dataOnThisMachine(zip(path.join(d, 'shots.zip'), { 'shots/a.png': 'png', 'log.txt': 'ok' }))).toBeNull()
  })

  it('a symlink with a plain name to a store is the store', async () => {
    const d = dir()
    const db = sqlite(path.join(d, 'h', 'sessions.sqlite'), ['session_turn_ends'])
    fs.symlinkSync(db, path.join(d, 'plain.dat'))
    expect(await dataOnThisMachine(path.join(d, 'plain.dat'))).toContain('sessions.sqlite')
  })

  it('reads an archive\'s names only, and stops at the first hit', async () => {
    const d = dir()
    for (let i = 0; i < 30; i++) write(path.join(d, 'src', `f${i}.txt`), 'x'.repeat(2000))
    const a = tar(d, path.join(d, 'many.tgz'), ['-z'], ['src'])
    const kind = archiveKind(fs.readFileSync(a).subarray(0, 512))
    expect(kind).toBe('gzip')
    const seen: string[] = []
    expect(await scanArchiveNames(a, 'tar.gz', (nm) => { seen.push(nm); return seen.length === 3 }, 10_000)).toBe('stopped')
    expect(seen).toHaveLength(3)
    const all: string[] = []
    expect(await scanArchiveNames(a, 'tar.gz', (nm) => { all.push(nm); return false }, 10_000)).toBe('done')
    expect(all.filter((x) => x.endsWith('.txt'))).toHaveLength(30)
  })

  it('a missing or unreadable file is judged by its name alone', async () => {
    expect(await dataOnThisMachine(path.join(root, 'nope', 'a.mp4'))).toBeNull()
    expect(await dataOnThisMachine(path.join(root, 'nope', 'sessions.sqlite'))).toContain('store')
  })
})

describe('an export of the user\'s data under a plain name', () => {
  it('a text file naming ten or more of their own tasks is refused; a brief naming a few, ids of no task of theirs and binary files pass', async () => {
    const d = dir()
    const own = [...OWN_TASKS]
    expect(await dataOnThisMachine(write(path.join(d, 'hist.json'), JSON.stringify(own.map((id) => ({ id, title: 'made up' })))))).toContain('names 14 of their tasks')
    expect(await dataOnThisMachine(write(path.join(d, 'brief.md'), `Lead ${own[0]}, parent ${own[1]}, subtasks ${own.slice(2, 6).join(', ')}.`))).toBeNull()
    const strangers = Array.from({ length: 20 }, (_, i) => `cccccccc-1111-5222-8333-${String(i).padStart(12, '0')}`)
    expect(await dataOnThisMachine(write(path.join(d, 'results.json'), JSON.stringify(strangers)))).toBeNull()
    expect(await dataOnThisMachine(write(path.join(d, 'shot.png'), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]), Buffer.from(own.join(' '))])))).toBeNull()
  })

  // 2026-12-19 review: a scan that rewrote the text once per id held the loop 8 s on such a file.
  it('reads a megabyte dense with ids of no task of theirs and passes it', async () => {
    const d = dir()
    const dense = Array.from({ length: 25_000 }, (_, i) => `dddddddd-1111-5222-8333-${String(i).padStart(12, '0')}`).join(' ').slice(0, 1024 * 1024)
    expect(await dataOnThisMachine(write(path.join(d, 'ids.log'), dense))).toBeNull()
  })
})

describe('archives it cannot read, and the cost of reading', () => {
  it('refuses another compression, a nested archive and a corrupt tar; a gzip of plain text passes', async () => {
    const d = dir()
    expect(await dataOnThisMachine(write(path.join(d, 'a.tar.xz'), Buffer.concat([Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]), Buffer.alloc(64)])))).toContain('(xz)')
    expect(await dataOnThisMachine(write(path.join(d, 'a.zst'), Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), Buffer.alloc(64)])))).toContain('(zstd)')
    expect(await dataOnThisMachine(write(path.join(d, 'a.7z'), Buffer.concat([Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]), Buffer.alloc(64)])))).toContain('(7z)')
    write(path.join(d, 'src', 'a.txt'), 'x')
    const tgz = tar(d, path.join(d, 'in.tgz'), ['-z'], ['src'])
    expect(await dataOnThisMachine(write(path.join(d, 'twice.gz'), zlib.gzipSync(fs.readFileSync(tgz))))).toContain('inside a gzip')
    const z = zip(path.join(d, 'in.zip'), { 'a.txt': 'x' })
    expect(await dataOnThisMachine(write(path.join(d, 'zip.gz'), zlib.gzipSync(fs.readFileSync(z))))).toContain('inside a gzip (zip)')
    const good = fs.readFileSync(tar(d, path.join(d, 'ok.tar'), [], ['src']))
    const bad = Buffer.from(good)
    bad.write('garbage!', 1024 + 148, 'latin1') // the checksum of a later header
    write(path.join(d, 'src', 'b.txt'), 'y')
    const two = fs.readFileSync(tar(d, path.join(d, 'two.tar'), [], ['src/a.txt', 'src/b.txt']))
    two.write('0000000\u0000', 512 + 512 + 148, 'latin1')
    expect(await dataOnThisMachine(write(path.join(d, 'corrupt.tar'), two))).toContain('cannot all be read')
    expect(await dataOnThisMachine(write(path.join(d, 'log.gz'), zlib.gzipSync(Buffer.from('plain words\n'.repeat(100)))))).toBeNull()
  })

  it('closes the file of every archive it reads, refused or not', async () => {
    if (!fs.existsSync('/proc/self/fd')) return
    const d = dir()
    write(path.join(d, 'src', 'home', 'sessions.sqlite'), 'x')
    for (let i = 0; i < 40; i++) write(path.join(d, 'src', 'home', `pad-${i}.txt`), 'p'.repeat(4000))
    const a = tar(d, path.join(d, 'h.tgz'), ['-z'], ['src'])
    const open = () => fs.readdirSync('/proc/self/fd').length
    await dataOnThisMachine(a)
    const before = open()
    for (let i = 0; i < 20; i++) {
      resetUserDataVerdictsForTest()
      expect(await dataOnThisMachine(a)).toContain('an archive holding')
    }
    expect(open() - before).toBeLessThanOrEqual(2)
  })

  it('never opens what is not a regular file (a FIFO would hold the open)', async () => {
    const d = dir()
    const fifo = path.join(d, 'pipe')
    if (spawnSync('mkfifo', [fifo]).status !== 0) return
    // An open of a FIFO with no writer never returns: this would time the test out.
    expect(await dataOnThisMachine(fifo)).toBeNull()
  })

  it('a tar with bytes after its end blocks is read to its end, not refused as corrupt', async () => {
    const d = dir()
    write(path.join(d, 'src', 'a.txt'), 'x')
    const t = fs.readFileSync(tar(d, path.join(d, 'ok.tar'), [], ['src']))
    expect(await dataOnThisMachine(write(path.join(d, 'tail.tar'), Buffer.concat([t, Buffer.alloc(700, 7)])))).toBeNull()
  })

  it('a renamed transcript whose first line is longer than 64 KB', async () => {
    const d = dir()
    const big = `${JSON.stringify({ type: 'file-history-snapshot', messageId: 'm', snapshot: { pad: 'p'.repeat(70_000) } })}\n${CLAUDE_LINE}\n`
    expect(await dataOnThisMachine(write(path.join(d, 'big.txt'), big))).toContain('transcript')
  })

  it('a verdict is kept for the same file, and read again once the file changes', async () => {
    const d = dir()
    const f = write(path.join(d, 'a.bin'), 'nothing')
    await expect(refuseUserDataCopy('__local__', f, 'devbox')).resolves.toBeUndefined()
    fs.copyFileSync(sqlite(path.join(d, 'y', 'z.sqlite'), ['thread_nodes']), f)
    await expect(refuseUserDataCopy('__local__', f, 'devbox')).rejects.toMatchObject({ code: 'user_data_copy' })
  })
})

describe('the gate', () => {
  it('refuses a copy of the user\'s data to another host, by name from any host and by content from this machine', async () => {
    const d = dir()
    const db = sqlite(path.join(d, 'x.sqlite'), ['thread_nodes'])
    await expect(refuseUserDataCopy('__local__', db, 'devbox')).rejects.toMatchObject({ status: 403, code: 'user_data_copy', data: { path: db } })
    await expect(refuseUserDataCopy('olddev', '/w/t/datacopy/home/a.json', 'devbox')).rejects.toMatchObject({ code: 'user_data_copy' })
    const err = await refuseUserDataCopy('__local__', db, 'devbox').catch((e: Error) => e)
    expect(String((err as Error).message)).toMatch(/Nothing was copied.*make the data up there/s)
  })

  it('lets a subagent\'s out folder leave this machine, and still reads what is in it: a store, a transcript, a link to a data home', async () => {
    const root = path.join(dir(), '.open-walnut-transfers', 'xf-0a0a0a0a-1111-4222-8333-444444444444')
    const out = path.join(root, 'out')
    await expect(refuseUserDataCopy('__local__', write(path.join(out, 'video.mp4'), 'mp4'), 'devbox')).resolves.toBeUndefined()
    await expect(refuseUserDataCopy('__local__', write(path.join(root, 'work', 'a.txt'), 'x'), 'devbox')).rejects.toMatchObject({ code: 'user_data_copy' })
    await expect(refuseUserDataCopy('__local__', sqlite(path.join(out, 'x.bin'), ['thread_nodes']), 'devbox')).rejects.toMatchObject({ code: 'user_data_copy' })
    const talk = write(path.join(out, 'rows.txt'), '{"type":"user","sessionId":"s-1"}\n')
    await expect(refuseUserDataCopy('__local__', talk, 'devbox')).rejects.toMatchObject({ code: 'user_data_copy' })
    const letter = write(path.join(dir(), '.open-walnut', 'boards', 'b.json'), '{}')
    fs.symlinkSync(letter, path.join(out, 'plain.json'))
    await expect(refuseUserDataCopy('__local__', path.join(out, 'plain.json'), 'devbox')).rejects.toMatchObject({ code: 'user_data_copy' })
  })

  it('lets anything come back to the machine Walnut runs on, and lets other files go anywhere', async () => {
    const d = dir()
    const db = sqlite(path.join(d, 'x.sqlite'), ['thread_nodes'])
    await expect(refuseUserDataCopy('devbox', '/w/t/datacopy/home/sessions.sqlite', '__local__')).resolves.toBeUndefined()
    await expect(refuseUserDataCopy('__local__', write(path.join(d, 'walk.mp4'), 'mp4'), 'devbox')).resolves.toBeUndefined()
    // A remote source is judged by name: its bytes are that host's, read only by the copy itself.
    await expect(refuseUserDataCopy('olddev', db, 'devbox')).resolves.toBeUndefined()
  })

  it('names the table it found (the schema sits in the first page of a small store)', () => {
    const d = dir()
    const db = sqlite(path.join(d, 'y.sqlite'), ['a', 'b', 'session_turn_ends'])
    expect(walnutTableIn(fs.readFileSync(db))).toBe('session_turn_ends')
    expect(walnutTableIn(Buffer.from('CREATE TABLE session_turn_ends'))).toBeNull()
  })
})
