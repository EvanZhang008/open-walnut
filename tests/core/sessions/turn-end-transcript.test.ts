/**
 * The one read of a session's tail its turn-end readers share (src/core/sessions/turn-end-transcript.ts).
 *
 * 2026-12-15 02:02Z, the Mac: one phase change of a task grew the server 322 MB inside the request
 * watch (session-hooks/builtins.ts session-request-watch): each reader of the session's last words
 * built the whole tail projection (a 4 MB window parsed into rows) on its own, and a read that ran
 * out of time was built a second time beside the first. Pinned here: readers that ask together share
 * one build; it reads a short tail first and the 4 MB tail only when the short one was cut before what
 * the readers read; a build that answered is not kept; a newer turn end reads anew; and the ratchet at
 * the bottom: who in src/ may build a tail projection at all. Invented garden rows.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { TURN_END_SHORT_BYTES, _setTurnEndBuildForTesting, endHeld, turnEndTranscript } from '../../../src/core/sessions/turn-end-transcript.js'
import { noteTurnEnd } from '../../../src/core/sessions/turn-ends.js'
import type { SessionTranscript } from '../../../src/core/session-projection.js'

type Row = { role: string; text: string; kind?: string }
const said = (text: string): Row => ({ role: 'assistant', text })
const his = (text: string): Row => ({ role: 'user', text })
const tool = (text: string): Row => ({ role: 'assistant', text, kind: 'tool' })
const transcript = (messages: Row[], truncated: boolean) => ({ version: 1, sessionId: 's', exportedAt: '', truncated, messages }) as unknown as SessionTranscript

/** A short tail that holds the last turn, the reply before it, and rows ahead of both. */
const HELD = [his('a'), said('one'), his('b'), said('two'), his('c'), said('Bed 3 is sown.'), his('water bed 4'), tool('Bash'), said('Bed 4 is watered.')]

const builds: Array<{ sid: string; tailBytes?: number }> = []
let answer: (sid: string, tailBytes?: number) => Promise<SessionTranscript>
/** The history the projection read, as the builder tells it (onHistory); undefined: not told. */
let historyShape: { messages: number; windowed: boolean; tail: number } | undefined
beforeEach(() => {
  builds.length = 0
  historyShape = undefined
  answer = async () => transcript(HELD, true)
  _setTurnEndBuildForTesting(async (sid, opts) => {
    builds.push({ sid, ...(opts.tailBytes !== undefined ? { tailBytes: opts.tailBytes } : {}) })
    if (historyShape) opts.onHistory?.(historyShape)
    return answer(sid, opts.tailBytes)
  })
})
afterEach(() => { _setTurnEndBuildForTesting(null) })

describe('the rows a short tail must hold (endHeld)', () => {
  it('his message that opened the last turn, and a reply said before it, past the rows the edge may cut', () => {
    expect(endHeld(HELD)).toBe(true)
    // No reply before the opening: a turn that said nothing would fall back to rows not read.
    expect(endHeld([his('water bed 4'), tool('Bash'), said('Bed 4 is watered.')])).toBe(false)
    // The reply before it sits where the read's edge may have cut it.
    expect(endHeld([said('cut?'), his('b'), said('two'), his('water bed 4'), said('Bed 4 is watered.')])).toBe(false)
    // An interrupt marker opens no turn.
    expect(endHeld([...HELD, his('[Request interrupted by user]')])).toBe(true)
    expect(endHeld([])).toBe(false)
  })
})

