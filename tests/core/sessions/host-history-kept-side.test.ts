/**
 * The version beside a kept copy (src/core/sessions/host-history-kept-disk.ts keptVersionOnDisk): a
 * read whose copy on disk does not load in time still asks the host with that copy's version, so the
 * host answers `same` or what was added, not the whole answer.
 *
 * When the event loop is held for seconds (after a machine wakes, for example), a copy's load can
 * outlast the 1 s it gets (DISK_LOAD_MS). A read that then asks with no version makes the host answer
 * whole, up to several MB, for readSessionHistoryTail and readSessionHistory alike, though the copy is
 * on disk ("host history read asked without its copy on disk: the load was not done in time").
 *
 * Both ends are real in one process, joined by a caller that carries each call as JSON and counts
 * the characters of each answer (what crosses the link).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-kept-side'))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const hostRows = new Map<string, Record<string, unknown>>()
vi.mock('../../../src/core/session-tracker.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getSessionByClaudeId: async (sid: string) => hostRows.get(sid) ?? null,
}))
/** While set, each load of a copy holds the loop this long once it has begun (a wake's stalls). */
const hold = vi.hoisted(() => ({ ms: 0, lateMs: 0, sideSays: undefined as string | undefined, sideGone: false }))
vi.mock('../../../src/core/sessions/host-history-kept-disk.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/sessions/host-history-kept-disk.js')>()
  return {
    ...real,
    loadKeptAnswer: (host: string, key: string) => {
      const load = real.loadKeptAnswer(host, key)
      if (hold.ms > 0) {
        const ms = hold.ms
        setImmediate(() => { const until = Date.now() + ms; while (Date.now() < until) { /* the loop is held */ } })
      }
      // Set: the load ends this much later (the loop free meanwhile).
      return hold.lateMs > 0 ? new Promise<void>((resolve) => setTimeout(resolve, hold.lateMs)).then(() => load) : load
    },
    // Set: the side record names this version, whatever copy is beside it.
    // `sideGone`: it cannot be read this once (a write under way, no descriptor left).
    keptVersionOnDisk: async (host: string, key: string) => (hold.sideGone ? null : hold.sideSays ?? real.keptVersionOnDisk(host, key)),
  }
})

import { CLAUDE_HOME, WALNUT_HOME } from '../../../src/constants.js'
import { encodeProjectPath, readSessionHistory, readSessionHistoryTail, _resetHistoryCacheForTesting } from '../../../src/core/session-history.js'
import { _resetHistoryPagesForTests } from '../../../src/core/session-history-pages.js'
import { _resetHostHistoryReadsForTesting, noteHostReadsHistory, setHostHistoryCaller } from '../../../src/core/sessions/host-history-reads.js'
import { flushKeptAnswers, keptVersionOnDisk, KEPT_SIDE_FORMAT, pruneKeptAnswers, saveKeptAnswer, _resetKeptAnswersForTesting } from '../../../src/core/sessions/host-history-kept-disk.js'
import { versionOfValueJson } from '../../../src/core/sessions/host-history-delta.js'
import { copyMayShow, historyCopyToShow } from '../../../src/core/sessions/history-copy-first.js'
import { FRESH_ANSWER_MS, _setFreshAnswerMsForTesting } from '../../../src/core/sessions/host-history-inflight.js'
import { createHostSessionRoutes } from '../../../src/core/session-channel/host-routes.js'
import { StartBundles } from '../../../src/core/session-channel/host-port.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'

const HOST = 'devbox'
const CWD = '/tmp/host-history-kept-side-project'
const routes = createHostSessionRoutes({
  enabled: async () => true, runner: async () => ({}) as never, bundles: new StartBundles(), channel: () => null,
  emit: () => {}, enqueue: async () => {}, spillDir: path.join(os.tmpdir(), 'host-history-kept-side-prompts'),
  owns: async () => true,
})
const sent: Array<{ member: string; known: boolean; kind?: string; version?: string; chars: number }> = []
async function wireCaller(_host: string, body: { member: string; args: unknown[]; read?: { known?: string } }): Promise<unknown> {
  const entry: (typeof sent)[number] = { member: body.member, known: !!body.read?.known, chars: 0 }
  sent.push(entry)
  const r = await routes.call('POST', '/host-api/sessions/call', JSON.parse(JSON.stringify(body)))
  const wire = JSON.stringify(r.body)
  entry.chars = wire.length
  const a = JSON.parse(wire) as { ok: boolean; value?: { k?: string; version?: string }; error?: string }
  entry.kind = a.value?.k
  entry.version = a.value?.version
  if (a.ok !== true) throw new Error(`${body.member}: ${a.error ?? 'refused'}`)
  return a.value
}
const link = () => sent.reduce((n, s) => n + s.chars, 0)

