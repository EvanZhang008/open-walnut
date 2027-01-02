/**
 * No thread and no message leaves the store for its age or for how many there are: it may hold his
 * words or an answer that stand nowhere else. Until 2027-01-01 a closed thread was deleted a week after its
 * close, and past 200 on a node sooner.
 *
 * Two halves. What the store does: cards closed 8 and 30 days ago and 205 closed ones live through
 * ordinary writes, the pass over closed threads, a restart, a file changed outside, and a card made
 * again under an old one's id, on the files and on the database. And the source: every place that
 * takes a thread, a message or a reply out of a list, and every DELETE, is on a list with its reason.
 * A new one fails here: say on the list where the words it takes away still stand, or keep them.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-never-deleted'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _forgetThreadsSyncForTesting, _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

const DAY = 24 * 3600_000
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString()
const idOf = (n: number) => `th-${n.toString(16).padStart(12, '0')}`
const card = (n: number, closedDays?: number): OrgThread => ({
  id: idOf(n), title: `Bed ${n}`, titled: true, state: closedDays === undefined ? 'working' : 'answered', createdAt: ago(40), updatedAt: ago(closedDays ?? 39), by: 'human',
  messages: [{ id: `tm-${n.toString(16).padStart(12, '0')}`, at: ago(40), text: `Which mulch for bed ${n}?`, via: 'chat', answer: { text: `Straw for bed ${n}.`, at: ago(39) }, readAt: ago(38) }],
  ...(closedDays === undefined ? {} : { closed: { how: 'acked', at: ago(closedDays), by: 'human' } }),
} as OrgThread)

describe.each([['the threads files', false], ['the database', true]] as const)('a closed thread stays stored, on %s', (_name, onDb) => {
  const NODE = `vp-beds-${onDb ? 'db' : 'json'}`
  const file = path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`)
  const stored = async () => ((await store.storedThreads(NODE)).stored as ThreadsFile).threads
  const words = (t: OrgThread) => t.messages.map((m) => [m.id, m.text, m.answer?.text])
  const all = [card(1), card(2, 8), card(3, 30), ...Array.from({ length: 205 }, (_, i) => card(100 + i, 1))]
  const OLD = [idOf(2), idOf(3)]
  /** Every one still stored with its words, the two past their week out of sight. */
  const whole = async (why: string) => {
    const now = new Map((await stored()).map((t) => [t.id, t]))
    for (const t of all) expect(now.get(t.id) && words(now.get(t.id)!), `${why}: ${t.id}`).toEqual(words(t))
    const seen = (await store.readThreads(NODE)).threads.map((t) => t.id)
    expect(seen.filter((id) => OLD.includes(id)), `${why}: out of sight`).toEqual([])
    expect(all.filter((t) => !OLD.includes(t.id) && !seen.includes(t.id)), `${why}: in sight`).toEqual([])
  }
  const restart = async () => {
    closeThreadsDb()
    _forgetThreadsSyncForTesting()
    _resetThreadsBackendForTesting(onDb)
    expect(await useThreadsDb()).toBe(onDb)
  }

  beforeAll(async () => {
    await fsp.mkdir(path.dirname(file), { recursive: true })
    _setThreadsExportEveryForTesting(0)
    await restart()
    await fsp.writeFile(file, JSON.stringify({ version: 1, taskId: NODE, threads: all }))
  })
  afterAll(async () => {
    _resetThreadsBackendForTesting(undefined)
    _setThreadsExportEveryForTesting(undefined)
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })

  it('through a read, every kind of ordinary write, the pass over closed threads and a restart', async () => {
    await whole('as taken in')
    await store.patchThread(NODE, idOf(1), { title: 'Bed by the wall' }, 'human')
    await whole('a card changed')
    await store.fileThreadMessage(NODE, { text: 'How deep for the bulbs?', via: 'chat', at: new Date().toISOString() })
    await whole('a card opened')
    await store.patchThread(NODE, idOf(1), { close: 'acked' }, 'human')
    await whole('a card closed')
    await store.markClosedThreads()
    await whole('the pass')
    await restart()
    await whole('a restart')
  })

  it('a write by the id of one out of sight finds none, as before, and leaves it as it is', async () => {
    await expect(store.patchThread(NODE, idOf(2), { title: 'Bed again' }, 'human')).rejects.toMatchObject({ status: 404 })
    await whole('a write by its id')
  })

  it('the file on disk holds every one, and one an older build dropped them from takes none from the database', async () => {
    const onDisk = JSON.parse(await fsp.readFile(file, 'utf8')) as ThreadsFile
    expect(OLD.filter((id) => !onDisk.threads.some((t) => t.id === id))).toEqual([])
    if (!onDb) return
    await fsp.writeFile(file, JSON.stringify({ ...onDisk, threads: onDisk.threads.filter((t) => !OLD.includes(t.id)) }))
    await whole('the file changed outside')
  })

  it('a card made again under the id of one out of sight keeps what that one held', async () => {
    const again = { ...card(2), messages: [{ id: 'tm-0000000000ff', at: ago(0), text: 'And bark for bed 2?', via: 'chat' as const }] } as OrgThread
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [...cur.threads, again] }, out: null }))
    const now = (await store.readThreads(NODE)).threads.find((t) => t.id === idOf(2))!
    expect(now.messages.map((m) => m.text)).toEqual(['Which mulch for bed 2?', 'And bark for bed 2?'])
  })
})

