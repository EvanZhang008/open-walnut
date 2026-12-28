/**
 * Guard: no close Walnut makes by itself takes a card off his list while a message on it is still his (2026-12-25).
 * The check read the older marks, of the newest result and the summary alone: a card whose newer result he had
 * acknowledged closed over an older one he never read. Each door is found from the source, by the function that stores the close; the same card, a newer result
 * read and an older one not, stays open at each, and the rule is the one of each message's own status
 * (thread-status5.ts holdsForHim, asked in thread-settle.ts waitsOnHim). Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Write = <R>(node: string, mutate: (cur: ThreadsFile) => { file: ThreadsFile; out: R }) => Promise<R>
const store = vi.hoisted(() => ({ write: undefined as unknown as Write }))
vi.mock('../../../src/core/org/threads-store.js', () => ({ writeThreadsFor: (node: string, mutate: never) => store.write(node, mutate) }))

import { settleKnown } from '../../../src/core/org/thread-ack.js'
import { closeEnded, type EndedTask } from '../../../src/core/org/thread-ended.js'
import { completeCloseFile } from '../../../src/core/org/thread-complete-close.js'
import { closeFile } from '../../../src/core/org/organize/close.action.js'
import { settleHeldThread } from '../../../src/core/org/held-thread-model.js'
import { doneDayFile, settleFile } from '../../../src/core/org/thread-settle.js'
import { splitThreadMessage, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { setStatusReads } from '../../../src/core/org/reads-nothing.js'

const ROOT = path.resolve(__dirname, '../../..')
const NOW = Date.parse('2026-12-20T12:00:00.000Z'), at = (min: number) => new Date(NOW - 5 * 86_400_000 + min * 60_000).toISOString()
const T = 'th-00000000000b', OLD = 'The seal is in and the pump holds water.', NEW = 'The hose is dry since noon.'
const read = { at: at(9), how: 'ack' }
const reply = (n: number, text: string, acted?: object) => ({ name: `A${n}`, id: `rp-${String(n).padStart(12, '0')}`, n, from: 'answer', kind: 'answer', at: at(n), filedAt: at(n), text, ...(acted ? { acted } : {}) })
/** His question, an older result (`first`: his act on it) and the newer one he acknowledged. */
const card = (first?: object, more: object = {}): OrgThread => ({
  id: T, title: 'Pump and hose', state: 'answered', by: 'task:bed-a', createdAt: at(0), updatedAt: at(9), reply: NEW, replyAt: at(4), reply_by: 'task:bed-a', entriesRead: { description: at(4) },
  messages: [{ id: 'tm-00000000000b', at: at(0), text: 'How are the pump and the hose?', via: 'chat', req: 1, n: 1, readAt: at(9), answer: { text: NEW, at: at(4) }, replies: [reply(2, OLD, first), reply(4, NEW, read)] }], ...more,
}) as unknown as OrgThread
const file = (t: OrgThread) => ({ version: 1, taskId: 'bed-a', threads: [t] }) as ThreadsFile
const DONE: EndedTask = { phase: 'COMPLETE', completed_at: at(0) } as EndedTask

/** The card with a second question on it, split off by the agent: what is left. */
const LATER = { id: 'tm-00000000000c', at: at(5), text: 'And the shed roof?', via: 'chat', req: 2, n: 5, readAt: at(9), answer: { text: 'The roof holds.', at: at(6) }, replies: [{ ...reply(6, 'The roof holds.', read), name: 'B6' }] }
const afterSplit = (first?: object): OrgThread => {
  const t = card(first, { reactedAt: at(9) })
  return splitThreadMessage(file({ ...t, messages: [...t.messages, LATER] } as unknown as OrgThread), T, LATER.id, 'task:bed-a', at(20)).file.threads.find((x) => x.id === T)!
}
/** Acknowledged while its work ran; the work ended, he was told, and the node wrote the two results since. */
const afterAck = async (first?: object): Promise<OrgThread> => {
  let kept = file(card(first, { state: 'pending', ackedAt: at(1), ackedResult: false, ackPlaced: { to: 'waiting', by: 'walnut', at: at(1), why: 'nothing on it is open' }, ackDone: at(2) }))
  store.write = async (_node, mutate) => { const r = mutate(kept); kept = r.file; return r.out }
  await settleKnown([{ node: 'bed-a', threads: kept.threads, all: kept.threads }], new Map(), NOW)
  return kept.threads[0]!
}

/** The card waits on him for a letter or a Board choice too. */
const holding = (kind: 'letter' | 'choice', first?: object): OrgThread => card(first, { state: 'needs', ask: 'Rubber or cork for the seal?', [kind]: { id: 'x1', task: 'bed-a', board: 'bed-a', options: [{ id: 'r', value: 'r', label: 'Rubber' }] } })

