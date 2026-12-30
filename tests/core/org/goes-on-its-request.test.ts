/**
 * A card line's seen="yes" reads the last answer before his chat message only where that answer is of the Request his message is in, and never one
 * he marked unread himself (src/core/org/thread-goes-on.ts). Whole turn ends (reply-card.ts applyReplyCards) on made-up garden talks.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-goes-on-request'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

const START = Date.now() - 5 * 3600_000
let n = 0, node = '', id = '', clock = 0, lastEnd = ''
/** Each step is a minute after the one before it. */
const tick = (): string => { const at = START + ++clock * 60_000; if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at); return new Date(at).toISOString() }
const kept = async () => (await store.readThreads(node)).threads.find((t) => t.id === id)!
async function he(text: string): Promise<void> {
  const m = await store.fileThreadMessage(node, { text, via: 'chat', at: tick(), ...(id ? { threadId: id } : {}) })
  id ||= m.thread.id
}
/** The agent's turn ends with these blocks, each its words and what its line says; answers what the agent is told. */
async function turn(...blocks: Array<[string, string]>): Promise<string> {
  const reply = blocks.map(([words, says]) => `<walnut-card open="${id}"/>\n${words}\n<walnut-card thread="${id}" ${says} latest="Pond: looked at"/>`).join('\n\n'), endedAt = tick()
  const res = await applyReplyCards({ task: { id: node, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply, replies: [reply], endedAt, turn: { after: lastEnd, upTo: endedAt } as never })
  lastEnd = endedAt
  return [...res.refused, ...res.notes].map((r) => (r as { reason: string }).reason).join('\n')
}
const answers = async () => (await kept()).messages.flatMap((m) => m.replies ?? []).filter((r) => r.kind !== 'ask')
/** How he acted on the answer that starts with `words`; null: it is unread. */
const read = async (words: string) => (await answers()).find((r) => r.text.startsWith(words))!.acted?.how ?? null
/** He marks it unread himself. */
async function marks(words: string): Promise<void> {
  const at = tick(), r = (await answers()).find((x) => x.text.startsWith(words))!
  await store.writeThreadsFor(node, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => ({ ...t, messages: t.messages.map((m) => ({ ...m, ...(m.replies ? { replies: m.replies.map((x) => (x.id === r.id ? { ...x, unread: { at, by: 'human' as const } } : x)) } : {}) })) })) } }))
}
const named = (title: string) => `request="new" title="${title}" about="Why it is wanted"`
const ASK = 'state="needs" options="Green|Black" ask="Which net?" kind="user_own" why="It is his garden"'

afterAll(async () => {
  vi.useRealTimers()
  await updateConfig({ experimental: {} } as never); setRequestResponse(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  describe.each([['a plain answer', false], ['an answer whose question was put anew', true]] as const)('%s', (_a, anew) => {
    let older = 0, its = 0
    /** Two Requests with a title, each answered; NET is the last answer, of the second. */
    beforeEach(async () => {
      closeThreadsDb()
      await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
      _resetThreadsBackendForTesting(db); _forgetNumberMarks(); resetHeldCards()
      await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); setRequestResponse(true)
      node = `node-goes-request-${++n}`; id = ''; clock = 0; lastEnd = tick()
      await he('Why does the pump stop?')
      await turn(['PUMP: the timer is old.', `state="done" ${named('Pump')}`])
      await he('Which net keeps the heron out?')
      await turn(['NET: two of them fit.', `${anew ? ASK : 'state="done"'} ${named('Heron')}`])
      if (anew) { tick(); await store.patchThread(node, id, { state: 'needs', reply: 'Both nets cost the same.', ask: 'Which net?', options: [{ label: 'Green' }, { label: 'Black' }], user_kind: 'user_own', user_kind_why: 'It is his garden' } as never, `task:${node}`) }
      const reqs = (await kept()).messages.map((m) => m.req!); [older, its] = [reqs[0]!, reqs[1]!]
      expect([await read('PUMP'), await read('NET')]).toEqual([null, null])
    })

    it.each([
      ['a line that names no Request', () => [''], 'reply'],
      ['a line that names the Request of that answer', () => [`continues="#${its}"`], 'reply'],
      ['a line for an older Request, and one that names none', () => [`continues="#${older}"`, ''], 'reply'],
      ['a line that opens another Request for his message', () => [named('Shed')], null],
      ['a line for an older Request', () => [`continues="#${older}"`], null],
      ['a line that says he asks an older one again', () => [`same="#${older}"`], null],
    ] as const)('%s', async (_l, says, how) => {
      await he('And how long does it last?')
      const lines = says(), told = await turn(...lines.map((x, i): [string, string] => [`MORE ${i}.`, `state="done" ${x}${i === lines.length - 1 ? ' seen="yes"' : ''}`]))
      expect([await read('PUMP'), await read('NET')], told).toEqual([null, how])
      if (!how) expect(told).toContain('of another Request than his message')
    })

    it.each([['before', true], ['after', false]] as const)('he marked it unread himself %s he wrote: his mark stands', async (_w, first) => {
      if (first) await marks('NET')
      await he('And how long does it last?')
      if (!first) await marks('NET')
      const told = await turn(['MORE.', 'state="done" seen="yes"'])
      expect([await read('PUMP'), await read('NET')]).toEqual([null, null])
      expect(told).toContain('he marked your last answer there unread himself')
    })
  })
})
