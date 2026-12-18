/**
 * A host's `same` is answered with the copy it is about, whatever the kept store does after the
 * read checked for that copy (src/core/sessions/host-history-ask.ts readOnHost).
 *
 * 2026-12-18: a history read threw `undefined is not an object (evaluating 'e.diskUsedAt')`. The
 * read checked that its kept copy was still there (askHostRead, `stillKept` or `keepHeld`), and then,
 * a turn of the microtask queue later, read it again with `kept.get(key)!`. Anything that runs in
 * that turn (another read's answer kept under a full budget, whose fit drops this copy) leaves the
 * read holding nothing, and the history route answered the error.
 *
 * Both ends are real in one process, joined by a caller that carries each call as JSON. The drop is
 * the budget's fit for another read's answer, queued from the store's own reads after the host
 * answered, so it lands in the turn after the check.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-history-same-copy-gone'))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const hostRows = new Map<string, Record<string, unknown>>()
vi.mock('../../../src/core/session-tracker.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getSessionByClaudeId: async (sid: string) => hostRows.get(sid) ?? null,
}))
/** While set, each load of a copy from disk ends this much later (past the 1 s a read waits for it). */
const disk = vi.hoisted(() => ({ lateMs: 0 }))
vi.mock('../../../src/core/sessions/host-history-kept-disk.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/sessions/host-history-kept-disk.js')>()
  return {
    ...real,
    loadKeptAnswer: (host: string, key: string) => {
      const load = real.loadKeptAnswer(host, key)
      return disk.lateMs > 0 ? new Promise<void>((resolve) => setTimeout(resolve, disk.lateMs)).then(() => load) : load
    },
  }
})

import { CLAUDE_HOME } from '../../../src/constants.js'
import { encodeProjectPath, readSessionHistory, _resetHistoryCacheForTesting } from '../../../src/core/session-history.js'
import { _resetHistoryPagesForTests } from '../../../src/core/session-history-pages.js'
import { _resetHostHistoryReadsForTesting, noteHostReadsHistory, setHostHistoryCaller } from '../../../src/core/sessions/host-history-reads.js'
import { kept } from '../../../src/core/sessions/host-history-kept.js'
import { flushKeptAnswers } from '../../../src/core/sessions/host-history-kept-disk.js'
import { FRESH_ANSWER_MS, _setFreshAnswerMsForTesting } from '../../../src/core/sessions/host-history-inflight.js'
import { createHostSessionRoutes } from '../../../src/core/session-channel/host-routes.js'
import { StartBundles } from '../../../src/core/session-channel/host-port.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'

const HOST = 'devbox'
const SID = '71000000-0000-4000-8000-0000000000e1'
const CWD = '/tmp/host-history-same-copy-gone-project'
const routes = createHostSessionRoutes({
  enabled: async () => true, runner: async () => ({}) as never, bundles: new StartBundles(), channel: () => null,
  emit: () => {}, enqueue: async () => {}, spillDir: path.join(os.tmpdir(), 'host-history-same-copy-gone-prompts'),
  owns: async () => true,
})

const sent: Array<{ member: string; known: boolean; kind?: string }> = []
/** Runs once the host's answer is in, before the leader sees it (what else this leader does meanwhile). */
let onAnswer: (() => void) | null = null
async function wireCaller(_host: string, body: { member: string; args: unknown[]; read?: { known?: string } }): Promise<unknown> {
  const entry: (typeof sent)[number] = { member: body.member, known: !!body.read?.known }
  sent.push(entry)
  const r = await routes.call('POST', '/host-api/sessions/call', JSON.parse(JSON.stringify(body)))
  const a = JSON.parse(JSON.stringify(r.body)) as { ok: boolean; value?: { k?: string }; error?: string }
  entry.kind = a.value?.k
  if (a.ok !== true) throw new Error(`${body.member}: ${a.error ?? 'refused'}`)
  if (onAnswer) { const run = onAnswer; onAnswer = null; run() }
  return a.value
}
const asks = () => sent.filter((s) => s.member !== 'readNextPage' && s.member !== 'cancelRead').map((s) => [s.known, s.kind])

const line = (o: Record<string, unknown>) => JSON.stringify(o)
const transcriptPath = () => path.join(CLAUDE_HOME as string, 'projects', encodeProjectPath(CWD), `${SID}.jsonl`)
function turn(i: number): string[] {
  const at = new Date(Date.UTC(2026, 11, 18, 2, 0, 0) + i * 2000)
  return [
    line({ type: 'user', uuid: `su${i}`, parentUuid: i ? `sa${i - 1}` : null, timestamp: at.toISOString(), message: { role: 'user', content: `question ${i}` } }),
    line({ type: 'assistant', uuid: `sa${i}`, parentUuid: `su${i}`, timestamp: new Date(at.getTime() + 1000).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: `answer ${i} ${'a'.repeat(2_000)}` }] } }),
  ]
}
async function writeTranscript(turns: number): Promise<void> {
  await fsp.mkdir(path.dirname(transcriptPath()), { recursive: true })
  await fsp.writeFile(transcriptPath(), Array.from({ length: turns }, (_, i) => turn(i)).flat().join('\n') + '\n')
}
const read = () => readSessionHistory(SID, CWD, HOST, undefined, { skipSubagents: true })
async function restartLeader(): Promise<void> {
  setHostHistoryCaller(null)
  await flushKeptAnswers()
  await _resetHostHistoryReadsForTesting({ restartOnly: true })
  _resetHistoryPagesForTests()
  _resetHistoryCacheForTesting()
  noteHostReadsHistory(HOST, 'answers')
  setHostHistoryCaller(wireCaller)
}
/** The key of the whole history's kept answer. */
const historyKey = (): string => kept.keys().find((k) => k.startsWith(`${SID}\u0000readSessionHistory\u0000`))!

