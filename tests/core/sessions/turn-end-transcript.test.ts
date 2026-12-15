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
  it('readers that ask together share one build of the short tail', async () => {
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
  'src/core/sessions/turn-end-transcript.ts': 'the one shared turn-end read',
  'src/core/org/thread-answers.ts': 'pages back through a chat by time for the thread answers, not a last-words read',
  'src/core/org/reflection/context.ts': 'the reflection duty reads a chat for its report, once per run',
  'src/core/routines/offline-run.ts': 'a routine run reads the whole conversation it ran (full)',
  'src/web/routes/api-v1.ts': 'answers a client that asked for the transcript',
  'src/web/routes/session-transcript-relay.ts': 'answers the companion\'s relay for a client',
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
  })
})
