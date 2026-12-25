/**
 * An open sign-in letter and the card that shows it (human-inbox/sign-in-card.ts) are one place, and that
 * place still stops a second ask (2026-12-25: the card was left out of every list, nothing took its
 * place, and tasks asked him for the same sign-in again). So in every list of the places that ask him,
 * which a task is shown or compared with: the card is absent only if its letter is there. Walked over a
 * letter that can be pointed at and over the ones that could not be.
 *
 * A new list joins LISTS. The last case finds one that leaves the card out by itself.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('sign-in-card-lists', { IS_EPHEMERAL: true }))

import { WALNUT_HOME } from '../../src/constants.js'
import { saveConfig } from '../../src/core/config-manager.js'
import { openOn } from '../../src/core/ask-open.js'
import { openAsksNow } from '../../src/core/ask-repeat.js'
import { sameTaskKeepers, standingOrder } from '../../src/core/ask-standing.js'
import { bindDecisionOwnerNow, unboundReason } from '../../src/core/decision-owner.js'
import { isSignInCard, syncSignInCard } from '../../src/core/human-inbox/sign-in-card.js'
import { openLettersShared, sendLetterOnce, setArchived } from '../../src/core/human-inbox/store.js'
import { openCardsOf } from '../../src/core/org/card-pointer.js'
import { ensureMainTask } from '../../src/core/org/org-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { treeThreadAsksOf } from '../../src/core/same-ask-meaning.js'
import { sameAskQuestionFor, signInAsksOf } from '../../src/core/same-ask-tree.js'
import { addTask, getTask, taskStoreSnapshot } from '../../src/core/task-manager.js'
import type { Task } from '../../src/core/types.js'
import type { StatusReport } from '../../src/core/user-status.js'
import { loadSources } from '../helpers/source-files.js'

/** Two cards of the main agent that ask him, beside the sign-in card. */
const PLAIN = ['th-5e1f0001', 'th-5e1f0002']
const ASKS = ['Plant the pears by the north wall?', 'Paint the greenhouse door green or white?']
interface Store { main: Task; worker: Task; all: readonly Task[]; threads: readonly OrgThread[] }
let store: Store
let letter = ''
let signIn = ''

const report = (same_as: string, ask = 'The seed order waits for a sign-in.'): StatusReport => ({ state: 'needs', ask, at: new Date().toISOString(), same_as } as StatusReport)
const idsIn = (text: string): string[] => [...new Set(text.match(/\b(?:th-[0-9a-f]+|lt-[0-9a-z]+-[0-9a-z]+)/g) ?? [])]
type Ids = Array<string | undefined>

/** Every list of the places that ask him, as the ids of the cards and letters it holds. */
const LISTS: Record<string, (s: Store) => Promise<Ids> | Ids> = {
  'the open asks of a node (ask-open.ts openOn)': (s) => openOn(s.main.id, s.threads).map((a) => a.threadId),
  'the places of the standing pass and of the write check (ask-repeat.ts openAsksNow)': async () => (await openAsksNow())!.open.map((a) => a.threadId),
  'the pairs of one task (ask-standing.ts sameTaskKeepers)': async () => {
    const now = (await openAsksNow())!
    const order = standingOrder(now.open)
    return order.flatMap((a) => sameTaskKeepers(a, order, now).flatMap((k) => [a.threadId, k.threadId]))
  },
  // Its two halves are one list: a card it leaves out is one whose letters the other half names.
  'the write check by meaning (same-ask-meaning.ts treeThreadAsksOf, same-ask-tree.ts signInAsksOf)': async (s) =>
    [...await treeThreadAsksOf(s.worker.id, s.all), ...await signInAsksOf(s.worker, s.all)].map((a) => a.threadId ?? a.letterId),
  'the status question (same-ask-tree.ts sameAskQuestionFor)': async (s) => idsIn(await sameAskQuestionFor(s.worker.id)),
  'the cards a pointer may name (org/card-pointer.ts openCardsOf)': (s) => openCardsOf(s.main, s.threads).map((c) => c.id),
  'the cards a refused same_as names (decision-owner.ts unboundReason)': async (s) => idsIn(await unboundReason(s.worker, s.main.id, s.all)),
  'what same_as binds to (decision-owner.ts bindDecisionOwnerNow)': async (s) => {
    const bound = await Promise.all(s.threads.map((t) => bindDecisionOwnerNow(s.worker, report(t.id), s.all)))
    return bound.map((r) => r?.decision_owner?.thread ?? r?.decision_owner?.letter)
  },
}

/** The letters the rule is walked over: who sent it, for which machine, how long ago, and whether a task here may point at it. */
const LETTERS: Record<string, { sender?: Record<string, unknown>; host?: string; hoursAgo?: number; pointed: boolean }> = {
  'one a task here may point at': { pointed: true },
  'one whose round is long over, asked by another task': { sender: { sessionId: 'aaaaaaaa-1111-4222-8333-444444444444', host: 'local', taskId: 'keeper' }, hoursAgo: 13, pointed: true },
  'one of a session with no task': { sender: { sessionId: 'bbbbbbbb-1111-4222-8333-444444444444', host: 'local' }, pointed: true },
  'one for another machine, which no task here may point at': { host: 'potting-shed', pointed: false },
}