/**
 * From now on, each look into the kept store (`peek`, how a read checks for its copy) queues the
 * budget's fit for another read's answer (all but that one dropped): the drop lands in the next turn
 * of the microtask queue, the turn between the check and whatever the read does after it.
 */
function dropAfterEachCheck(): void {
  const peek = kept.peek.bind(kept)
  vi.spyOn(kept, 'peek').mockImplementation((key) => {
    queueMicrotask(() => { kept.fit(0, 0, 'budget', 'another read') })
    return peek(key)
  })
}

beforeEach(async () => {
  await fsp.rm(CLAUDE_HOME as string, { recursive: true, force: true })
  _resetJudgeOfForTesting()
  _resetHistoryCacheForTesting()
  _resetHistoryPagesForTests()
  await _resetHostHistoryReadsForTesting()
  sent.length = 0
  onAnswer = null
  disk.lateMs = 0
  hostRows.clear()
  hostRows.set(SID, { claudeSessionId: SID, cwd: CWD, taskId: 't-1', project: 'Acme', status: 'idle', judge: 'host' })
  noteHostJudged(SID, HOST)
  noteHostReadsHistory(HOST, 'answers')
  setHostHistoryCaller(wireCaller)
  // Each read here is asked of the host: an answer of moments ago standing for the next is tested apart.
  _setFreshAnswerMsForTesting(0)
})
afterEach(async () => {
  vi.restoreAllMocks()
  _setFreshAnswerMsForTesting(FRESH_ANSWER_MS)
  disk.lateMs = 0
  onAnswer = null
  setHostHistoryCaller(null)
  await _resetHostHistoryReadsForTesting()
})

describe('a `same` whose kept copy the budget drops after the read checked for it', () => {
  it('a copy kept in memory: the read answers the copy the host confirmed, and asks nothing more', async () => {
    await writeTranscript(20)
    const first = await read()
    expect(first.length).toBe(40)
    _resetHistoryCacheForTesting()
    sent.length = 0
    onAnswer = dropAfterEachCheck
    const again = await read()
    vi.restoreAllMocks()
    expect(asks()).toEqual([[true, 'same']])
    expect(again).toEqual(first)
  })

  it('a copy still loading from disk after a restart: the read answers the copy once loaded, never a partial one', async () => {
    await writeTranscript(20)
    const first = await read()
    await restartLeader()
    // The copy loads after the 1 s a read waits for it: the read asks with the version beside it.
    disk.lateMs = 1_500
    sent.length = 0
    onAnswer = dropAfterEachCheck
    const again = await read()
    vi.restoreAllMocks()
    expect(asks()).toEqual([[true, 'same']])
    expect(again).toEqual(first)
  }, 30_000)

  it('another version kept while the ask was out is not the answer to that `same`: the read asks again whole', async () => {
    await writeTranscript(20)
    const first = await read()
    _resetHistoryCacheForTesting()
    sent.length = 0
    // Before the read sees the host's `same`, its key holds another answer (one the host never confirmed to it).
    onAnswer = () => {
      const key = historyKey()
      const e = kept.peek(key)!
      kept.set(key, { ...e, version: 'not-the-asked-version', value: [{ ...first[0]!, text: 'not the host\'s row' }] }, 10)
    }
    const again = await read()
    expect(asks()).toEqual([[true, 'same'], [false, 'full']])
    expect(again).toEqual(first)
  })
})

describe('the class: no reader of the kept store assumes an entry is there', () => {
  // `kept.get(key)!` or `kept.peek(key) as KeptAnswer` after any wait (an await, a callback, a turn of
  // the queue) reads an entry the budget, the idle drop or a reset may have let go of. Each module that
  // uses the store checks what it got.
  it('no `kept.get(...)` or `kept.peek(...)` result is asserted present', () => {
    const dir = path.join(__dirname, '../../../src')
    const files = (fs.readdirSync(dir, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts'))
      .map((f) => path.join(dir, f))
      .filter((f) => f.endsWith(path.join('sessions', 'host-history-kept.ts')) || fs.readFileSync(f, 'utf8').includes('host-history-kept.js\''))
    expect(files.length).toBeGreaterThanOrEqual(4)
    const found: string[] = []
    for (const f of files) {
      fs.readFileSync(f, 'utf8').split('\n').forEach((text, i) => {
        if (/(?<![.\w])kept\.(get|peek)\([^)]*\)\s*(!|as\s)/.test(text)) found.push(`${path.relative(dir, f)}:${i + 1}: ${text.trim()}`)
      })
    }
    expect(found).toEqual([])
  })
})