const line = (o: Record<string, unknown>) => JSON.stringify(o)
const transcriptPath = (sid: string) => path.join(CLAUDE_HOME as string, 'projects', encodeProjectPath(CWD), `${sid}.jsonl`)
function turn(sid: string, i: number, pad: number): string[] {
  const at = new Date(Date.UTC(2026, 11, 12, 6, 0, 0) + i * 2000)
  return [
    line({ type: 'user', uuid: `${sid.slice(-2)}u${i}`, parentUuid: i ? `${sid.slice(-2)}a${i - 1}` : null, timestamp: at.toISOString(), message: { role: 'user', content: `question ${i}` } }),
    line({ type: 'assistant', uuid: `${sid.slice(-2)}a${i}`, parentUuid: `${sid.slice(-2)}u${i}`, timestamp: new Date(at.getTime() + 1000).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: `answer ${i} ${'a'.repeat(pad)}` }] } }),
  ]
}
/** A transcript of about `bytes`, in turns of about 4 KB. */
async function writeTranscript(sid: string, bytes: number): Promise<number> {
  const turns = Math.ceil(bytes / 4200)
  await fsp.mkdir(path.dirname(transcriptPath(sid)), { recursive: true })
  await fsp.writeFile(transcriptPath(sid), Array.from({ length: turns }, (_, i) => turn(sid, i, 4000)).flat().join('\n') + '\n')
  return turns
}
async function restartLeader(): Promise<void> {
  setHostHistoryCaller(null)
  await flushKeptAnswers()
  await _resetHostHistoryReadsForTesting({ restartOnly: true })
  _resetHistoryPagesForTests()
  _resetHistoryCacheForTesting()
  noteHostReadsHistory(HOST, 'answers')
  setHostHistoryCaller(wireCaller)
}
const cacheDir = () => path.join(WALNUT_HOME as string, 'cache', 'host-answers')
async function names(): Promise<string[]> {
  return (await fsp.readdir(cacheDir()).catch(() => [] as string[])).sort()
}

beforeEach(async () => {
  await fsp.rm(CLAUDE_HOME as string, { recursive: true, force: true })
  _resetJudgeOfForTesting()
  _resetHistoryCacheForTesting()
  _resetHistoryPagesForTests()
  await _resetHostHistoryReadsForTesting()
  sent.length = 0
  hold.ms = 0
  hostRows.clear()
  noteHostReadsHistory(HOST, 'answers')
  setHostHistoryCaller(wireCaller)
  // Each read here is asked of the host (its transcript moves with no turn's events).
  _setFreshAnswerMsForTesting(0)
})
afterEach(() => {
  _setFreshAnswerMsForTesting(FRESH_ANSWER_MS)
  hold.ms = 0
  hold.lateMs = 0
  hold.sideSays = undefined
  hold.sideGone = false
  setHostHistoryCaller(null)
})

