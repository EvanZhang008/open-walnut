/**
 * The third word for a thread that shares a matter with an open one (experiment threads_layers,
 * src/core/org/thread-under.ts): another question of that thread's matter hangs under it as a row,
 * never merged into it and never a second card. One test per door, on invented boatyard threads;
 * each fails without its change, and each checks the switch off reads as before.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { readCardTags, type CardTag } from '../../../src/lib/card-tag.js'
import { threadsLayersFlag } from '../../../src/core/org/thread-layers-switch.js'
import { branchesAfterMerge, THREADS_LAYERS_OFF } from '../../../src/core/org/thread-layers.js'
import { branchCandidates, oneLayer, underAlready, underRefusal } from '../../../src/core/org/thread-under.js'
import { forNowAtStop } from '../../../src/core/org/thread-for-now.js'
import { CARD_STOP_LINES } from '../../../src/core/org/reply-card-stop.js'
import { findingLine, judgeInput, readJudgement, repeatCandidates, type AuditFinding, type RepeatCandidate } from '../../../src/core/org/thread-audit-rules.js'
import { joinRefusal, setJoinLater, setMergeLossless, setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { sameMatterOpenedWords, sameMatterWords } from '../../../src/core/org/thread-dup-words.js'
import { joinsDue } from '../../../src/core/org/thread-join-due.js'
import { mergeThreads, normalizeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import type { TreeThreads } from '../../../src/core/org/thread-same-subject.js'

const NODE = 'boatyard-lead'
const BY = `task:${NODE}` as const
const SID = 'sess-boatyard'
const T0 = Date.parse('2026-12-02T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()

let n = 0
const id = () => `th-${(++n).toString(16).padStart(12, 'a')}`
function thread(title: string, extra: Partial<OrgThread> = {}): OrgThread {
  const made = extra.createdAt ?? at(0)
  return { id: id(), title, state: 'answered', createdAt: made, updatedAt: extra.updatedAt ?? made, by: BY, messages: [{ id: `tm-${(++n).toString(16).padStart(12, 'b')}`, at: made, text: `${title}?`, via: 'chat', sid: SID, answer: { text: 'Answered.', at: made } }], ...extra } as OrgThread
}
const under = (p: OrgThread) => ({ id: p.id, name: p.title, by: BY, at: at(1), via: 'said' as const })
const file = (threads: OrgThread[]): ThreadsFile => normalizeThreads({ version: 1, taskId: NODE, threads }, NODE)
const card = (thread: string, more: Partial<CardTag> = {}): CardTag => ({ thread, state: 'answered', ...more })
const layersOn = () => threadsLayersFlag.set(true)

afterEach(() => { threadsLayersFlag.forget(); setOneMatter(false); setReplyTag(false); setMergeLossless(false); setJoinLater(false) })

describe('the card line reads under="th-..."', () => {
  it('only when told the switch is on; off, refused in the words it had before', () => {
    const line = 'Done.\n<walnut-card thread="th-aaaaaaaaaaa1" state="answered" under="th-aaaaaaaaaaa2"/>'
    const off = readCardTags(line)
    expect(off.cards).toEqual([])
    expect(off.errors).toEqual(['"under" is no attribute of a card line (thread, state, title, summary, merge, seen, ask, options, kind, why, since, decision, words, apart)'])
    expect(readCardTags('x\n<walnut-card thread="th-aaaaaaaaaaa1" state="answered" bogus="1"/>').errors[0]).not.toMatch(/under/)
    expect(readCardTags('x\n<walnut-card thread="th-aaaaaaaaaaa1" state="answered" bogus="1"/>', { under: true }).errors[0]).toMatch(/apart, under\)/)
  })

  it('beside a state, never with merge or apart, never itself or a non-id', () => {
    const ok = readCardTags('Done.\n<walnut-card thread="th-aaaaaaaaaaa1" state="answered" under="th-aaaaaaaaaaa2"/>', { under: true })
    expect(ok.errors).toEqual([])
    expect(ok.cards[0]).toEqual({ thread: 'th-aaaaaaaaaaa1', state: 'answered', under: 'th-aaaaaaaaaaa2' })
    for (const bad of [
      '<walnut-card thread="th-aaaaaaaaaaa1" state="answered" under="th-aaaaaaaaaaa1"/>',
      '<walnut-card thread="th-aaaaaaaaaaa1" state="answered" under="the hull one"/>',
      '<walnut-card thread="th-aaaaaaaaaaa1" state="answered" under="th-aaaaaaaaaaa2" apart="the sail loft, not the hull"/>',
      '<walnut-card thread="th-aaaaaaaaaaa1" merge="th-aaaaaaaaaaa2" under="th-aaaaaaaaaaa3"/>',
    ]) expect(readCardTags(`x\n${bad}`, { under: true }).cards, bad).toEqual([])
  })
})

describe('where a branch may go', () => {
  it('any open thread of the node, one waiting on his decision included; never itself, one of its own branches, or a closed one', () => {
    const hull = thread('Hull paint for the dinghy', { state: 'needs', ask: 'Which paint?', updatedAt: at(5) })
    const mast = thread('Mast step repair', { updatedAt: at(4) })
    const shut = thread('Old winch', { closed: { how: 'acked', at: at(2), by: 'human' } })
    const made = thread('How many coats on the keel?', { createdAt: at(6) })
    const kid = thread('Primer brand', { branchOf: under(made) })
    expect(branchCandidates([hull, mast, shut, made, kid], made).map((t) => t.id)).toEqual([hull.id, mast.id])
  })

  it('underRefusal: the store\'s own words, and off it refuses before anything is written', () => {
    const hull = thread('Hull paint for the dinghy')
    const made = thread('How many coats on the keel?')
    const shut = thread('Old winch', { closed: { how: 'acked', at: at(2), by: 'human' } })
    const f = file([hull, made, shut])
    expect(underRefusal(f, made.id, hull.id, BY, at(9))).toBe(THREADS_LAYERS_OFF)
    layersOn()
    expect(underRefusal(f, made.id, hull.id, BY, at(9))).toBeNull()
    expect(underRefusal(f, made.id, shut.id, BY, at(9))).toMatch(/is closed/)
    expect(underRefusal(f, made.id, 'th-0000000000ff', BY, at(9))).toMatch(/No thread/)
    // A merged id names the thread it went into.
    const rudder = thread('Rudder')
    const merged = mergeThreads(file([hull, made, rudder]), hull.id, made.id, BY, at(10)).file
    expect(underRefusal(merged, rudder.id, hull.id, BY, at(11))).toBeNull()
  })

  it('underAlready: a line given again names the matter its thread hangs in', () => {
    const hull = thread('Hull paint')
    const coats = thread('Coats on the keel', { branchOf: under(hull) })
    const primer = thread('Primer brand', { branchOf: under(hull) })
    expect(underAlready([hull, coats, primer], coats.id, hull.id)).toBe(true)
    expect(underAlready([hull, coats, primer], coats.id, primer.id)).toBe(true)
    expect(underAlready([hull, coats, primer], hull.id, coats.id)).toBe(false)
  })
})

describe('one layer: a parent and its branch, or two branches of one parent', () => {
  it('is read only with the switch on', () => {
    const hull = thread('Hull paint')
    const coats = thread('Coats on the keel', { branchOf: under(hull) })
    const primer = thread('Primer brand', { branchOf: under(hull) })
    const named = { id: 'tp-aaaaaaaaaaaa', name: 'Spring refit', by: BY, at: at(1), via: 'said' as const }
    const sails = thread('Sail repair', { branchOf: named })
    const ropes = thread('New halyards', { branchOf: named })
    const other = thread('Marina fees')
    const all = [hull, coats, primer, sails, ropes, other]
    expect(oneLayer(all, hull.id, coats.id)).toBe(false)
    layersOn()
    expect(oneLayer(all, hull.id, coats.id)).toBe(true)
    expect(oneLayer(all, coats.id, primer.id)).toBe(true)
    expect(oneLayer(all, sails.id, ropes.id)).toBe(true)
    expect(oneLayer(all, coats.id, sails.id)).toBe(false)
    expect(oneLayer(all, hull.id, other.id)).toBe(false)
  })
})

describe('the Stop hold offers three outcomes', () => {
  const two = () => {
    const hull = thread('Hull paint for the dinghy', { state: 'needs', ask: 'Which paint?', updatedAt: at(5) })
    const coats = { ...thread('How many coats on the keel?', { state: 'new', createdAt: at(30), updatedAt: at(30) }), forNow: at(30), messages: [{ id: 'tm-cccccccccccc', at: at(30), text: 'How many coats on the keel?', via: 'chat' as const, sid: SID }] }
    return { f: file([hull, coats]), hull, coats }
  }

  it('off: the two words and the candidates as before; the decision thread is no candidate', () => {
    setOneMatter(true); setReplyTag(true)
    const { f } = two()
    expect(forNowAtStop(f, [], SID, at(20))).toEqual([])
  })

  it('on: a thread waiting on his decision may be the parent; under places it; the hold names merge, under and apart', () => {
    setOneMatter(true); setReplyTag(true); layersOn()
    const { f, hull, coats } = two()
    const held = forNowAtStop(f, [card(coats.id)], SID, at(20))
    expect(held.map((h) => h.candidates.map((c) => c.id))).toEqual([[hull.id]])
    const words = CARD_STOP_LINES.forNow(held[0]!)
    expect(words).toContain(`${hull.id} "Hull paint for the dinghy" (waits on his decision: under only)`)
    expect(words).toMatch(/Serves its work \(how a part works[^)]*\): .*merge="th-\.\.\."/)
    expect(words).toMatch(/A separate question of it \(a second decision or piece of work\): .*under="th-\.\.\."/)
    expect(words).toMatch(/Another matter \(another thing, a person, a story\): .*apart="<why>"/)
    expect(words).not.toMatch(/thread_update/)
    // Its line's under places it.
    expect(forNowAtStop(f, [card(coats.id, { under: hull.id })], SID, at(20))).toEqual([])
    // Off, the words are exactly today's.
    expect(CARD_STOP_LINES.forNow({ thread: coats, candidates: [hull] })).toBe(`thread ${coats.id} "How many coats on the keel?" is the thread Walnut opened for his message, and your reply did not place it yet. If he is still on the work of an open thread (${hull.id} "Hull paint for the dinghy"), join it: <walnut-card thread="${coats.id}" merge="th-..."/>. If it is another subject, its own line says which: <walnut-card thread="${coats.id}" state="answered" title="..." apart="<why>"/>.`)
  })

  it('a refused merge into his decision names the branch with the switch on', () => {
    setOneMatter(true)
    const { hull, coats } = two()
    expect(joinRefusal(coats, hull, BY, false)).not.toMatch(/under=/)
    layersOn()
    expect(joinRefusal(coats, hull, BY, false)).toMatch(new RegExp(`hang ${coats.id} under it \\(under="${hull.id}" on its line, or branch_of\\)`))
  })
})

describe('the thread check knows layers', () => {
  const tree = (own: OrgThread[]): TreeThreads[] => [{ task: { id: NODE, title: 'Boatyard lead' }, threads: own }]
  const pairOf = (own: OrgThread[]) => repeatCandidates(NODE, tree(own), T0 + 3_600_000).map((c) => c.key).sort()

  it('never pairs a parent with its branch or two branches of one parent; off, as before', () => {
    // Each card names the others (the strongest nomination), so every pair is a candidate by rule.
    const [hull, coats, primer, twin] = [thread('Hull paint'), thread('Coats on the keel'), thread('Primer brand'), thread('Paint again')]
    const names = (t: OrgThread, ...others: OrgThread[]) => ({ ...t, reply: `See ${others.map((o) => o.id).join(' and ')}.` })
    const own = [names(hull, coats, primer), { ...names(coats, primer), branchOf: under(hull) }, { ...primer, branchOf: under(hull) }]
    expect(pairOf(own).length).toBe(3)
    layersOn()
    expect(pairOf(own)).toEqual([])
    // A thread outside the layer still pairs.
    expect(pairOf([...own, names(twin, hull, coats, primer)]).length).toBe(3)
  })

  it('the repeat notice names both calls and which is for what; off, only the merge', () => {
    const f: AuditFinding = { kind: 'repeat', key: 'repeat:a+b', thread: { id: 'th-aaaaaaaaaaa1', title: 'Coats on the keel', state: 'answered', taskId: NODE }, other: { id: 'th-aaaaaaaaaaa2', title: 'Hull paint', state: 'answered', taskId: NODE }, why: 'both about the hull' }
    const off = findingLine(f, false)
    expect(off).toMatch(/Merge: thread_update \{"id":"th-aaaaaaaaaaa1","merge_into":"th-aaaaaaaaaaa2"\}/)
    expect(off).not.toMatch(/branch_of/)
    layersOn()
    const on = findingLine(f, false)
    expect(on).toContain('): thread_update {"id":"th-aaaaaaaaaaa1","merge_into":"th-aaaaaaaaaaa2"}')
    expect(on).toContain('A separate question of it (a second decision or piece of work): thread_update {"id":"th-aaaaaaaaaaa1","branch_of":"th-aaaaaaaaaaa2"}')
    // Across tasks a branch cannot go (it is node-local): only the merge.
    expect(findingLine({ ...f, other: { ...f.other!, taskId: 'yard-crew' } }, false)).not.toMatch(/branch_of/)
  })

  it('the turn end\'s judge is asked a fourth word only when it is passed, and reads it only then', () => {
    const c = { key: 'k', a: { thread: thread('Hull paint'), taskId: NODE }, b: { thread: thread('Coats'), taskId: NODE }, why: 'meaning', score: 0 } as RepeatCandidate
    expect(judgeInput([c], 'M')).not.toMatch(/BRANCH/)
    expect(judgeInput([c], 'M', { branch: true })).toMatch(/SAME\|BRANCH\|DIFFERENT\|UNSURE/)
    expect(readJudgement('1 BRANCH: a follow-up of the paint job', 1)).toEqual([null])
    expect(readJudgement('1 BRANCH: a follow-up of the paint job', 1, { branch: true })).toEqual([{ verdict: 'branch', reason: 'a follow-up of the paint job' }])
  })
})

describe('the card check\'s words name the branch on this node', () => {
  it('off and across tasks, as before', () => {
    const c = { id: 'th-aaaaaaaaaaa2', title: 'Hull paint' }
    expect(sameMatterWords(c, 'one job', false)).not.toMatch(/branch_of/)
    expect(sameMatterWords(c, 'one job', false, true)).toContain('send it again with branch_of "th-aaaaaaaaaaa2" and separate_reason')
    expect(sameMatterWords({ ...c, taskId: 'yard-crew' }, 'one job', false, true)).not.toMatch(/branch_of/)
    expect(sameMatterOpenedWords({ id: 'th-aaaaaaaaaaa1', title: 'Coats' }, c, 'one job')).not.toMatch(/branch_of/)
    expect(sameMatterOpenedWords({ id: 'th-aaaaaaaaaaa1', title: 'Coats' }, c, 'one job', true)).toContain('A separate question of it (a second decision or piece of work): thread_update {"id":"th-aaaaaaaaaaa1","branch_of":"th-aaaaaaaaaaa2"}')
  })
})

describe('a merge never loses the moving card\'s summary', () => {
  const pair = () => {
    const kept = thread('Hull paint', { reply: 'Two coats of the white, dry by Friday.', replyAt: at(10) })
    const moving = thread('Coats on the keel', { createdAt: at(20), reply: 'The keel takes three coats: it sits in water.', replyAt: at(25) })
    return { f: file([kept, moving]), kept, moving }
  }

  it('a node\'s merge carries it with threads_merge_lossless on, newer first; off, and his own merge, as before', () => {
    const { f, kept, moving } = pair()
    expect(mergeThreads(f, moving.id, kept.id, BY, at(30)).thread.reply).toBe('Two coats of the white, dry by Friday.')
    setMergeLossless(true)
    const carried = mergeThreads(f, moving.id, kept.id, BY, at(30)).thread.reply!
    expect(carried.startsWith('The keel takes three coats: it sits in water.')).toBe(true)
    expect(carried).toContain('Two coats of the white, dry by Friday.')
    expect(mergeThreads(f, moving.id, kept.id, 'human', at(30)).thread.reply).toBe('Two coats of the white, dry by Friday.')
  })

  it('a merge he asked for is his own: nothing carried', () => {
    setMergeLossless(true)
    const kept = thread('Hull paint', { reply: 'Two coats of the white, dry by Friday.', replyAt: at(10) })
    const moving = { ...thread('Coats on the keel', { createdAt: at(20), reply: 'The keel takes three coats: it sits in water.', replyAt: at(25) }), messages: [{ id: 'tm-eeeeeeeeeeee', at: at(20), text: 'Put the keel one with the hull one, please', via: 'chat' as const, sid: SID, answer: { text: 'Done.', at: at(21) } }] }
    const f = file([kept, moving])
    expect(mergeThreads(f, moving.id, kept.id, BY, at(30), { userWords: 'Put the keel one with the hull one, please' }).thread.reply).toBe('Two coats of the white, dry by Friday.')
  })

  it('a result he already acknowledged never goes above the kept card\'s summary: its earlier note, or the summary of a card with none', () => {
    setMergeLossless(true)
    const kept = thread('Hull paint', { reply: 'Two coats of the white, dry by Friday.', replyAt: at(10) })
    const acked = thread('Coats on the keel', { createdAt: at(20), reply: 'The keel takes three coats: it sits in water.', replyAt: at(25), ackedAt: at(26) })
    const primer = thread('Keel primer', { createdAt: at(20), reply: 'Epoxy primer under the keel paint.', replyAt: at(25) })
    const known = { ...primer, known: { through: primer.messages[0]!.id, by: 'human' as const, at: at(27) } }
    for (const moving of [acked, known]) {
      const reply = mergeThreads(file([kept, moving]), moving.id, kept.id, BY, at(30)).thread.reply!
      expect(reply.startsWith('Two coats of the white, dry by Friday.'), reply).toBe(true)
      expect(reply).toContain(moving.reply!)
      // No summary on the kept card: the result is kept as its summary, never dropped (review 2026-12-02).
      const bare = thread('Hull paint', {})
      expect(mergeThreads(file([bare, moving]), moving.id, bare.id, BY, at(30)).thread.reply).toBe(moving.reply)
    }
    // Acknowledged before a newer result was written: that newer one is news, and goes on top.
    const newer = thread('Keel coats', { createdAt: at(20), reply: 'Now four coats: the yard found blisters.', replyAt: at(28), ackedAt: at(26) })
    expect(mergeThreads(file([kept, newer]), newer.id, kept.id, BY, at(30)).thread.reply!.startsWith('Now four coats')).toBe(true)
  })
})

describe('a join that waited ends once the thread is a branch of its target', () => {
  it('given up as branched, never merged', () => {
    setOneMatter(true); setJoinLater(true); layersOn()
    const hull = thread('Hull paint', { state: 'answered' })
    const coats = { ...thread('Coats on the keel', { branchOf: under(hull) }), joinAfter: { into: hull.id, at: at(3), by: BY } }
    const due = joinsDue(file([hull, coats]), at(9))!
    expect(due.made).toEqual([])
    expect(due.dropped.map((d) => d.reason)).toEqual(['branched'])
    expect(due.file.threads.find((t) => t.id === coats.id)?.mergedInto).toBeUndefined()
  })
})

describe('a parent merged into its own branch leaves no branch out of its layer', () => {
  it('the branch is the parent now and its siblings hang under it', () => {
    const hull = thread('Hull paint')
    const coats = thread('Coats on the keel', { branchOf: under(hull) })
    const primer = thread('Primer brand', { branchOf: under(hull) })
    const after = mergeThreads(file([hull, coats, primer]), hull.id, coats.id, BY, at(40)).file
    const byId = new Map(after.threads.map((t) => [t.id, t] as const))
    expect(byId.get(coats.id)!.branchOf).toBeUndefined()
    expect(byId.get(primer.id)!.branchOf).toMatchObject({ id: coats.id, by: BY, via: 'said' })
    expect(branchesAfterMerge(after.threads, hull.id, coats.id)).toEqual(after.threads)
  })
})
