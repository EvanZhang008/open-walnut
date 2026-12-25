/**
 * The sign-in card (human-inbox/sign-in-card.ts) is a view of its open letters, and the letter is the
 * place a task points at. So no list of the cards that ask him, which a task is shown or compared with,
 * holds that card: one sign-in would stand as two places, and the standing pass could tell a task
 * "the same question stands on that card" (2026-12-25).
 *
 * A new list joins LISTS. The last case finds one that reads for itself whether a card asks him.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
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
import { sendLetterOnce } from '../../src/core/human-inbox/store.js'
import { openCardsOf } from '../../src/core/org/card-pointer.js'
import { ensureMainTask } from '../../src/core/org/org-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { treeThreadAsksOf } from '../../src/core/same-ask-meaning.js'
import { sameAskQuestionFor } from '../../src/core/same-ask-tree.js'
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

const report = (same_as: string): StatusReport => ({ state: 'needs', ask: 'The seed order waits for a sign-in.', at: new Date().toISOString(), same_as } as StatusReport)
const cardIds = (text: string): string[] => [...new Set(text.match(/\bth-[0-9a-f]+/g) ?? [])]

/** Every list of the cards that ask him, as the ids of the cards it holds. */
const LISTS: Record<string, (s: Store) => Promise<Array<string | undefined>> | Array<string | undefined>> = {
  'the open asks of a node (ask-open.ts openOn)': (s) => openOn(s.main.id, s.threads).map((a) => a.threadId),
  'the places of the standing pass and of the write check (ask-repeat.ts openAsksNow)': async () => (await openAsksNow())!.open.map((a) => a.threadId),
  'the pairs of one task (ask-standing.ts sameTaskKeepers)': async () => {
    const now = (await openAsksNow())!
    const order = standingOrder(now.open)
    return order.flatMap((a) => sameTaskKeepers(a, order, now).flatMap((k) => [a.threadId, k.threadId]))
  },
  'the cards above a task (same-ask-meaning.ts treeThreadAsksOf)': async (s) => (await treeThreadAsksOf(s.worker.id, s.all)).map((a) => a.threadId),
  'the status question (same-ask-tree.ts sameAskQuestionFor)': async (s) => cardIds(await sameAskQuestionFor(s.worker.id)),
  'the cards a pointer may name (org/card-pointer.ts openCardsOf)': (s) => openCardsOf(s.main, s.threads).map((c) => c.id),
  'the cards a refused same_as names (decision-owner.ts unboundReason)': async (s) => cardIds(await unboundReason(s.worker, s.main.id, s.all)),
  'the cards same_as binds to (decision-owner.ts bindDecisionOwnerNow)': async (s) => {
    const bound = await Promise.all(s.threads.map((t) => bindDecisionOwnerNow(s.worker, report(t.id), s.all)))
    return bound.map((r) => r?.decision_owner?.thread)
  },
}

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await saveConfig({ experimental: { letters_as_threads: true, asks_once_across_org: true, asks_same_by_meaning: true } } as never)
  const main = await ensureMainTask()
  const worker = (await addTask({ title: 'Order the seed', parent_task_id: main.id } as never)).task
  const at = new Date(Date.now() - 3_600_000).toISOString()
  await writeThreadsFor(main.id, (cur) => ({
    file: { ...cur, threads: PLAIN.map((id, i) => ({
      id, title: ASKS[i]!, titled: true, state: 'needs', needsAt: at, createdAt: at, updatedAt: at, by: `task:${main.id}`, ask: ASKS[i]!,
      opener: { text: 'The bed is dug.', at, from: 'node', by: `task:${main.id}` }, messages: [],
    } as unknown as OrgThread)) }, out: null,
  }))
  letter = (await sendLetterOnce({ subject: 'Sign in again on this machine', type: 'review', markdown: 'The sign-in ran out.', sender: { sessionId: 'external', host: 'local' },
    credentialAsk: { host: '__local__', kind: 'login', expiresAt: Date.now() + 3_600_000 } }, { quiet: true })).letter.id
  await syncSignInCard()
  const threads = (await readThreads(main.id)).threads
  signIn = threads.find((t) => isSignInCard(t) && t.state === 'needs' && !t.closed)!.id
  store = { main: await getTask(main.id), worker: await getTask(worker.id), all: await taskStoreSnapshot(), threads }
}, 60_000)

describe('the sign-in card is no second place that asks him', () => {
  it.each(Object.keys(LISTS))('it is not in %s', async (name) => {
    const ids = new Set((await LISTS[name]!(store)).filter(Boolean))
    // The other cards are there: a list that read nothing would pass for no reason.
    expect([...ids].sort()).toEqual(PLAIN)
  })

  it('its letter is the place: the status question names it, and same_as binds to it', async () => {
    expect(await sameAskQuestionFor(store.worker.id)).toContain(letter)
    expect((await bindDecisionOwnerNow(store.worker, report(letter), store.all))?.decision_owner).toMatchObject({ letter })
    // Naming the card is refused in the words for a card that asks him nothing.
    expect(await unboundReason(store.worker, signIn, store.all)).toContain('it is no pointer')
  })

  it('a file that reads for itself whether a card asks him is listed here with why, else it takes cardStillAsks (org/card-pointer.ts)', async () => {
    const OWN_READS: Record<string, string> = {
      'src/core/org/ask-alike.ts': 'the test itself, and a card against its own line',
      'src/core/org/ask-taken.ts': 'the one card that took a task\'s own ask',
      'src/core/org/card-decision.ts': 'a task\'s own cards against its own ask; an Org node, which holds the sign-in card, places none',
      'src/core/org/card-pointer.ts': 'cardStillAsks, and the one card a stored pointer names',
      'src/core/org/reply-card-decision.ts': 'the one card a reply writes',
      'src/core/org/thread-merge-way.ts': 'whether two cards may be merged',
      'src/core/org/thread-report-ask.ts': 'the card of a task\'s own report',
      'src/core/org/thread-requests-replies.ts': 'the one card a reply writes',
      'src/core/org/thread-return.ts': 'whether his reply on one card still waits for its answer',
      'src/core/sessions/card-answered.ts': 'the one card a stored pointer names',
      'src/core/sessions/card-end.ts': 'how the one card a pointer names ended',
      'src/core/sessions/settled-asks.ts': 'whether one card is settled, by a test of its own of that name',
      'src/core/sessions/standing-pointer.ts': 'the one card a mark names',
      'src/core/user-ask-park.ts': 'whether the task itself asks him, so it is not parked',
    }
    const src = await loadSources(process.cwd(), ['src'])
    const reads = src.files.filter((f) => src.code(f).split('\n').some((l) => /\basksHim\(/.test(l) || (/\.state\s*[!=]==\s*'needs'/.test(l) && /\.askOwner\b/.test(l))))
    expect(reads.sort()).toEqual(Object.keys(OWN_READS).sort())
  })
})