function session(n: number): string {
  const sid = `70000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
  hostRows.set(sid, { claudeSessionId: sid, cwd: CWD, taskId: `t-${n}`, project: 'Acme', status: 'idle', judge: 'host' })
  noteHostJudged(sid, HOST)
  return sid
}

// The three reads of the Mac's wake, by reader and size of the whole answer.
const READS = [
  { name: 'tail, about 958 KB', bytes: 940 * 1024, read: (sid: string) => readSessionHistoryTail(sid, CWD, HOST, undefined, 4 * 1024 * 1024, { poll: true }) },
  { name: 'history, about 621 KB', bytes: 610 * 1024, read: (sid: string) => readSessionHistory(sid, CWD, HOST, undefined, { skipSubagents: true }) },
  { name: 'history, about 9.8 MB in pages', bytes: 9600 * 1024, read: (sid: string) => readSessionHistory(sid, CWD, HOST, undefined, { skipSubagents: true }) },
] as const

describe('a read whose copy on disk does not load in time asks with the version beside it', () => {
  READS.forEach((r, i) => {
    for (const grew of [false, true]) {
      it(`${r.name}${grew ? ', the file grown by a turn' : ''}: with the loop held 1.5 s during the load, the host answers ${grew ? 'what was added' : 'same'}`, async () => {
        const sid = session(i * 2 + (grew ? 2 : 1))
        const turns = await writeTranscript(sid, r.bytes)
        const first = await r.read(sid)
        const whole = link()
        expect(first?.length).toBeGreaterThan(0)
        await restartLeader()
        if (grew) await fsp.appendFile(transcriptPath(sid), turn(sid, turns, 4000).join('\n') + '\n')
        sent.length = 0
        hold.ms = 1500
        const again = await r.read(sid)
        hold.ms = 0
        const asks = sent.filter((s) => s.member !== 'readNextPage' && s.member !== 'cancelRead')
        console.log(`LINK ${r.name}${grew ? ' grown' : ''}: whole ${whole} chars, after the restart ${link()} chars, ${JSON.stringify(asks.map((s) => [s.known, s.kind]))}`)
        expect(asks[0]?.known).toBe(true)
        expect(asks.map((s) => s.kind)).toEqual([grew ? 'delta' : 'same'])
        expect(again?.length).toBe((first?.length ?? 0) + (grew ? 2 : 0))
        expect(link()).toBeLessThan(whole / 4)
      }, 120_000)
    }
  })
})

describe('a host\'s `same` about the side record\'s version is taken only with a copy of that version', () => {
  it('a copy that loads as another version is not the answer: the read asks again whole', async () => {
    const sid = session(20)
    const turns = await writeTranscript(sid, 200 * 1024)
    const read = () => readSessionHistory(sid, CWD, HOST, undefined, { skipSubagents: true })
    const first = await read()
    const asked = sent.filter((s) => s.member === 'readSessionHistory').at(-1)!
    expect(asked.kind).toBe('full')
    // The copy on disk moves on a turn (the host's file grew); the file is then put back as it was.
    const text = await fsp.readFile(transcriptPath(sid), 'utf8')
    await fsp.appendFile(transcriptPath(sid), turn(sid, turns, 4000).join('\n') + '\n')
    _resetHistoryCacheForTesting()
    expect((await read())?.length).toBe((first?.length ?? 0) + 2)
    await restartLeader()
    await fsp.writeFile(transcriptPath(sid), text)
    // The side record names the version the host holds now; the copy beside it is the later one.
    hold.sideSays = asked.version
    hold.lateMs = 1500
    sent.length = 0
    const again = await read()
    hold.lateMs = 0
    expect(again?.length).toBe(first?.length)
    const asks = sent.filter((s) => s.member !== 'readNextPage' && s.member !== 'cancelRead')
    expect(asks.map((s) => [s.known, s.kind])).toEqual([[true, 'same'], [false, 'full']])
  }, 120_000)
})

// 2026-12-12 review of the refusal kept per copy (host-history-kept.ts vouchedCopy): it was kept for
// a side record that could not be read too, so one busy moment refused a good copy until the next
// restart; and it kept the copy's version where vouchedOnDisk reads the side record's, so an open
// went on cutting its read to wait for a copy that is refused.
describe('a copy refused for its side record', () => {
  it('a side record not read on one ask is read on the next; one naming another copy stays refused and is not waited for', async () => {
    const sid = session(30)
    await writeTranscript(sid, 200 * 1024)
    const first = await readSessionHistory(sid, CWD, HOST, undefined, { skipSubagents: true })
    expect(first?.length).toBeGreaterThan(0)
    const record = hostRows.get(sid) as never
    await restartLeader()
    hold.sideGone = true
    expect(await historyCopyToShow(sid, record, HOST, true)).toBeUndefined()
    hold.sideGone = false
    expect((await historyCopyToShow(sid, record, HOST, true))?.length).toBe(first?.length)
    expect(await copyMayShow(sid, record, HOST, true)).toBe(true)

    await restartLeader()
    hold.sideSays = 'the-version-of-another-copy'
    expect(await historyCopyToShow(sid, record, HOST, true)).toBeUndefined()
    expect(await copyMayShow(sid, record, HOST, true)).toBe(false)
  }, 120_000)
})

describe('the side record never lets another copy pass as the one it names', () => {
  const KEY = 'sid-side\u0000readSessionHistoryTail\u0000[]'
  const copyOf = async (text: string) => {
    const value = { text }
    const json = JSON.stringify(value)
    return { version: await versionOfValueJson(json), chars: json.length, wire: { k: 'v' as const, value } }
  }
  beforeEach(async () => { await _resetKeptAnswersForTesting({ files: true }) })

  it('written after its copy: names the version the copy holds', async () => {
    const copy = await copyOf('one')
    saveKeptAnswer(HOST, KEY, copy)
    await flushKeptAnswers()
    expect((await names()).map((n) => path.extname(n))).toEqual(['.jsonl', '.ver'])
    const side = JSON.parse(await fsp.readFile(path.join(cacheDir(), (await names())[1]!), 'utf8'))
    expect(side).toMatchObject({ f: KEPT_SIDE_FORMAT, version: copy.version })
    expect(await keptVersionOnDisk(HOST, KEY)).toBe(copy.version)
  })

  it('a crash between the copy and its side record: the side record of the copy before does not match', async () => {
    saveKeptAnswer(HOST, KEY, await copyOf('one'))
    await flushKeptAnswers()
    const [copyName, sideName] = await names()
    const oldSide = await fsp.readFile(path.join(cacheDir(), sideName!), 'utf8')
    await _resetKeptAnswersForTesting()
    saveKeptAnswer(HOST, KEY, await copyOf('two, a longer answer'))
    await flushKeptAnswers()
    // As if the process died after the copy's write: the side record is still the old one.
    await fsp.writeFile(path.join(cacheDir(), sideName!), oldSide)
    await _resetKeptAnswersForTesting()
    expect(copyName).toBeDefined()
    expect(await keptVersionOnDisk(HOST, KEY)).toBeNull()
  })

  it('a copy written again under an old side record (an older Walnut, which ignores side records) does not match it', async () => {
    saveKeptAnswer(HOST, KEY, await copyOf('one'))
    await flushKeptAnswers()
    const [copyName] = await names()
    const file = path.join(cacheDir(), copyName!)
    // The same size, written whole again (a new file in its place), with other rows.
    const text = await fsp.readFile(file, 'utf8')
    await fsp.rm(file)
    await fsp.writeFile(file, text.replace('one', 'eno'))
    await _resetKeptAnswersForTesting()
    expect(await keptVersionOnDisk(HOST, KEY)).toBeNull()
  })

  it('a copy that only looks like the one named (same size, inode and end, another version in its head) does not match it', async () => {
    const copy = await copyOf('one, with rows long enough that the end is not the head'.repeat(200))
    saveKeptAnswer(HOST, KEY, copy)
    await flushKeptAnswers()
    const [copyName] = await names()
    const file = path.join(cacheDir(), copyName!)
    const text = await fsp.readFile(file, 'utf8')
    // Written in place (the inode kept, as one used again would be): only the head's stamp differs.
    const other = copy.version.replace(/^./, (c) => (c === 'A' ? 'B' : 'A'))
    const fh = await fsp.open(file, 'r+')
    await fh.write(text.replace(copy.version, other), 0, 'utf8')
    await fh.close()
    await _resetKeptAnswersForTesting()
    expect(await keptVersionOnDisk(HOST, KEY)).toBeNull()
  })

  it('no side record (every copy a server before this one wrote), or one that cannot be read: none', async () => {
    saveKeptAnswer(HOST, KEY, await copyOf('one'))
    await flushKeptAnswers()
    const [, sideName] = await names()
    await _resetKeptAnswersForTesting()
    await fsp.writeFile(path.join(cacheDir(), sideName!), '{"f":1,"version":')
    expect(await keptVersionOnDisk(HOST, KEY)).toBeNull()
    await fsp.writeFile(path.join(cacheDir(), sideName!), JSON.stringify({ f: KEPT_SIDE_FORMAT + 1, version: 'x' }))
    expect(await keptVersionOnDisk(HOST, KEY)).toBeNull()
    await fsp.rm(path.join(cacheDir(), sideName!))
    expect(await keptVersionOnDisk(HOST, KEY)).toBeNull()
  })

  it('a copy with no side record still serves a read as before: the read waits for the copy and asks with its version', async () => {
    const sid = session(9)
    await writeTranscript(sid, 200 * 1024)
    await readSessionHistory(sid, CWD, HOST, undefined, { skipSubagents: true })
    await restartLeader()
    for (const name of await names()) if (name.endsWith('.ver')) await fsp.rm(path.join(cacheDir(), name))
    sent.length = 0
    await readSessionHistory(sid, CWD, HOST, undefined, { skipSubagents: true })
    expect(sent.map((s) => [s.known, s.kind])).toEqual([[true, 'same']])
  }, 60_000)

  it('a side record whose copy went (an older Walnut pruned it) is pruned too', async () => {
    saveKeptAnswer(HOST, KEY, await copyOf('one'))
    await flushKeptAnswers()
    const [copyName] = await names()
    await fsp.rm(path.join(cacheDir(), copyName!))
    await pruneKeptAnswers()
    expect(await names()).toEqual([])
  })
})