describe('turnEndTranscript', () => {
  it('readers that ask together after the noted turn end share one build of the short tail', async () => {
    noteTurnEnd('s1', Date.now() - 1_000); noteTurnEnd('s2', Date.now() - 1_000)
    const got = await Promise.all([turnEndTranscript('s1'), turnEndTranscript('s1'), turnEndTranscript('s1'), turnEndTranscript('s2')])
    expect(builds).toEqual([{ sid: 's1', tailBytes: TURN_END_SHORT_BYTES }, { sid: 's2', tailBytes: TURN_END_SHORT_BYTES }])
    expect(got[0]!.messages).toEqual(HELD)
    expect(got[1]!.messages).toEqual(HELD)
    // Each reader its own rows: one that changes its copy changes no other's.
    expect(got[0]).not.toBe(got[1])
    got[0]!.messages.length = 0
    expect(got[1]!.messages).toEqual(HELD)
  })

  it('the 4 MB tail only for a short read cut before what the readers read; a whole history read short is never read again', async () => {
    answer = async (_sid, tailBytes) => transcript(tailBytes ? HELD.slice(-3) : HELD, true)
    expect((await turnEndTranscript('s1')).messages).toEqual(HELD)
    expect(builds).toEqual([{ sid: 's1', tailBytes: TURN_END_SHORT_BYTES }, { sid: 's1' }])
    builds.length = 0
    // Not truncated: the transcript fit in the short tail, so its rows are the whole history.
    answer = async () => transcript(HELD.slice(-3), false)
    expect((await turnEndTranscript('s2')).messages).toEqual(HELD.slice(-3))
    expect(builds).toEqual([{ sid: 's2', tailBytes: TURN_END_SHORT_BYTES }])
  })

  it('a short read cut by the row cap, not the byte window, is the wide read: the wide tail is not read', async () => {
    // The projection keeps the last 100 messages: a short read that parsed more than that (past the
    // edge) keeps the same 100 rows a 4 MB read keeps, even when they hold no reply before the turn.
    const quiet = [his('water bed 4'), tool('Bash'), tool('Bash')]
    answer = async () => transcript(quiet, true)
    historyShape = { messages: 104, windowed: true, tail: 100 }
    expect((await turnEndTranscript('s1')).messages).toEqual(quiet)
    expect(builds).toEqual([{ sid: 's1', tailBytes: TURN_END_SHORT_BYTES }])
    // Fewer than the cap plus the edge: the byte window cut it, so the wide tail is read.
    builds.length = 0
    historyShape = { messages: 103, windowed: true, tail: 100 }
    await turnEndTranscript('s2')
    expect(builds).toEqual([{ sid: 's2', tailBytes: TURN_END_SHORT_BYTES }, { sid: 's2' }])
  })

  it('a reader that passes notBefore (the Stop check, an asker mid-turn) never joins a build begun before it', async () => {
    let release!: (t: SessionTranscript) => void
    answer = () => new Promise((r) => { release = r })
    // A build begun in the middle of the turn (an approval's asker), before this turn's last reply was written.
    const midTurn = turnEndTranscript('s5', { notBefore: Date.now() })
    const begun = Date.now()
    answer = async () => transcript(HELD, true)
    // The Stop check later in the same turn: its floor is after the build began.
    const stop = turnEndTranscript('s5', { notBefore: begun + 1 })
    expect(builds).toHaveLength(2)
    expect((await stop).messages).toEqual(HELD)
    release(transcript([], false))
    expect((await midTurn).messages).toEqual([])
    // A floor no later than the build's start joins it.
    builds.length = 0
    answer = () => new Promise((r) => { release = r })
    const a = turnEndTranscript('s6', { notBefore: Date.now() - 1_000 })
    const b = turnEndTranscript('s6', { notBefore: Date.now() - 1_000 })
    expect(builds).toHaveLength(1)
    release(transcript(HELD, true))
    expect((await a).messages).toEqual((await b).messages)
  })

  it('a session with no turn end noted (a chat lane, an embedded or taskless session) never joins without a floor of its own', async () => {
    let release!: (t: SessionTranscript) => void
    answer = () => new Promise((r) => { release = r })
    // An approval's asker, mid-turn, before the turn's summary was written.
    const asker = turnEndTranscript('s7', { notBefore: Date.now() })
    answer = async () => transcript(HELD, true)
    // The turn's end: its triage noted nothing, so no floor is known.
    const atEnd = turnEndTranscript('s7')
    expect(builds).toHaveLength(2)
    expect((await atEnd).messages).toEqual(HELD)
    release(transcript([], false))
    await asker
  })

  it('a reader of the last row takes the short read; a reader of the turn never joins it, but it joins the turn\'s', async () => {
    // The short tail holds the last row, not the reply before the turn: a turn reader reads the 4 MB tail.
    answer = async (_sid, tailBytes) => transcript(tailBytes ? HELD.slice(-2) : HELD, true)
    noteTurnEnd('s8', Date.now() - 1_000)
    expect((await turnEndTranscript('s8', { need: 'last' })).messages).toEqual(HELD.slice(-2))
    expect(builds).toEqual([{ sid: 's8', tailBytes: TURN_END_SHORT_BYTES }])
    builds.length = 0
    let release!: (t: SessionTranscript) => void
    answer = () => new Promise((r) => { release = r })
    const last = turnEndTranscript('s8', { need: 'last' })
    answer = async (_sid, tailBytes) => transcript(tailBytes ? HELD.slice(-2) : HELD, true)
    // A turn reader beside the last-row build in flight: a build of its own (its short read, then its wide one).
    const turn = turnEndTranscript('s8')
    expect(builds).toHaveLength(2)
    // A last-row reader joins a whole-turn build in flight.
    const again = turnEndTranscript('s8', { need: 'last' })
    expect(builds).toHaveLength(2)
    expect((await turn).messages).toEqual(HELD)
    expect(builds).toEqual([{ sid: 's8', tailBytes: TURN_END_SHORT_BYTES }, { sid: 's8', tailBytes: TURN_END_SHORT_BYTES }, { sid: 's8' }])
    expect((await again).messages).toEqual(HELD)
    release(transcript(HELD.slice(-2), true))
    expect((await last).messages).toEqual(HELD.slice(-2))
  })

  it('readLastTurn and readLastTurnWroteWords pass their floor: a phase edge mid-turn never quotes a build begun before it', async () => {
    const { readLastTurn, readLastTurnWroteWords } = await import('../../../src/core/sessions/session-request-notify.js')
    noteTurnEnd('s9', Date.now() - 60_000)
    let release!: (t: SessionTranscript) => void
    answer = () => new Promise((r) => { release = r })
    // A build begun earlier in the turn, before the agent wrote its summary and set its phase.
    const early = turnEndTranscript('s9', { notBefore: Date.now() })
    const begun = Date.now()
    const withSummary = [...HELD, said('Summary: beds 1 to 4 are done.')]
    answer = async () => transcript(withSummary, true)
    const edge = readLastTurn('s9', { notBefore: begun + 1 })
    const wrote = readLastTurnWroteWords('s9', { notBefore: begun + 1 })
    expect((await edge)?.words?.text).toBe('Summary: beds 1 to 4 are done.')
    expect(await wrote).toBe(true)
    expect(builds.length).toBeGreaterThanOrEqual(2)
    release(transcript(HELD, true))
    await early
  })

  it('a build that answered is not kept: the next reader builds anew (a Stop check reads a rewritten reply)', async () => {
    await turnEndTranscript('s1')
    await turnEndTranscript('s1')
    expect(builds).toHaveLength(2)
  })

  it('a build begun before the session\'s newest turn end is not joined, and a failed one is not shared past its end', async () => {
    let release!: (t: SessionTranscript) => void
    answer = () => new Promise((r) => { release = r })
    const first = turnEndTranscript('s3')
    noteTurnEnd('s3', Date.now() + 1)
    answer = async () => transcript(HELD, true)
    const second = turnEndTranscript('s3')
    expect(builds).toHaveLength(2)
    release(transcript([], true))
    expect((await second).messages).toEqual(HELD)
    await first
    builds.length = 0
    noteTurnEnd('s4', Date.now() - 1_000)
    answer = async () => { throw new Error('host gone') }
    await expect(turnEndTranscript('s4')).rejects.toThrow('host gone')
    answer = async () => transcript(HELD, true)
    expect((await turnEndTranscript('s4')).messages).toEqual(HELD)
    expect(builds).toHaveLength(2)
  })
})

