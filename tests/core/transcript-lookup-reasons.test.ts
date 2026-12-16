/**
 * Every "cannot be told" of a transcript lookup (src/core/transcript-lookup.ts) names its reason.
 *
 * 2026-12-16: on a host's own service every resume probe of its own sessions answered "could not be
 * told" in 0 to 1 ms (323 lines on clouddev in three days): the link refused '__local__' at once and
 * the lookup's catch swallowed why, so nobody could tell a refusal here from a host that answered.
 * One case per reason: a new reason fails here until it has a case, and the lookup has no unknown
 * that is not one of them (a bare `return undefined` there fails the source check).
 */
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const dial = vi.hoisted(() => ({ link: (): Promise<unknown> => Promise.reject(new Error('unset')) }))
vi.mock('../../src/core/hosts/link.js', () => ({ linkTarget: () => ({}), link: () => dial.link() }))
vi.mock('../../src/core/config-manager.js', () => ({ getConfig: async () => ({}) }))

import { lookupTranscript, TRANSCRIPT_UNKNOWN_REASONS, type LookupLink, type TranscriptUnknownNote, type TranscriptUnknownReason } from '../../src/core/transcript-lookup.js'
import { DaemonFileReader } from '../../src/core/daemon-file-reader.js'

const SID = '8b6dc196-0000-4000-8000-000000000002'
const CWD = '/home/me/repo'
// A made-up transcripts root: the lookup only names it in its commands to the fake link.
const ROOT = '/srv/fixture-home/cli-config/projects'
const OWN = `${ROOT}/-home-me-repo/${SID}.jsonl`
const KEPT = `${ROOT}/-home-me-repo/${SID}.walnut-archive.json`

type Wire = { stat?: Record<string, { ok: boolean; exists?: boolean }>; find?: { ok: boolean; files?: string[] }; throws?: string }
function fake(w: Wire): LookupLink {
  return {
    send: async (cmd, params) => {
      if (w.throws) throw new Error(w.throws)
      if (cmd === 'fs.stat') return w.stat?.[String(params.path)] ?? { ok: true, exists: false }
      if (cmd === 'fs.find') return w.find ?? { ok: true, files: [] }
      return { ok: false }
    },
  }
}
const rootThere = { [ROOT]: { ok: true, exists: true } }

type RunInput = { wire?: Wire; open?: () => Promise<LookupLink>; cwd?: string; find?: boolean; scoped?: boolean; timeoutMs?: number }
async function run(o: RunInput) {
  const note: TranscriptUnknownNote = {}
  const found = await lookupTranscript({
    open: o.open ?? (async () => fake(o.wire ?? {})), roots: [ROOT], sessionId: SID,
    cwd: o.cwd ?? CWD, timeoutMs: o.timeoutMs ?? 1_000, find: o.find ?? true, scoped: o.scoped, note,
  })
  return { path: found, note }
}

const LONG_CWD = '/x/' + 'a'.repeat(260)
const CASES: Record<TranscriptUnknownReason, RunInput> = {
  'long-cwd': { cwd: LONG_CWD, find: false },
  'no-link': { open: async () => { throw new Error('other_hosts_need_mac') } },
  'root-unseen': { wire: { stat: { [ROOT]: { ok: true, exists: false } } } },
  'stat-failed': { wire: { stat: { ...rootThere, [OWN]: { ok: false } } } },
  'archive-kept': { wire: { stat: { ...rootThere, [KEPT]: { ok: true, exists: true } } } },
  'find-failed': { wire: { stat: rootThere, find: { ok: false } } },
  'no-answer': { wire: { throws: 'daemon command timeout: fs.stat (1000ms)' } },
  'scoped-miss': { wire: { stat: rootThere }, find: false, scoped: true },
}