afterEach(() => { vi.restoreAllMocks() })
/** The clock moved on by `hours`, as every reader sees it. */
const moveClock = (hours: number) => { const real = Date.now.bind(Date); vi.spyOn(Date, 'now').mockImplementation(() => real() + hours * 3_600_000) }

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await saveConfig({ experimental: { letters_as_threads: true, asks_once_across_org: true, asks_same_by_meaning: true } } as never)
  const main = await ensureMainTask()
  const worker = (await addTask({ title: 'Order the seed', parent_task_id: main.id } as never)).task
  const keeper = (await addTask({ title: 'Shed keeper', parent_task_id: main.id } as never)).task
  LETTERS['one whose round is long over, asked by another task']!.sender!.taskId = keeper.id
  const at = new Date(Date.now() - 3_600_000).toISOString()
  await writeThreadsFor(main.id, (cur) => ({
    file: { ...cur, threads: PLAIN.map((id, i) => ({
      id, title: ASKS[i]!, titled: true, state: 'needs', needsAt: at, createdAt: at, updatedAt: at, by: `task:${main.id}`, ask: ASKS[i]!,
      opener: { text: 'The bed is dug.', at, from: 'node', by: `task:${main.id}` }, messages: [],
    } as unknown as OrgThread)) }, out: null,
  }))
  store = { main: await getTask(main.id), worker: await getTask(worker.id), all: await taskStoreSnapshot(), threads: [] }
}, 60_000)

describe.each(Object.entries(LETTERS))('a sign-in letter and its card are one place: %s', (_name, of) => {
  beforeAll(async () => {
    for (const l of await openLettersShared()) await setArchived(l.id, true)
    letter = (await sendLetterOnce({ subject: 'Sign in again on this machine', type: 'review', markdown: 'The sign-in ran out.', sender: of.sender ?? { sessionId: 'external', host: 'local' },
      credentialAsk: { host: of.host ?? '__local__', kind: 'login' } } as never, { quiet: true })).letter.id
    await syncSignInCard()
    const threads = (await readThreads(store.main.id)).threads
    signIn = threads.find((t) => isSignInCard(t) && t.state === 'needs' && !t.closed)!.id
    store = { ...store, threads }
  })

  it.each(Object.keys(LISTS))('the card is absent only if its letter is there: %s', async (name) => {
    moveClock(of.hoursAgo ?? 0)
    const ids = new Set((await LISTS[name]!(store)).filter(Boolean))
    // The other cards are there: a list that read nothing would pass for no reason.
    for (const id of PLAIN) expect(ids).toContain(id)
    expect(ids.has(signIn) || ids.has(letter), 'the sign-in stands in it').toBe(true)
    // And never as two places in a list that can hold the letter.
    expect(ids.has(signIn) && ids.has(letter)).toBe(false)
  })

  it('either id binds, to the letter where it can be pointed at, else to the card', async () => {
    moveClock(of.hoursAgo ?? 0)
    const by = async (id: string) => (await bindDecisionOwnerNow(store.worker, report(id), store.all))?.decision_owner
    if (!of.pointed) {
      expect(await by(signIn)).toMatchObject({ thread: signIn })
      expect(await by(letter)).toBeUndefined()
      return
    }
    for (const id of [signIn, letter]) expect(await by(id)).toMatchObject({ letter, taskId: letter })
    // Named by the main agent's id, with the card's own words: that card, so its letter.
    const card = store.threads.find((t) => t.id === signIn)!
    expect((await bindDecisionOwnerNow(store.worker, report(store.main.id, card.title), store.all))?.decision_owner).toMatchObject({ letter })
  })
})

describe('what leaves the card out', () => {
  it('a file that asks whether a card is the sign-in card is listed here with why: only one that names its letter may leave it out', async () => {
    const READS: Record<string, string> = {
      'src/core/ask-open.ts': 'keeps it, with the letters it shows',
      'src/core/org/card-pointer.ts': 'a stored pointer to it: rewritten, it is the same question',
      'src/core/org/threads-store.ts': 'its push: the letter\'s own went',
      'src/core/same-ask-meaning.ts': 'left out where each of its letters is named in the same list (signInLettersNamed)',
      'src/core/sessions/letter-pointer.ts': 'how a pointer to it ends: as its letter does',
      'src/core/sessions/standing-asks.ts': 'a mark on it: rewritten, it is the same question',
    }
    const src = await loadSources(process.cwd(), ['src'])
    const reads = src.files.filter((f) => f !== 'src/core/human-inbox/sign-in-card.ts' && /\bisSignInCard\(/.test(src.code(f)))
    expect(reads.sort()).toEqual(Object.keys(READS).sort())
  })
})