/** A thread, message or reply list put together with some left out: how many such lines a file has, and why none loses a word. */
const TAKES: Record<string, [number, string]> = {
  'held-thread-model.ts': [1, 'the line "You answered: ..." Walnut wrote on an item whose answer he took back; his own words are in the item'],
  'merge-message.ts': [1, 'the note a merge wrote, as the merge is taken back'],
  'thread-change-undo.ts': [3, 'a split or a move taken back: each message is on the card it goes home to'],
  'thread-decision-pairs.ts': [1, 'one decision asked twice: the two are one reply with the words of both, kept in the step\'s own record for its way back'],
  'thread-home.ts': [2, 'a message goes home as a merge is taken back; the other is a list for reading the steps of merges'],
  'thread-layers.ts': [1, 'read only: which cards hang beside one'],
  'thread-one-shape-once.ts': [1, 'the same words twice on one card: one copy stays, the record of the step holds the other for its way back'],
  'thread-requests-also.ts': [1, 'read only: the card as a turn could read it'],
  'thread-requests-replies.ts': [3, 'a reply moved to another Request; a question stored early whose every word stands in the one that waits; a merge\'s copy of a summary that says it again'],
  'thread-swept-back.ts': [3, 'a message that stands on another card, left out of one that comes back; a card it put back, still just as it wrote it, as that write is taken back (two lines)'],
  'thread-unmerge.ts': [3, 'a merge taken back: each message and reply goes home to its own card'],
  'threads-merge.ts': [1, 'read only: the messages to add'],
  'threads-model.ts': [3, 'a card that arrives in the place of its own pointer or copy, whose words it takes; a message split out to a card of its own (two lines)'],
  'threads-store.ts': [3, 'a move that could not finish: the copy goes, the card stays where it was; nothing was written to the copy since (the third only reads: what is out of sight)'],
  'threads-sync.ts': [1, 'the same card twice in one file: the first stays'],
  'threads-week.ts': [3, 'what is in sight, and a named card a write left as it was: the write puts the rest back'],
  'undecided-write.ts': [1, 'a question that goes back to the card it came from'],
  'organize/guards.ts': [1, 'read only: what a write is compared with'],
}
/** Lines that only read or count: no list they make is written. */
const READS: Record<string, number> = {
  'ack-of-answered.ts': 1, 'ask-named-again.ts': 1, 'ask-taken.ts': 1, 'ask-threads.ts': 1, 'reflection/day-words.ts': 1, 'reply-card-decision.ts': 1, 'reply-part-answers.ts': 1,
  'request-records.ts': 1, 'thread-capture-said.ts': 2, 'thread-decision-pairs.ts': 1, 'thread-decision-waits.ts': 1, 'thread-kept-fields.ts': 1, 'thread-merged-record.ts': 2, 'thread-one-shape-back.ts': 1,
  'thread-one-shape-run.ts': 5, 'thread-one-shape-steps.ts': 2, 'thread-parents.ts': 1, 'thread-placed-list.ts': 1, 'thread-reply-follow.ts': 1, 'thread-reply.ts': 2, 'thread-report-ask.ts': 1, 'thread-swept-find.ts': 1, 'thread-unmerge.ts': 2,
  'turn-arrivals.ts': 1, 'turn-words.ts': 1,
}
const PUT = /\b(?:threads|messages|replies): [^;]*?\.filter\(/
const OUT = /= [\w.!]*\b(?:threads|messages|replies)\.filter\(\((\w)\) => (?:!\w+\.has\(\1(?:\.id)?\)|!\w+\.includes\(\1(?:\.id)?\)|\1\.id !== |\1 !== )/
const DIR = path.resolve(import.meta.dirname, '../../../src/core/org')
const src = (name: string) => fs.readFileSync(path.join(DIR, name), 'utf8')
const sources = (fs.readdirSync(DIR, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => f.split(path.sep).join('/'))

describe('every place that takes a thread or a message out', () => {
  it('is on the list with its reason', () => {
    const found: Record<string, number> = {}
    for (const f of sources) for (const line of src(f).split('\n')) if (!/^\s*(\*|\/\/)/.test(line) && (PUT.test(line) || OUT.test(line))) found[f] = (found[f] ?? 0) + 1
    const listed: Record<string, number> = { ...READS }
    for (const [f, [n]] of Object.entries(TAKES)) listed[f] = (listed[f] ?? 0) + n
    expect(found).toEqual(listed)
  })

  it('the database deletes what a write took out of the node it loaded and what a file takes the place of, never a closed thread past its week', () => {
    const db = src('threads-db.ts')
    expect(db.match(/DELETE FROM thread[^'`]*/g)).toEqual([
      // The tail of a thread written shorter, and a thread gone from a node as the write loaded it (writeNode).
      'DELETE FROM thread_messages WHERE node = ? AND thread_id = ? AND seq >= ?',
      'DELETE FROM threads WHERE node = ? AND id = ?',
      // What a file takes the place of (replaceNode): the rows a read sees, and their messages.
      'DELETE FROM threads WHERE node = ? AND (closed = 0 OR closed_at IS NULL OR closed_at >= ?)',
      'DELETE FROM thread_messages WHERE node = ? AND thread_id NOT IN (SELECT id FROM threads WHERE node = ?)',
    ])
    expect(db.match(/\.dropThread\.run\(/g)).toHaveLength(1)
    expect(db.match(/\.dropMessagesFrom\.run\(/g)).toHaveLength(2)
    expect(sources.filter((f) => f !== 'threads-db.ts' && /DELETE FROM thread/.test(src(f)))).toEqual([])
  })

  it('a card\'s age is asked only for what is in sight', () => {
    expect(sources.filter((f) => /\b(?:CLOSED_KEEP_MS|closedSinceMs)\b/.test(src(f).replace(/^\s*(?:\*|\/\/|\/\*).*$/gm, ''))).sort())
      // thread-swept-find.ts: which cards of the history an older release deleted for their age.
      .toEqual(['thread-swept-find.ts', 'threads-db.ts', 'threads-model.ts', 'threads-sync.ts', 'threads-week.ts'])
  })
})