type Door = (first?: object) => OrgThread | Promise<OrgThread>
/** Every function that stores a close which is not his own press, and its door here; or why no unread message is on what it closes. */
const DOORS: Record<string, Record<string, Door> | string> = {
  'src/core/org/thread-settle.ts settledThread': {
    'he read it in the chat': (first) => settleFile(file(card(first, { reactedAt: at(9) })), { now: NOW }).file.threads[0]!,
    'a done card a day later': (first) => doneDayFile(file(card(first, { doneAt: at(5) })), { now: NOW }).file.threads[0]!,
  },
  'src/core/org/organize/close.action.ts organizeClosed': { 'the Organize key': (first) => closeFile(file(card(first)), { now: NOW, by: 'human', ids: new Set([T]) } as never).file.threads[0]! },
  'src/core/org/thread-ended.ts closeEnded': { 'its work ended': (first) => closeEnded(file(card(first, { state: 'pending', tasks: ['bed-b'] })), new Map([['bed-a', { phase: 'TODO' } as EndedTask], ['bed-b', DONE]]), NOW).file.threads[0]! },
  'src/core/org/thread-complete-close.ts completeClosedThread': { 'its task was completed': (first) => completeCloseFile(file(card(first)), { id: 'bed-a', phase: 'COMPLETE', completed_at: at(1) }, { now: NOW }).file.threads[0]! },
  'src/core/org/ask-threads.ts closeEndedAskThreads': 'only a thread as the task\'s question opened it, nothing answered on it',
  'src/core/org/thread-ack.ts ackPlace': { 'acknowledged, then its work ended': afterAck },
  'src/core/org/threads-model.ts ackReaction': { 'a question of it split off': afterSplit },
  'src/core/org/threads-model.ts updateThread': 'his own close, or an agent\'s, which says what he had not read (thread-close-handled.ts)',
  'src/core/org/thread-supersede.ts askElsewhere': 'asks holdsForHim on its own line (below)',
  'src/core/org/thread-merged-record.ts mergedRecord': 'the record of a merged card: its messages are on the card it went into',
  'src/core/org/thread-merged-record.ts normalizeMergedRecord': 'the same record, read back',
  'src/core/org/thread-layers.ts groupThread': 'a heading of his tree, with no message on it',
  'src/core/org/held-thread-model.ts settleHeldThread': {
    'he answered its letter': (first) => settleHeldThread(file(holding('letter', first)), T, 'letter', { kind: 'his', words: 'You answered: Rubber' }, at(20))!.thread,
    'its Board choice is gone': (first) => settleHeldThread(file(holding('choice', first)), T, 'choice', { kind: 'moot', words: 'It was settled.' }, at(20))!.thread,
  },
  'src/core/human-inbox/sign-in-card.ts endedCard': 'Walnut\'s own sign-in card, once every machine is signed in',
}

beforeEach(() => setStatusReads(() => true))

describe('no close Walnut makes by itself goes over an unread message', () => {
  it('every place that stores one is listed', () => {
    const files = (fs.readdirSync(path.join(ROOT, 'src/core'), { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => `src/core/${f}`)
    const found = new Set<string>()
    for (const f of files) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
      // Written with `by: 'agent'`, or with the writer it was handed (`by`); one that can only be his is his press.
      for (const m of src.matchAll(/\bclosed(?::| =) \{(?=[^}]*\bhow: )(?=[^}]*\bby\b(?!: 'human'))/g)) {
        found.add(`${f} ${[...src.slice(0, m.index).matchAll(/\bfunction (\w+)/g)].pop()?.[1]}`)
      }
    }
    // The one that closes a question a new card asks from here on is written in the asker's name, and asks the same rule.
    expect(fs.readFileSync(path.join(ROOT, 'src/core/org/thread-supersede.ts'), 'utf8')).toMatch(/if \(stays \|\| holdsForHim\([^\n]*\) return open;[^}]*\} = open;[^}]*closed: \{/)
    expect([...found].sort(), 'a new close by Walnut: ask waitsOnHim or holdsForHim first, and give it its case here').toEqual(Object.keys(DOORS).sort())
  })

  for (const [name, close] of Object.values(DOORS).flatMap((d) => (typeof d === 'string' ? [] : Object.entries(d)))) {
    it(`${name}: the older result unread, it stays open; read too, it closes`, async () => {
      expect((await close()).closed).toBeUndefined()
      expect((await close(read)).closed).toMatchObject({ how: expect.any(String) })
    })
  }
})