describe('a transcript lookup that cannot tell says why', () => {
  it('has one case for every reason, and every reason has its words', () => {
    expect(Object.keys(CASES).sort()).toEqual(Object.keys(TRANSCRIPT_UNKNOWN_REASONS).sort())
    expect(Object.values(TRANSCRIPT_UNKNOWN_REASONS).filter((words) => words.length < 20)).toEqual([])
  })

  it.each(Object.entries(CASES) as Array<[TranscriptUnknownReason, RunInput]>)('%s', async (why, input) => {
    const r = await run(input)
    expect(r.path).toBeUndefined()
    expect(r.note.why).toBe(why)
  })

  it('names the refusal of a link that could not be had', async () => {
    expect((await run(CASES['no-link'])).note.detail).toBe('other_hosts_need_mac')
  })

  it('a scoped reader that cannot see the root still finds its own transcript at its own path', async () => {
    const r = await run({ wire: { stat: { [ROOT]: { ok: true, exists: false }, [OWN]: { ok: true, exists: true } } } })
    expect(r).toEqual({ path: OWN, note: {} })
  })

  it('a long cwd asks the find: a copy found is found, none found is unknown', async () => {
    const hit = `${ROOT}/-x-aaaa-1f2e/${SID}.jsonl`
    expect((await run({ cwd: LONG_CWD, wire: { find: { ok: true, files: [hit] } } })).path).toBe(hit)
    expect((await run({ cwd: LONG_CWD })).note.why).toBe('long-cwd')
  })

  // 2026-12-16 review: a host's follower link answers another Walnut's transcript as absent, so a
  // miss at its own path through it is never an absence; the find refuses another Walnut's outright.
  it('a scoped reader: an own-path miss is unknown, never absent; found stays found; the find still proves absence', async () => {
    expect(await run({ wire: { stat: rootThere }, find: false, scoped: true })).toEqual({ path: undefined, note: { why: 'scoped-miss' } })
    expect((await run({ wire: { stat: { ...rootThere, [OWN]: { ok: true, exists: true } } }, find: false, scoped: true })).path).toBe(OWN)
    expect(await run({ wire: { stat: rootThere }, scoped: true })).toEqual({ path: null, note: {} })
    expect(await run({ wire: { stat: rootThere }, find: false })).toEqual({ path: null, note: {} })
  })

  it('every command gets what is left of one deadline, and a spent deadline is no-answer', async () => {
    const given: number[] = []
    const slow: LookupLink = {
      send: async (cmd, params, ms) => {
        given.push(ms ?? -1)
        await new Promise((r) => setTimeout(r, 30))
        return cmd === 'fs.stat' && params.path === ROOT ? { ok: true, exists: true } : cmd === 'fs.find' ? { ok: true, files: [] } : { ok: true, exists: false }
      },
    }
    const r = await run({ open: async () => slow, timeoutMs: 80 })
    // The deadline, not a failed command, ended it: the commands it gave out never added up past it.
    expect(r.note).toEqual({ why: 'no-answer', detail: "no answer within the lookup's 80 ms" })
    expect(given[0]).toBeLessThanOrEqual(80)
    for (let i = 1; i < given.length; i++) expect(given[i]).toBeLessThan(given[i - 1]!)
  })

  it('proven absent and found leave no reason', async () => {
    expect(await run({ wire: { stat: rootThere } })).toEqual({ path: null, note: {} })
    expect(await run({ wire: { stat: { ...rootThere, [OWN]: { ok: true, exists: true } } } })).toEqual({ path: OWN, note: {} })
  })

  it('the lookup has no unknown outside its named reasons', () => {
    const text = fs.readFileSync(path.resolve(__dirname, '../../src/core/transcript-lookup.ts'), 'utf8')
    const body = text.slice(text.indexOf('export async function lookupTranscript'))
    expect(body).not.toMatch(/return undefined\b/)
    const named = [...new Set([...body.matchAll(/unknown\('([a-z-]+)'/g)].map((m) => m[1]))].sort()
    expect(named).toEqual(Object.keys(TRANSCRIPT_UNKNOWN_REASONS).sort())
  })
})

describe('the reader bounds the dial by the lookup deadline and passes the reason on', () => {
  // A dial that is not bounded never answers, so this test would outlast its own timeout.
  it('a dial that never comes is no-link within the deadline, not a wait for ever', async () => {
    dial.link = () => new Promise(() => {})
    const note: TranscriptUnknownNote = {}
    expect(await new DaemonFileReader('clouddev').probeSessionPath(SID, CWD, 50, note)).toBeUndefined()
    expect(note.why).toBe('no-link')
    expect(note.detail).toMatch(/within/)
  })

  it('a link refused at once is no-link with its words', async () => {
    dial.link = () => Promise.reject(new Error('This needs your Mac, which is not answering right now.'))
    const note: TranscriptUnknownNote = {}
    expect(await new DaemonFileReader('clouddev').ownSessionPath(SID, CWD, 1_000, note)).toBeUndefined()
    expect(note).toEqual({ why: 'no-link', detail: 'This needs your Mac, which is not answering right now.' })
  })
})
