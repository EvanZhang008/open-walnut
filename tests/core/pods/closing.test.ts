/**
 * Deleting a done task's pod (src/core/pods/closing.ts): real git repositories under a made-up home
 * go through the real scripts, and the pod is deleted only when nothing on it would be lost.
 */
import { ControllerAwayError } from '../../../src/core/pods/client.js'
import { markLinkFailure } from '../../../src/providers/link-failure.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSleepLedgerForTest } from '../../../src/lib/sleep-ledger.js'
import { execFileSync, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import type { Task } from '../../../src/core/types.js'
import type { TaskPod } from '../../../src/core/pods/types.js'
import { TEST_RUN_OWNER } from '../../../src/core/test-run.js'

const at = vi.hoisted(() => ({ follower: false, stopped: false }))
vi.mock('../../../src/core/server-role.js', async (orig) => ({ ...await orig<object>(), isFollower: () => at.follower }))
vi.mock('../../../src/lib/leader-clocks.js', async (orig) => ({ ...await orig<object>(), homeWritesStopped: () => at.stopped }))
vi.mock('../../../src/constants.js', async (orig) => ({ ...await orig<object>(), IS_EPHEMERAL: false }))

const { closePodIfSafe, closeTestRunPod, closeVerdict, dropTriedPod, dropUnusedPod, onPodTaskCompleted, onPodTaskReopened, parseScan, setAsideOlderPod, setClosingDepsForTest, sweepPodClosing, CHECK_EVERY_MS } = await import('../../../src/core/pods/closing.js')
const { listSessionGitRefs } = await import('../../../src/core/session-git-diff.js')
const { REMOTE_SCRIPT } = await import('../../../src/core/pods/closing-scripts.js')
const { namedPathsIn, readManifest, savedRoot } = await import('../../../src/core/pods/saved.js')
const { savedLink } = await import('../../../src/core/pods/saved-link.js')
const { DaemonFileReader } = await import('../../../src/core/daemon-file-reader.js')

const POD = 'pod-demo-1'
const SID = '11111111-2222-4333-8444-555555555555'
const NOW = Date.parse('2030-05-10T12:00:00Z')
let root: string, home: string, source: string, remote: string
let task: Task & { pod: TaskPod }
let closed: string[], notices: string[], events: string[], failOn: string | null, inCluster: boolean, busy: string | null
let sessions: Array<{ id: string; taskId?: string; ran: boolean }>
/** The world the tests give closing.ts; one that changes a part spreads it. */
let world: Parameters<typeof setClosingDepsForTest>[0] & object

const env = () => ({
  PATH: process.env.PATH!, HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.com', GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: 'ada@example.com',
})
const raw = (...args: string[]) => execFileSync('git', args, { env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const git = (dir: string, ...args: string[]) => raw('-C', dir, ...args)
const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
function commit(dir: string, file: string, text: string, message = `change ${file}`): string {
  write(path.join(dir, file), text)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', message)
  return git(dir, 'rev-parse', 'HEAD')
}
/** Several files at once, written at a given second: what a land keeps of a commit. null: a file removed. */
const T1 = '2030-05-07T09:00:01Z', T2 = '2030-05-07T09:00:02Z'
function put(dir: string, files: Record<string, string | null>, message = 'mine', date = T1): string {
  for (const [f, text] of Object.entries(files)) { if (text === null) fs.rmSync(path.join(dir, f)); else write(path.join(dir, f), text) }
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', message, '--date', date)
  return git(dir, 'rev-parse', 'HEAD')
}
/** As a land does it: the pod's newest n commits, one by one, onto the source as it is now. */
function land(n = 1): void {
  git(source, 'fetch', '-q', copy(), 'HEAD')
  git(source, 'cherry-pick', n === 1 ? 'FETCH_HEAD' : `FETCH_HEAD~${n}..FETCH_HEAD`)
}
const lines = (...l: Array<string | number>) => l.map((x) => `${x}\n`).join('')
const run = async (_host: string, script: string, args: string[]) => {
  if (failOn && script.includes(failOn)) throw new Error('the link was lost')
  const r = spawnSync('sh', ['-c', script, 'sh', ...args], { env: env(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) throw new Error(`exit ${r.status}: ${r.stderr}`)
  return r.stdout
}

const seed = () => path.join(home, 'repos', 'demo')
const taskDir = () => path.join(home, '.local', 'state', 'open-walnut', 'tasks', 'demo-1')
const copy = () => path.join(taskDir(), 'demo')

beforeEach(() => {
  at.follower = false
  at.stopped = false
  // A made-up home of a fixed name: nobody's conversations are under it.
  fs.rmSync('/tmp/pod-closing-test', { recursive: true, force: true })
  fs.mkdirSync('/tmp/pod-closing-test/home', { recursive: true })
  root = fs.realpathSync('/tmp/pod-closing-test')
  home = path.join(root, 'home')
  source = path.join(root, 'source')
  remote = path.join(root, 'remote.git')
  fs.mkdirSync(path.dirname(seed()), { recursive: true })
  fs.mkdirSync(taskDir(), { recursive: true })
  raw('init', '-q', '-b', 'main', source)
  commit(source, 'a.txt', 'one\n')
  commit(source, 'b.txt', 'two\n')
  raw('clone', '-q', '--bare', source, remote)
  raw('clone', '-q', `file://${source}`, seed())
  raw('clone', '-q', '--shared', seed(), copy())
  git(copy(), 'checkout', '-qb', 'walnut/demo-1')
  // One made-up conversation with one subagent.
  write(`/tmp/pod-closing-test/home/.claude/projects/-demo/${SID}.jsonl`, `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `The report is at ${home}/out/report.html, the clip in ~/out/clip.mp4.` }] } })}\n`)
  write(`/tmp/pod-closing-test/home/.claude/projects/-demo/${SID}/subagents/agent-abc.jsonl`, '{"type":"user"}\n')
  write(path.join(home, 'out', 'report.html'), '<p>done</p>')
  write(path.join(home, 'out', 'clip.mp4'), 'clip')
  write(path.join(home, 'out', 'other.txt'), 'nobody named it')
  write(path.join(taskDir(), 'notes.md'), 'a note')

  closed = []
  notices = []
  events = []
  failOn = null
  inCluster = true
  busy = null
  sessions = [{ id: SID, taskId: 'demo-1', ran: true }]
  task = {
    id: 'demo-1', title: 'Demo', phase: 'COMPLETE', completed_at: '2030-05-08T11:00:00Z',
    pod: { backend: 'k', name: POD, state: 'asleep', at: '2030-05-08T11:00:00Z', ready_at: '2030-05-07T00:00:00Z', delete_at: '2030-05-10T11:00:00Z' },
  } as never
  world = {
    now: () => NOW,
    config: async () => ({
      experimental: { task_pods: true },
      pods: { backends: [{ id: 'k', host: 'ctl' }], repos: [{ name: 'demo', url: 'https://example.com/demo', source: { host: 'dev', path: source, ref: 'refs/heads/main' } }] },
    }) as never,
    task: async (id) => (id === task.id ? structuredClone(task) : id === 'other' ? { id, title: 'Other', phase: 'IN_PROGRESS' } as never : null),
    tasks: async () => [structuredClone(task)],
    edit: async (_id, edit) => {
      const next = edit(structuredClone(task.pod), task)
      if (next) { task.pod = next; events.push(next.state) }
      return next ?? null
    },
    client: () => ({
      status: async () => ({ pods: inCluster ? [{ name: POD, taskId: 'demo-1', state: 'asleep' }] : [] }),
      close: async (n: string) => { closed.push(n) },
    }) as never,
    ensureAwake: async () => { task.pod.state = 'awake'; return true },
    sleep: async () => { task.pod.state = 'asleep'; events.push('slept') },
    removeHost: async () => { events.push('host removed') },
    busy: async () => busy,
    left: async () => [],
    saveChanges: async (_n, ids) => { events.push(`changes of ${ids.length}`) },
    pause: async () => {},
    sessionsOn: async () => sessions,
    run,
    relay: async (_h, from, to) => {
      fs.copyFileSync(from, to)
      return { sha256: crypto.createHash('sha256').update(fs.readFileSync(from)).digest('hex') }
    },
    notify: async (n) => { notices.push(n.body) },
  }
  setClosingDepsForTest(world)
})
afterEach(() => {
  setClosingDepsForTest(null)
  fs.rmSync('/tmp/pod-closing-test', { recursive: true, force: true })
  fs.rmSync(savedRoot(POD), { recursive: true, force: true })
})

const kept = async (why: RegExp) => {
  expect(await closePodIfSafe('demo-1')).toBe('kept')
  expect(closed).toEqual([])
  expect(task.pod.kept_reason).toMatch(why)
  expect(Date.parse(task.pod.next_check!)).toBe(NOW + CHECK_EVERY_MS)
}

describe('its cluster or its link is away when its time comes', () => {
  const away = () => { throw new ControllerAwayError(502, 'cluster', 'The pod controller could not be reached') }
  it.each<[string, () => void]>([
    ['the list', () => { world.client = () => ({ status: async () => away() }) as never }],
    ['the look at its disk', () => { world.run = async () => { throw markLinkFailure(new Error('lost'), 'lost') } }],
    ['something that runs on and on', () => { busy = 'still running: update.sh' }],
    ['something that starts while it is checked', () => { let n = 0; world.busy = async () => (n++ ? 'still running: update.sh' : null) }],
    ['something that starts right before the delete', () => { let n = 0; world.busy = async () => (n++ > 1 ? 'still running: update.sh' : null) }],
    ['the delete', () => { const c = world.client; world.client = (b) => ({ ...c(b), close: async () => away() }) as never }],
  ])('at %s: it is looked at again within minutes, and the user is told nothing', async (_n, arrange) => {
    arrange(); setClosingDepsForTest(world)
    expect(await closePodIfSafe('demo-1')).toBe('kept')
    expect(closed).toEqual([]); expect(notices).toEqual([]); expect(task.pod.kept_reason).toBeUndefined()
    expect(task.pod.state).not.toBe('closing')
    expect(Date.parse(task.pod.next_check!)).toBeLessThanOrEqual(NOW + 15 * 60_000)
  })
  it('what a wake starts is given time to end before anything is checked, and then it goes', async () => {
    let left = 3; const did: string[] = []
    world.busy = async () => (left ? 'still running: update.sh' : null)
    world.pause = async () => { left--; did.push('pause') }
    world.run = async (h, script, args) => { did.push('check'); return run(h, script, args) }
    setClosingDepsForTest(world)
    expect(await closePodIfSafe('demo-1')).toBe('closed')
    expect(did.slice(0, 4)).toEqual(['pause', 'pause', 'pause', 'check']); expect(did.slice(4)).not.toContain('pause')
  })
  it('a server that handed its lead over during the look deletes nothing', async () => {
    world.run = async (h, script, args) => { at.follower = true; return run(h, script, args) }; setClosingDepsForTest(world)
    expect(await closePodIfSafe('demo-1')).toBe('skipped'); expect(closed).toEqual([])
  })
  it('what was written while the copies were made keeps it', async () => {
    // At the last moment before the second look: while what it changed was read for the Changes page.
    world.saveChanges = async () => { write(path.join(copy(), 'late.txt'), 'written meanwhile') }
    setClosingDepsForTest(world)
    await kept(/uncommitted|untracked/)
  })
  it('and one that wrote nothing holds no delete', async () => {
    world.left = async () => ['bun dist/server.js']; setClosingDepsForTest(world)
    expect(await closePodIfSafe('demo-1')).toBe('closed')
  })
  it('a pod that was awake is not waited for', async () => {
    const c = world.client!(null as never); let waits = 0
    world.client = () => ({ ...c, status: async () => ({ pods: [{ name: POD, taskId: 'demo-1', state: 'awake' }] }) }) as never
    world.pause = async () => { waits++ }; busy = 'its session is at work'; setClosingDepsForTest(world)
    expect(await closePodIfSafe('demo-1')).toBe('kept'); expect(waits).toBe(0)
  })
  it('and once it is over, the next look goes through everything and deletes it', async () => {
    busy = 'still running: update.sh'; await closePodIfSafe('demo-1')
    busy = null; delete task.pod.next_check
    expect(await closePodIfSafe('demo-1')).toBe('closed')
    expect(closed).toEqual([POD]); expect(task.pod).not.toHaveProperty('away_since')
  })
  it.each<[string, RegExp, () => void]>([
    ['stays away', /could not be reached/, () => { world.client = () => ({ status: async () => away() }) as never }],
    ['stays busy', /node server[.]js/, () => { busy = 'still running: node server.js' }],
  ])('and one that %s is told once, since its disk goes on costing money', async (_n, why, arrange) => {
    arrange(); setClosingDepsForTest(world)
    let now = NOW; __resetSleepLedgerForTest({ now: () => now, monoNow: () => now })
    const hours = (n: number) => { delete task.pod.next_check; now = NOW + n * 60 * 60_000; vi.setSystemTime(now) }
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    try {
      await closePodIfSafe('demo-1'); expect(task.pod.away_since).toBeTruthy()
      hours(5); await closePodIfSafe('demo-1'); expect(notices).toEqual([])
      hours(6); await closePodIfSafe('demo-1'); await closePodIfSafe('demo-1')
      expect(notices).toHaveLength(1); expect(task.pod.kept_reason).toMatch(why)
    } finally { vi.useRealTimers(); __resetSleepLedgerForTest() }
  })
})

describe('a done task\'s pod whose work is all elsewhere', () => {
  it('goes, and its conversation, subagents and named files are here', async () => {
    const out = await closePodIfSafe('demo-1')
    expect(task.pod.kept_reason).toBeUndefined()
    expect(out).toBe('closed')
    expect(closed).toEqual([POD])
    expect(task.pod.state).toBe('closed')
    expect(task.pod.delete_at).toBeUndefined()
    expect(events).toContain('host removed')
    expect(events.indexOf('changes of 1')).toBeGreaterThanOrEqual(0); expect(events.indexOf('changes of 1')).toBeLessThan(events.indexOf('closing'))
    const files = (await readManifest(POD))!.files.map((f) => f.path)
    expect(files).toEqual(expect.arrayContaining(['out/report.html', 'out/clip.mp4', '.local/state/open-walnut/tasks/demo-1/notes.md']))
    expect(files).not.toContain('out/other.txt')
    expect(files.some((f) => f.includes('demo/a.txt'))).toBe(false)
    const link = (await savedLink(POD))!
    const [talk] = (await link.send('fs.find', { name: `${SID}.jsonl` })).files as string[]
    expect((await link.send('fs.read', { path: talk, encoding: 'utf-8' })).data).toContain('The report is at')
    expect((await link.send('fs.ls', { path: talk.replace('.jsonl', '/subagents') })).entries).toMatchObject([{ name: 'agent-abc.jsonl' }])
    expect(await savedLink('devbox')).toBeNull()
    await expect(listSessionGitRefs(SID, copy(), POD)).rejects.toThrow(/pod was deleted[^]*cannot be compared/)
  })

  const gone = () => fs.rmSync(path.join(taskDir(), 'notes.md'), { force: true })
  it.each<[string, () => void]>([
    ['as it is read', () => { let n = 0; world.run = async (h, script, args) => { if (!script.includes('ALL=$1') || n++) return run(h, script, args); gone(); return `bad\t${taskDir()}/notes.md could not be read\ndone\n` } }],
    ['before it is copied', () => { const relay = world.relay!; world.relay = async (h, from, to) => { if (from.endsWith('notes.md')) { gone(); throw new Error('ENOENT') } return relay(h, from, to) } }],
    ['after it was copied', () => { let n = 0; world.run = async (h, script, args) => { if (script.includes('ALL=$1') && ++n === 3) gone(); return run(h, script, args) } }],
  ])('a file its own pod clears away meanwhile does not hold it: %s', async (_n, arrange) => {
    arrange(); setClosingDepsForTest(world)
    expect(await closePodIfSafe('demo-1')).toBe('closed')
    expect((await readManifest(POD))!.files.map((f) => f.path)).toContain('out/report.html')
  })

  it('a conversation archived on it is kept as it is, with the files only it names, and read back', async () => {
    // As its host packs it (transcript-archive.ts): each file gzipped, one manifest beside them.
    const project = '/tmp/pod-closing-test/home/.claude/projects/-demo'
    const packed = [`${SID}.jsonl`, `${SID}/subagents/agent-abc.jsonl`].map((rel) => {
      const data = fs.readFileSync(`${project}/${rel}`)
      fs.writeFileSync(`${project}/${rel}.gz`, zlib.gzipSync(data))
      fs.rmSync(`${project}/${rel}`)
      return { rel, size: data.length, mtimeMs: 1_900_000_000_000, sha256: crypto.createHash('sha256').update(data).digest('hex') }
    })
    fs.writeFileSync(`${project}/${SID}.walnut-archive.json`, JSON.stringify({ version: 1, sessionId: SID, archivedAt: '2030-05-01T12:00:00.000Z', files: packed }))
    expect(await closePodIfSafe('demo-1')).toBe('closed')
    expect((await readManifest(POD))!.files.map((f) => f.path)).toEqual(expect.arrayContaining(['out/report.html', 'out/clip.mp4']))
    const reader = new DaemonFileReader(POD)
    const talk = (await reader.findSession(SID))!
    expect(talk.content).toContain('The report is at')
    expect(await reader.batchReadSubagents(talk.path.replace('.jsonl', '/subagents'))).toEqual(new Map([['agent-abc.jsonl', '{"type":"user"}\n']]))
  })

  it('goes when its commit landed under another hash', async () => {
    const mine = commit(copy(), 'c.txt', 'three\n', 'mine')
    commit(source, 'd.txt', 'someone else\n')
    expect(commit(source, 'c.txt', 'three\n', 'landed: mine')).not.toBe(mine)
    expect(await closePodIfSafe('demo-1')).toBe('closed')
  })

  describe('though it does not read the same where it landed:', () => {
    /** A file both sides have before the task starts. */
    const shared = (files: Record<string, string>) => { put(source, files, 'shared', T2); git(copy(), 'pull', '-q', `file://${source}`, 'main') }
    const goes = async () => { const out = await closePodIfSafe('demo-1'); expect(task.pod.kept_reason).toBeUndefined(); expect(out).toBe('closed') }
    it('the lines beside its own were changed first', async () => {
      shared({ 'f.txt': lines(1, 2, 3, 4, 5, 6, 7, 8, 9) })
      put(copy(), { 'f.txt': lines(1, 2, 3, 4, 'mine', 6, 7, 8, 9), 'new.txt': 'new\n' })
      put(source, { 'f.txt': lines(1, 2, 'theirs', 4, 5, 6, 7, 8, 9) }, 'theirs', T2)
      land()
      await goes()
    })
    it('a conflict right beside them was settled by hand, its own lines untouched', async () => {
      shared({ 'f.txt': lines(1, 2, 3) })
      put(copy(), { 'f.txt': lines(1, 2, 'mine', 3) })
      put(source, { 'f.txt': lines(1, 2, 'theirs', 3) }, 'theirs', T2)
      put(source, { 'f.txt': lines(1, 2, 'theirs', 'mine', 3) })
      await goes()
    })
    it('one of its files had landed already, in a commit of somebody else', async () => {
      shared({ 'f.txt': lines(1, 2, 3, 4, 5), 'g.txt': lines(1, 2, 3, 4, 5) })
      put(copy(), { 'f.txt': lines(1, 2, 'fix', 4, 5), 'g.txt': lines(1, 2, 'mine', 4, 5) })
      put(source, { 'f.txt': lines(1, 2, 'fix', 4, 5), 'other.txt': 'x\n' }, 'theirs', T2)
      land()
      expect(git(source, 'show', '--format=', '--name-only')).toBe('g.txt')
      await goes()
    })
    it('there are many of them, in more files than are looked for by name', async () => {
      const names = Array.from({ length: 450 }, (_, i) => `many/${i}.txt`)
      const all = (...l: Array<string | number>) => Object.fromEntries(names.map((n) => [n, lines(...l)]))
      shared(all(1, 2, 3, 4, 5))
      for (let i = 0; i < 70; i++) put(copy(), { [names[i]]: lines(1, 2, 3, `mine ${i}`, 5) }, `mine ${i}`)
      put(copy(), all(1, 2, 3, 'all', 5), 'all')
      put(source, all('theirs', 2, 3, 4, 5), 'theirs', T2)
      land(71)
      await goes()
    }, 120_000)
    it('its branch lies beside a newer one, whose many commits the source holds', async () => {
      put(copy(), { 'c.txt': 'c\n' }); put(source, { 'd.txt': 'd\n' }, 'theirs', T2); land()
      for (let i = 0; i < 70; i++) put(source, { 'z.txt': `${i}\n` }, `newer ${i}`, T2)
      git(copy(), 'fetch', '-q', `file://${source}`, 'main'); git(copy(), 'checkout', '-q', '-b', 'newest', 'FETCH_HEAD')
      await goes()
    }, 60_000)
    it('commits of different files joined into one, or one split by its files', async () => {
      put(copy(), { 'c.txt': 'c\n' }, 'first'); put(copy(), { 'd.txt': 'd\n' }, 'second', T2)
      put(source, { 'c.txt': 'c\n', 'd.txt': 'd\n' }, 'both at once')
      put(copy(), { 'e.txt': 'e\n', 'g.txt': 'g\n' }, 'one'); put(source, { 'e.txt': 'e\n' }, 'part 1'); put(source, { 'g.txt': 'g\n' }, 'part 2')
      await goes()
    })
  })

  it('a real remote is fetched, and what it holds then is elsewhere', async () => {
    commit(copy(), 'c.txt', 'three\n')
    const sha = git(copy(), 'rev-parse', 'HEAD')
    git(copy(), 'remote', 'add', 'hub', 'https://example.com/demo.git')
    git(copy(), 'config', `url.file://${remote}.insteadOf`, 'https://example.com/demo.git')
    // No network in a test: the address is judged as written, and git's rewrite takes it to a folder.
    const script = REMOTE_SCRIPT.replace('remote get-url "$m"', 'config "remote.$m.url"')
    expect(await run('', script, [copy(), sha])).toContain(`left\t${sha}`)
    git(copy(), 'push', '-q', `file://${remote}`, 'HEAD:refs/heads/topic')
    const out = await run('', script, [copy(), sha])
    expect(out).toContain('fetched\thub')
    expect(out).not.toContain('left\t')
  })
  it('a commit under a tag its remote has is elsewhere', async () => {
    const sha = commit(copy(), 'c.txt', 'three\n')
    git(copy(), 'remote', 'add', 'hub', 'https://example.com/demo.git'); git(copy(), 'config', `url.file://${remote}.insteadOf`, 'https://example.com/demo.git')
    const script = REMOTE_SCRIPT.replace('remote get-url "$m"', 'config "remote.$m.url"')
    git(copy(), 'tag', '-a', 'v1', '-m', 'v1')
    expect(await run('', script, [copy(), sha])).toContain(`left\t${sha}`)
    git(copy(), 'push', '-q', `file://${remote}`, 'v1')
    expect(await run('', script, [copy(), sha])).not.toContain('left\t')
  })
  it('a remote is asked now: a branch it dropped, or a remote that is a folder of this disk, holds nothing', async () => {
    const sha = commit(copy(), 'c.txt', 'three\n')
    git(copy(), 'remote', 'add', 'hub', 'https://example.com/demo.git')
    git(copy(), 'config', `url.file://${remote}.insteadOf`, 'https://example.com/demo.git')
    const script = REMOTE_SCRIPT.replace('remote get-url "$m"', 'config "remote.$m.url"')
    // What git keeps of a branch pushed once and deleted there since, with a fetch narrowed to another.
    git(copy(), 'config', 'remote.hub.fetch', '+refs/heads/main:refs/remotes/hub/main')
    git(copy(), 'update-ref', 'refs/remotes/hub/topic', sha)
    expect(await run('', script, [copy(), sha])).toContain(`left\t${sha}`)
    git(copy(), 'remote', 'add', 'near', source)
    git(copy(), 'update-ref', 'refs/remotes/near/topic', sha)
    expect(await run('', script, [copy(), sha])).toContain(`left\t${sha}`)
  })
})

describe('a pod is kept, with its reason, for', () => {
  it('an uncommitted change', async () => {
    write(path.join(copy(), 'a.txt'), 'changed\n')
    await kept(/demo-1\/demo has 1 uncommitted/)
  })
  it('an untracked file, and not for an ignored one', async () => {
    write(path.join(copy(), '.git', 'info', 'exclude'), 'skip.log\n')
    write(path.join(copy(), 'skip.log'), 'x')
    write(path.join(copy(), 'new file.txt'), 'x')
    await kept(/has 1 uncommitted or untracked file/)
  })
  it('a stash', async () => {
    write(path.join(copy(), 'a.txt'), 'changed\n')
    git(copy(), 'stash')
    await kept(/has a stash/)
  })
  it('an unfinished operation', async () => {
    write(path.join(copy(), '.git', 'MERGE_HEAD'), `${git(copy(), 'rev-parse', 'HEAD')}\n`)
    await kept(/unfinished git operation \(MERGE_HEAD\)/)
  })
  it('a change git was told to overlook', async () => {
    git(copy(), 'update-index', '--assume-unchanged', 'a.txt')
    await kept(/told to overlook/)
  })
  it('a commit nowhere else, though the checkout beside it holds it', async () => {
    commit(copy(), 'c.txt', 'three\n')
    git(copy(), 'push', '-q', 'origin', 'HEAD:refs/heads/topic')
    await kept(/1 commit found nowhere else/)
  })
  it('a commit whose twin differs only in whitespace', async () => {
    commit(copy(), 'c.txt', 'if x:\n  y\n')
    commit(source, 'c.txt', 'if x:\n    y\n')
    await kept(/1 commit found nowhere else/)
  })
  describe('a commit that landed otherwise, in the same second and under the same title:', () => {
    const was = lines(1, 2, 3, 4, 5, 6), mine = lines(1, 2, 'a', 'b', 5, 6)
    const beside = (text: string) => lines('top') + text
    it.each<[string, () => void]>([
      ['one line less', () => put(source, { 'f.txt': beside(lines(1, 2, 'a', 5, 6)) })],
      ['one line more', () => put(source, { 'f.txt': beside(lines(1, 2, 'a', 'b', 'c', 5, 6)) })],
      ['one line other', () => put(source, { 'f.txt': beside(lines(1, 2, 'a', 'B', 5, 6)) })],
      ['another order', () => put(source, { 'f.txt': beside(lines(1, 2, 'b', 'a', 5, 6)) })],
      ['a space more', () => put(source, { 'f.txt': beside(lines(1, 2, 'a', 'b ', 5, 6)) })],
      ['a line it removed still there', () => put(source, { 'f.txt': beside(lines(1, 2, 'a', 'b', 4, 5, 6)) })],
      ['no end to its last line', () => put(source, { 'f.txt': beside(lines(1, 2, 'a', 'b', 5) + 6) })],
    ])('%s', async (_n, landed) => {
      put(source, { 'f.txt': was, 'g.txt': was }, 'shared', T2); git(copy(), 'pull', '-q', `file://${source}`, 'main')
      put(copy(), { 'f.txt': mine })
      // Somebody's line at the top, near enough to stand around the change: nothing matches by its surroundings.
      put(source, { 'f.txt': beside(was) }, 'theirs', T2)
      landed()
      await kept(/1 commit found nowhere else \([0-9a-f]{10} landed as [0-9a-f]{10} with other lines\)/)
    })
    it('one of its files left out', async () => {
      put(copy(), { 'c.txt': 'c\n', 'd.txt': 'd\n' }); put(source, { 'c.txt': 'c\n' })
      await kept(/landed as [0-9a-f]{10} with other lines/)
    })
    it('the same lines in another file', async () => {
      put(copy(), { 'f.txt': mine }); put(source, { 'g.txt': mine })
      await kept(/1 commit found nowhere else/)
    })
    it('a file that is not text, with other bytes', async () => {
      const bytes = (n: number) => Buffer.from([0, 1, 2, 3, 0, n]).toString('latin1')
      put(copy(), { 'x.bin': bytes(1) }); put(source, { 'x.bin': bytes(2) })
      await kept(/landed as [0-9a-f]{10} with other lines/)
    })
    it('the right to run a file, which alone it changed', async () => {
      fs.chmodSync(path.join(copy(), 'a.txt'), 0o755); put(copy(), {}); put(source, { 'z.txt': 'z\n' })
      await kept(/1 commit found nowhere else/)
      delete task.pod.next_check
      fs.chmodSync(path.join(source, 'a.txt'), 0o755); put(source, {})
      expect(await closePodIfSafe('demo-1')).toBe('closed')
    })
  })
  it('a commit whose lines are there, but written by another: another second, or another title', async () => {
    put(source, { 'f.txt': lines(1, 2, 3, 4) }, 'shared', T2); git(copy(), 'pull', '-q', `file://${source}`, 'main')
    put(copy(), { 'f.txt': lines(1, 2, 'x', 3, 4) })
    put(source, { 'f.txt': lines('top', 1, 2, 3, 4) }, 'theirs', T2)
    put(source, { 'f.txt': lines('top', 1, 2, 'x', 3, 4) }, 'mine', T2)
    await kept(/1 commit found nowhere else \([0-9a-f]{10}; commits joined/)
    delete task.pod.next_check
    put(source, { 'f.txt': lines('top', 1, 2, 3, 4) }, 'back', T2); put(source, { 'f.txt': lines('top', 1, 2, 'x', 3, 4) }, 'not mine', T1)
    await kept(/1 commit found nowhere else/)
  })
  it('the second of two commits alike in all but their place, when one landed: neither is known to be it', async () => {
    const block = (a: string, b: string) => lines('p', 'q', 'r', 's', a, 't', 'u', 'v', 'w', 'x', b, 'y', 'z')
    put(source, { 'f.txt': block('off', 'off') }, 'shared', T2); git(copy(), 'pull', '-q', `file://${source}`, 'main')
    put(copy(), { 'f.txt': block('on', 'off') }); put(copy(), { 'f.txt': block('on', 'on') })
    put(source, { 'f.txt': lines('top') + block('off', 'off').replace('s\n', 'S\n').replace('x\n', 'X\n') }, 'theirs', T2)
    put(source, { 'f.txt': lines('top') + block('on', 'off').replace('s\n', 'S\n').replace('x\n', 'X\n') })
    await kept(/2 commits found nowhere else \([0-9a-f]{10} is like another one here/)
  })
  it.each([['under another hash', true], ['as itself', false]])('the same change on two branches over different text, when one landed %s', async (_n, rehashed) => {
    const own = git(copy(), 'branch', '--show-current')
    put(source, { 'f.txt': lines(1, 2, 3, 4, 5) }, 'shared', T2); git(copy(), 'pull', '-q', `file://${source}`, 'main')
    git(copy(), 'branch', 'other')
    put(source, { 'f.txt': lines(1, 'theirs', 3, 4, 5) }, 'theirs', T2); git(copy(), 'pull', '-q', `file://${source}`, 'main')
    put(copy(), { 'f.txt': lines(1, 'theirs', 3, 'mine', 5) })
    if (rehashed) { put(source, { 'z.txt': 'z\n' }, 'between', T2); land() } else git(source, 'pull', '-q', copy(), 'HEAD')
    git(copy(), 'checkout', '-q', 'other'); put(copy(), { 'f.txt': lines(1, 2, 3, 'mine', 5) }); git(copy(), 'checkout', '-q', own)
    await kept(/1 commit found nowhere else \([0-9a-f]{10} is like another one here/)
  })
  it('commits of one file that landed joined into one: the steps between are only here', async () => {
    put(copy(), { 'c.txt': lines(1, 2) }, 'first'); put(copy(), { 'c.txt': lines(1, 3) }, 'second', T2)
    put(source, { 'c.txt': lines(1, 3) }, 'joined', T2)
    await kept(/2 commits found nowhere else \(.*; commits joined into one or split as they landed are not recognized\)/)
  })
  it('a large one that never landed, and it says how far it was looked for', async () => {
    put(copy(), Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`many/${i}.txt`, 'x\n'])))
    await kept(/1 commit found nowhere else .*; they touch 101 files/)
  })
  it('a commit only a tag names, light or with a note', async () => {
    git(copy(), 'checkout', '-q', '--detach'); commit(copy(), 'c.txt', 'three\n'); git(copy(), 'tag', 'light')
    commit(copy(), 'd.txt', 'four\n'); git(copy(), 'tag', '-a', 'noted', '-m', 'a note'); git(copy(), 'checkout', '-q', 'walnut/demo-1')
    await kept(/2 commits found nowhere else/)
  })
  it('a commit on no branch', async () => {
    git(copy(), 'checkout', '-q', '--detach')
    commit(copy(), 'c.txt', 'three\n')
    await kept(/1 commit found nowhere else/)
  })
  it('a commit made in the image\'s own checkout', async () => {
    commit(seed(), 'c.txt', 'three\n')
    await kept(/~\/repos\/demo has 1 commit found nowhere else/)
  })
  it('a bare repository', async () => {
    raw('clone', '-q', '--bare', source, path.join(home, 'mirror.git'))
    await kept(/bare repository/)
  })
  it('a source that does not answer', async () => {
    failOn = 'REF=$2'
    await kept(/found nowhere else/)
  })
  it('what its own commits changed, when that cannot be read', async () => {
    put(copy(), { 'c.txt': 'c\n' }); put(source, { 'd.txt': 'd\n' }, 'theirs', T2); land()
    failOn = 'R=$1; shift\nprintf'
    await kept(/1 commit found nowhere else .*its changes could not be read/)
  })
  it('a look that fails', async () => {
    failOn = 'walk()'
    await kept(/could not be checked/)
  })
  it('files that could not be listed', async () => {
    failOn = 'ALL=$1'
    await kept(/could not be checked/)
  })
  it('a file that did not arrive as it was', async () => {
    setClosingDepsForTest({ ...world, relay: async (_h, _from, to) => { fs.writeFileSync(to, 'cut'); return { sha256: '0'.repeat(64) } } })
    await kept(/changed while it was copied/)
  })
  it('a conversation that is not on it', async () => {
    sessions.push({ id: 'aaaaaaaa-0000-4000-8000-000000000000', taskId: 'demo-1', ran: true })
    await kept(/conversation of session aaaaaaaa/)
  })
  it('an open task with a session on it', async () => {
    sessions.push({ id: 'x', taskId: 'other', ran: true })
    await kept(/"Other", which is not done/)
  })
  it('and it is told once, looked at 6 hours later, and put back to sleep', async () => {
    write(path.join(copy(), 'a.txt'), 'changed\n')
    await kept(/uncommitted/)
    expect(events).toContain('slept')
    expect(await closePodIfSafe('demo-1')).toBe('skipped')
    task.pod.next_check = '2030-05-10T11:59:00Z'
    await kept(/uncommitted/)
    expect(notices).toHaveLength(1)
  })
})

describe('when it is looked at', () => {
  it('with pods turned off too: the pod of a done task goes, by the same checks', async () => {
    setClosingDepsForTest({ ...world, config: async () => { const c = await world.config(); return { ...c, experimental: {} } } })
    write(path.join(copy(), 'draft.txt'), 'only here')
    expect(await sweepPodClosing()).toBe(1)
    expect(closed).toEqual([]); expect(task.pod.kept_reason).toBeTruthy()
    fs.rmSync(path.join(copy(), 'draft.txt')); delete task.pod.next_check
    expect(await sweepPodClosing()).toBe(1)
    expect(closed).toEqual([POD]); expect(task.pod.state).toBe('closed')
  })
  it('a task on it that cannot be read is no finished one: nothing is deleted', async () => {
    sessions = [...sessions, { id: 'c'.repeat(8), taskId: 'other', ran: true }]
    setClosingDepsForTest({ ...world, task: async (id) => { if (id === 'other') throw new Error('the store is busy'); return world.task(id) } })
    await expect(closePodIfSafe('demo-1')).rejects.toThrow('the store is busy')
    expect(closed).toEqual([])
    expect(task.pod.state).not.toBe('closed')
  })
  it('two days after its completion; a reopen calls it off', async () => {
    delete task.pod.delete_at
    await onPodTaskCompleted('demo-1')
    expect(task.pod.delete_at).toBe('2030-05-10T11:00:00.000Z')
    task.pod.kept_reason = 'x'
    task.pod.next_check = '2030-05-11T00:00:00Z'
    task.phase = 'IN_PROGRESS'
    await onPodTaskReopened('demo-1')
    for (const k of ['delete_at', 'kept_reason', 'next_check']) expect(task.pod).not.toHaveProperty(k)
    expect(await closePodIfSafe('demo-1')).toBe('skipped')
  })
  it('one asked to open again is not closed, though the cluster does not list it yet', async () => {
    inCluster = false
    task.pod.wants = 'open'
    expect(await closePodIfSafe('demo-1')).toBe('skipped')
    expect(task.pod.state).toBe('asleep')
    delete task.pod.wants
    // Asked while the cluster was being read.
    setClosingDepsForTest({ ...world, client: () => ({ status: async () => { task.pod.wants = 'open'; return { pods: [] } } }) as never })
    expect(await closePodIfSafe('demo-1')).toBe('skipped')
    expect(events).toEqual([])
  })
  it('a reopen while it is being checked wins', async () => {
    let calls = 0
    setClosingDepsForTest({ ...world, busy: async () => { if (++calls === 2) task.phase = 'IN_PROGRESS'; return null } })
    expect(await closePodIfSafe('demo-1')).toBe('skipped')
    expect(calls).toBeGreaterThanOrEqual(2)
    expect(closed).toEqual([])
  })
  it('not before its time, nor by a follower or a server whose home was handed over', async () => {
    task.pod.delete_at = '2030-05-10T13:00:00Z'
    expect(await closePodIfSafe('demo-1')).toBe('skipped')
    task.pod.delete_at = '2030-05-10T11:00:00Z'
    at.follower = true
    expect(await sweepPodClosing()).toBe(0)
    expect(await closePodIfSafe('demo-1')).toBe('skipped')
    at.follower = false
    at.stopped = true
    expect(await sweepPodClosing()).toBe(0)
    at.stopped = false
    expect(await sweepPodClosing()).toBe(1)
    expect(closed).toEqual([POD])
  })
  it('the sweep dates a completion nobody heard; a pod gone from the cluster is closed with no delete', async () => {
    delete task.pod.delete_at
    inCluster = false
    expect(await sweepPodClosing()).toBe(1)
    expect(task.pod.state).toBe('closed')
    expect(task.pod.message).toMatch(/gone from the cluster/)
    expect(closed).toEqual([])
  })
})

describe('a test run\'s pod', () => {
  const testRun = () => Object.assign(task, { plugin_only: TEST_RUN_OWNER })
  it('goes with its disk as soon as its task is done, with no look at it and none woken', async () => {
    testRun(); write(path.join(copy(), 'a.txt'), 'not committed\n')
    world.ensureAwake = async () => { throw new Error('woken') }; setClosingDepsForTest(world)
    // One stamped for days later before this rule was there, and one completed now.
    task.pod.delete_at = '2031-01-01T00:00:00Z'
    expect(await sweepPodClosing()).toBe(1)
    expect(closed).toEqual([POD])
    expect(task.pod).toMatchObject({ state: 'closed' })
    expect(events).toEqual(['closing', 'host removed', 'closed'])
    Object.assign(task.pod, { state: 'asleep', delete_at: undefined })
    await onPodTaskCompleted('demo-1')
    expect(task.pod.delete_at).toBe('2030-05-08T11:00:00.000Z')
  })
  it('stays, with its record as it was, while it is in use, on its way, or its cluster does not delete it', async () => {
    testRun(); task.pod.state = 'awake'; busy = 'its session is at work'
    expect(await closeTestRunPod('demo-1')).toBe(false)
    busy = null; task.pod.wants = 'open'
    expect(await closeTestRunPod('demo-1')).toBe(false)
    delete task.pod.wants
    sessions = [{ id: 's2', taskId: 'other', ran: true }]
    expect(await closeTestRunPod('demo-1')).toBe(false)
    sessions = []
    for (const client of [{ status: async () => { throw new Error('no answer') } }, { status: async () => ({ pods: [{ name: POD }] }), close: async () => { throw new Error('no answer') } }]) {
      setClosingDepsForTest({ ...world, client: () => client as never })
      expect(await closeTestRunPod('demo-1')).toBe(false)
    }
    expect(closed).toEqual([])
    expect(task.pod.state).toBe('awake')
  })
  it('that never opened, or whose cluster is no longer set up, leaves only its record and its row to clear', async () => {
    testRun(); task.pod.state = 'failed'; inCluster = false
    expect(await closeTestRunPod('demo-1')).toBe(true)
    expect(task.pod.state).toBe('closed')
    Object.assign(task.pod, { state: 'asleep', backend: 'left' }); inCluster = true
    expect(await closeTestRunPod('demo-1')).toBe(true)
    expect(closed).toEqual([])
    expect(events.filter((e) => e === 'host removed')).toHaveLength(2)
  })
  it('is never taken for one: a real task\'s pod is refused', async () => {
    await expect(closeTestRunPod('demo-1')).rejects.toThrow(/no test run/)
    expect(closed).toEqual([])
  })
})

describe('a pod lost with an older snapshot than its copy', () => {
  const B = { id: 'one', host: 'ctl' }
  const over = (answers: Array<object | undefined>) => {
    const asked: string[] = []
    setClosingDepsForTest({ ...world, now: () => clock += 60_000, client: () => ({
      setAside: async (n: string) => { asked.push(`aside ${n}`); return answers.shift() },
      status: async () => { const p = answers.length > 1 ? answers.shift() : answers[0]; return { pods: p ? [{ name: POD, ...p }] : [] } },
      close: async () => { asked.push('close') },
    }) as never })
    return asked
  }
  let clock = 0
  it('is gone once its cluster has it no more, and nothing deletes it here', async () => {
    const asked = over([{ state: 'closing' }, { state: 'closing' }, undefined])
    expect(await setAsideOlderPod(B, POD)).toBe(true)
    expect(asked).toEqual([`aside ${POD}`])
  })
  it('says so when it could not be set aside, and when it takes too long', async () => {
    over([{ state: 'closing' }, { state: 'failed', message: 'no tag' }])
    await expect(setAsideOlderPod(B, POD)).rejects.toThrow('no tag')
    over([{ state: 'closing' }, { state: 'closing' }])
    expect(await setAsideOlderPod(B, POD)).toBe(false)
  }, 20_000)
})

describe('a pod nothing ran in', () => {
  const b = { id: 'k', host: 'ctl' }
  it('is dropped at once when it failed to open', async () => {
    sessions = []
    delete task.pod.ready_at
    task.pod.state = 'failed'
    await dropUnusedPod(b, POD)
    expect(closed).toEqual([POD])
    expect(events).toContain('host removed')
  })
  it('is refused when it was ready, had a session, or is neither opening nor failed', async () => {
    sessions = []
    task.pod.state = 'failed'
    await expect(dropUnusedPod(b, POD)).rejects.toThrow(/may hold work/)
    delete task.pod.ready_at
    sessions = [{ id: 's', ran: false }]
    await expect(dropUnusedPod(b, POD)).rejects.toThrow(/may hold work/)
    sessions = []
    task.pod.state = 'asleep'
    await expect(dropUnusedPod(b, POD)).rejects.toThrow(/neither opening nor failed/)
    expect(closed).toEqual([])
  })
})

describe('a pod left in a cluster its open failed in', () => {
  const other = { id: 'other', host: 'ctl2' }
  it('is dropped there, and the host row of the task\'s own pod stays', async () => {
    task.pod.tried = [{ backend: 'other', why: 'no', left: true }]
    await dropTriedPod(other, task.id)
    expect(closed).toEqual([POD])
    expect(events).not.toContain('host removed')
  })
  it('is refused when none was left there, or the task\'s own pod was ready there', async () => {
    await expect(dropTriedPod(other, task.id)).rejects.toThrow(/left no pod/)
    task.pod.tried = [{ backend: 'other', why: 'no' }]
    await expect(dropTriedPod(other, task.id)).rejects.toThrow(/left no pod/)
    task.pod.tried = [{ backend: task.pod.backend, why: 'no', left: true }]
    await expect(dropTriedPod({ id: task.pod.backend, host: 'ctl' }, task.id)).rejects.toThrow(/may hold work/)
    expect(closed).toEqual([])
  })
})

describe('the verdict', () => {
  const ok = { ok: true as const, sessions: 1, files: 1, bytes: 1 }
  const a = 'a'.repeat(40), b = 'b'.repeat(40), id = 'f'.repeat(40), changed = `file\t${a}\tx\npart\t${a}\t${id}\t${id}\n`
  const scan = (body: string) => parseScan(`home\t/h\nrepo\t/h/r\n${body}end\ndone\n`)
  const there = (held: string[], exact: string[]) => ({ held: new Set(held), exact: new Set(exact), landed: new Map() })
  const none = there([], [])
  it.each([
    ['nothing on it', 'home\t/h\ndone\n', ok, true],
    ['no end', 'home\t/h\n', ok, false],
    ['a repository cut short', 'home\t/h\nrepo\t/h/r\ndone\n', ok, false],
    ['a record nobody knows', 'home\t/h\nrepo\t/h/r\nnew\t1\nend\ndone\n', ok, false],
    ['nothing kept', 'home\t/h\ndone\n', null, false],
    ['a copy that failed', 'home\t/h\ndone\n', { ok: false as const, why: 'no' }, false],
  ])('%s', (_n, out, saved, want) => { expect(closeVerdict(parseScan(out), none, saved).ok).toBe(want) })
  it('a landed twin covers itself, never what is below it', () => {
    const s = scan(`tip\t${a}\ncommit\t${a}\t${b}\ncommit\t${b}\n${changed}`)
    expect(closeVerdict(s, there([], [id]), ok).ok).toBe(false)
    expect(closeVerdict(s, there([b], [id]), ok).ok).toBe(true)
  })
  it('a change git gave no id, or a file with no change read, is not taken as landed', () => {
    const s = (more: string) => closeVerdict(scan(`tip\t${a}\ncommit\t${a}\t${b}\n${changed}${more}`), there([b], [id]), ok).ok
    expect(s('')).toBe(true)
    expect(s(`part\t${a}\t-\t-\n`)).toBe(false)
    expect(s(`file\t${a}\ty\n`)).toBe(false)
  })
  it('a history longer than was read is not taken as covered', () => {
    const s = scan(`tip\t${a}\ncommit\t${a}\t${b}\nmore\n${changed}`)
    expect(closeVerdict(s, there([], [id]), ok)).toMatchObject({ ok: false, reasons: [expect.stringContaining('not every commit')] })
    expect(closeVerdict(s, there([a], []), ok).ok).toBe(true)
  })
})

it('paths are read from words as people write them', () => {
  const got = namedPathsIn('See `~/out/a b.png`, /home/w/x.md:12, $HOME/y.txt. Not /etc/z or /home/w2/q.', '/home/w')
  expect(got).toEqual(expect.arrayContaining(['/home/w/out/a b.png', '/home/w/x.md', '/home/w/y.txt']))
  expect(namedPathsIn('/home/w2/q /srv/home/w/k', '/home/w')).toEqual([])
})

it('closing.ts alone deletes a pod', () => {
  const src = path.resolve(__dirname, '../../../src')
  const hits: string[] = []
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!/\.tsx?$/.test(e.name)) continue
      const text = fs.readFileSync(p, 'utf8')
      if (/podsClient|PodsClient/.test(text) && /\.close\(/.test(text)) hits.push(path.relative(src, p))
    }
  }
  walk(src)
  expect(hits).toEqual(['core/pods/closing.ts'])
})

describe('a pod opened again', () => {
  it('gets back what was kept, and nothing into its new checkout', async () => {
    const { restoreSaved, savedRoot } = await import('../../../src/core/pods/saved.js')
    const pod = `pod-again-${process.pid}`
    const root = savedRoot(pod)
    const put = (rel: string, text: string) => { const f = path.join(root, 'home', rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return { path: rel, bytes: text.length, sha256: crypto.createHash('sha256').update(text).digest('hex') } }
    const files = [put('.claude/projects/x/s.jsonl', 'talk'), put('tasks/t/report.md', 'report'), put('tasks/t/marina/out.mp4', 'video')]
    fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify({ version: 1, pod, task: 't', home: '/home/w', at: 'T', files }))
    try {
      const to: string[] = []
      const relay = async (from: string, dest: string) => { to.push(dest); return { sha256: crypto.createHash('sha256').update(fs.readFileSync(from)).digest('hex') } }
      expect(await restoreSaved(pod, '/home/w/tasks/t/marina', relay)).toBe(2)
      expect(to).toEqual(['/home/w/.claude/projects/x/s.jsonl', '/home/w/tasks/t/report.md'])
      await expect(restoreSaved(pod, '/x', async () => ({ sha256: 'other' }))).rejects.toThrow('did not arrive whole')
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  })
})