/**
 * Ratchet: every module in src/ that builds a session's tail projection, and why. A reader of a turn
 * end's last words reads through turnEndTranscript (one shared short read), never its own build: a new
 * caller fails here until it says why it needs a build of its own.
 */
const BUILDERS: Record<string, string> = {
  'src/core/session-projection.ts': 'the builder itself',
  'src/core/sessions/turn-end-transcript.ts': 'the one shared turn-end read, and the thread answers\' pages (answerPage: the same short tail, bounded older windows)',
  'src/core/org/reflection/context.ts': 'the reflection duty reads a chat for its report, once per run',
  'src/core/routines/offline-run.ts': 'a routine run reads the whole conversation it ran (full)',
  'src/web/routes/api-v1.ts': 'answers a client that asked for the transcript',
  'src/web/routes/session-transcript-relay.ts': 'answers the companion\'s relay for a client',
  'src/web/routes/maintenance.ts': 'the repair of saved tails reads a stopped session\'s tail again, one session at a time, when asked (sessions/archive-sender-repair.ts)',
}
/** The last-words readers: each reads through turnEndTranscript. */
const LAST_WORDS_READERS = ['src/core/sessions/session-request-notify.ts', 'src/core/sessions/reply-language-stop.ts', 'src/core/approvals/asker-context.ts']

const ROOT = path.resolve(__dirname, '../../..')
function tsFiles(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`
    return e.isDirectory() ? tsFiles(rel) : e.name.endsWith('.ts') ? [rel] : []
  })
}

describe('ratchet: who builds a tail projection', () => {
  it('only the modules listed, each with its reason; the last-words readers read the shared turn-end read', () => {
    const found = tsFiles('src').filter((f) => /\bbuildSessionTranscript\(/.test(fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/^\s*(\*|\/\/).*$/gm, '')))
    expect(found.sort()).toEqual(Object.keys(BUILDERS).sort())
    for (const f of LAST_WORDS_READERS) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
      expect(src, `${f} reads the turn end's shared read`).toMatch(/\bturnEndTranscript\(/)
    }
    // The thread answers page through answerPage (the short tail, windows that stop at the turn its rows begin in).
    expect(fs.readFileSync(path.join(ROOT, 'src/core/org/thread-answers.ts'), 'utf8')).toMatch(/\banswerPage\(/)
  })
})

/**
 * Ratchet: the edge readers that run in the middle of a turn, or for sessions whose triage notes no end,
 * name their floor. A call of readLastTurn, readLastWords or readLastTurnWroteWords in these modules
 * without `notBefore` fails here (2026-12-15 review: a phase edge from task_update could join a build an
 * approval's asker began earlier in the turn and quote words from before the summary just written).
 */
const FLOORED = ['src/core/session-hooks/builtins.ts', 'src/core/sessions/report-phase.ts']
describe('ratchet: edge readers pass notBefore', () => {
  it('every last-words read in the edge hooks names its floor', () => {
    for (const f of FLOORED) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/^\s*(\*|\/\/).*$/gm, '')
      const calls = [...src.matchAll(/\b(readLastTurn|readLastWords|readLastTurnWroteWords)\(([^;]*?)\);?\n/g)]
      expect(calls.length, f).toBeGreaterThan(0)
      for (const c of calls) expect(c[2], `${f}: ${c[0].trim()}`).toMatch(/notBefore/)
    }
  })
})
