/**
 * Which decision words he took back had answered, by name (src/core/sessions/given-back.ts askedByRow): read by the rule that says
 * what an answer is, so words typed in another box of the card, thanks and chat lines name none, and neither take his words out of
 * his chat box nor count as his answer. What he answers since is read by the same function (tests/e2e/item-taken-back.test.ts).
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-given-back'))

import fsp from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { fileThreadMessage, noteWordsTakenBack, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { answerToOf, askedByRow } from '../../../src/core/sessions/given-back.js'
import type { OrgThread, ThreadMessage } from '../../../src/core/org/threads-model.js'

const AT = '2026-01-07T09:00:00.000Z'
const said = (over: Partial<ThreadMessage> & Record<string, unknown> = {}): ThreadMessage =>
  ({ id: 'tm-2', at: AT, text: 'The bark, please.', via: 'follow-up', by: 'human', key: 'qm-1', delivery: { state: 'dropped', at: AT, withdrawn: true }, ...over }) as ThreadMessage
const card = (m: ThreadMessage): OrgThread =>
  ({ id: 'th-garden', title: 'The beds', state: 'needs', ask: 'Peat or bark?', askId: 'ask-garden01', createdAt: AT, updatedAt: AT, messages: [{ id: 'tm-1', at: AT, text: 'Which mulch?', via: 'chat', by: 'human' }, m] }) as unknown as OrgThread
const named = (m: ThreadMessage) => askedByRow([card(m)], 'qm-1')

describe('what words he took back had answered', () => {
  it('his words on the question, taken back by now, name it', () => {
    expect(named(said())).toEqual(['ask-garden01'])
    expect(named(said({ answers: { ask_id: 'ask-garden02' } }))).toEqual(['ask-garden02'])
  })
  it.each([
    ['typed in another box of the card', { re: 'tm-1' }],
    ['kept beside its question', { beside: true }],
    ['thanks', { onQuestion: { askId: 'ask-garden01', thanks: true } }],
    ['on a question the card had replaced by then', { answers: { ask_id: 'ask-garden01', stale: true } }],
    ['typed in the chat', { via: 'chat' }],
    ['of another row', { key: 'qm-9' }],
  ])('none: %s', (_what, over) => expect(named(said(over))).toEqual([]))
  it('another option of a decision he picked on, from its own box, names it', () => {
    expect(named(said({ re: 'tm-1', repick: { askId: 'ask-garden01' } }))).toEqual(['ask-garden01'])
  })
})

// As the store files them: an answer from the question's own field says which box it was typed in too.
it.each([
  ['at the card\'s foot', 'The one that lasts, please.', () => ({})],
  ['in the question\'s own field', 'The one that lasts, please.', (q: { name?: string }) => ({ re: 'tm-0d0000000031', reReplies: [q.name] })],
  ['as a choice of that field', 'Oak', (q: { name?: string }) => ({ re: 'tm-0d0000000031', reReplies: [q.name] })],
])('his answer %s names its question once he took it back', async (_where, text, at) => {
  const node = 'garden-lead', id = 'th-0d0000000031', sid = '5e55104a-0000-4000-8000-0000000ca5e3', dir = path.join(WALNUT_HOME, 'org', 'threads')
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(dir, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
  await refreshPromptInputs()
  setAnswerBeforeAsk(true)
  await fsp.writeFile(path.join(dir, `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads: [{ id, title: 'Raised bed', titled: true, state: 'working', by: sid, tno: 1, createdAt: ago(90), updatedAt: ago(80), messages: [{ id: 'tm-0d0000000031', at: ago(90), text: 'Which wood?', via: 'chat', req: 1, round: 'A' }] }] }))
  await patchThread(node, id, { state: 'needs', ask: 'Larch or oak?', reply: 'Both are dry.', options: ['Larch', 'Oak'], user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes' } as never, sid, { sid, host: '__local__' } as never, { author: true } as never)
  const read = async () => (await readThreads(node)).threads.find((t) => t.id === id)! as unknown as OrgThread & { messages: Array<{ replies?: Array<{ kind?: string; name?: string; askId?: string }> }> }
  const q = (await read()).messages[0]!.replies!.find((r) => r.kind === 'ask')!
  await fileThreadMessage(node, { text, at: new Date().toISOString(), via: 'follow-up', threadId: id, sid, key: 'qm-field', ...at(q) } as never)
  await noteWordsTakenBack(node, 'qm-field')
  // An id is given to the question with his answer, on the message that names it.
  const now = await read(), his = now.messages.at(-1)! as unknown as { onQuestion?: { askId?: string } }
  expect(askedByRow([now], 'qm-field')).toEqual([expect.stringMatching(/^ask-/)])
  if (his.onQuestion) expect(askedByRow([now], 'qm-field')).toEqual([his.onQuestion.askId])
})

it('an answer\'s name is read from a client only whole', () => {
  expect(answerToOf({ kind: 'letter', id: 'l-1', extra: 1 })).toEqual({ kind: 'letter', id: 'l-1' })
  expect(answerToOf({ kind: 'ask', task: 't-1', id: 'ask-1' })).toEqual({ kind: 'ask', task: 't-1', id: 'ask-1' })
  for (const bad of [null, 'letter', { kind: 'note', id: 'x' }, { kind: 'letter' }, { kind: 'choice', id: 'edge' }]) expect(answerToOf(bad)).toBeNull()
})
