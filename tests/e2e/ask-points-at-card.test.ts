/**
 * A task whose decision is already asked on a card of its lead points at that card
 * (src/core/org/card-pointer.ts, src/core/decision-owner.ts, src/core/sessions/card-answered.ts).
 *
 * A replay of 2026-12-23 on invented garden data: the subtask's one thing left was a decision on a
 * card of its lead. The status question told it to report waiting on the lead, so it was woken every
 * four hours with nothing new; `same_as` naming the lead was refused, since the lead held many cards.
 *
 *   Allotment lead -> its cards, each naming the subtask it is about
 *   subtasks -> point at a card (its id) or at the lead (the card that names them)
 *
 * What's real: server, task store, threads store, the report route, the status sync, the status
 * question. Mocked: constants, the Claude CLI (no session runs), the send into a session (kept, to
 * read the note).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-points-at-card-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const sent: Array<{ sid: string; text: string }> = []
const failNext = { on: false }
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => {
    if (failNext.on) { failNext.on = false; throw new Error('store busy') }
    sent.push({ sid, text })
    return { queued: true }
  }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, listTasks, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { fileThreadMessage, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { replyOnThread } from '../../src/core/org/thread-reply.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { meaningCheckOn } from '../../src/core/same-ask-meaning.js'
import { sameAskQuestionFor } from '../../src/core/same-ask-tree.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { cardAsk, cardPointed, hisAnswersSince, pointerTo } from '../../src/core/org/card-pointer.js'
import { fileMessage } from '../../src/core/org/threads-model.js'
import { answerBeforeAskNow, setAnswerBeforeAsk } from '../../src/core/org/answer-before-ask-switch.js'
import { bindDecisionOwnerNow } from '../../src/core/decision-owner.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import { askKey } from '../../src/core/same-ask.js'
import type { Task } from '../../src/core/types.js'

const PROJECT = 'Allotment'
const KIND = { user_kind: 'irreversible', user_kind_why: 'Seed sown this week cannot be taken back out of the bed' }

const MORE = 'The beds are dug and the seed is on the bench. I recommend sowing on Saturday while the soil is still workable; waiting means a later harvest.'

let base = ''
let n = 0
let lead = ''
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

async function call(method: string, p: string, body: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, text: await res.text() }
}
const setSwitches = async (flags: Record<string, boolean>) => expect((await call('PUT', '/api/config', { experimental: flags })).status).toBe(200)

/** A subtask of the lead (or of `parent`) with an idle session of its own. */
async function subtask(title: string, parent = lead, project = PROJECT): Promise<{ id: string; sid: string; title: string }> {
  n += 1
  const id = (await addTask({ title, project, parent_task_id: parent } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, project, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid } as never, { source: 'test' })
  const fake = { sessionId: sid, askSideQuestion: vi.fn(async () => ''), detach: () => {}, kill: () => {}, get active() { return false } }
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, fake)
  return { id, sid, title }
}

/** A card of `owner` waiting on him, about the tasks in `tasks`. */
const card = (owner: string, id: string, askId: string, ask: string, tasks: string[] = []): OrgThread => ({
  id, title: ask.slice(0, 40), titled: true, ask, state: 'needs', askId, tasks, needsAt: ago(30), createdAt: ago(31), updatedAt: ago(30), by: `task:${owner}`,
  reply: 'The details are on this card. Say which you want.', replyAt: ago(30), reply_by: `task:${owner}`,
  opener: { text: 'A decision about the beds.', at: ago(31), from: 'node', by: `task:${owner}` }, messages: [],
} as OrgThread)
// `changed`: a real card write tells the status sync its node's Threads moved.
const putCard = (owner: string, c: OrgThread) => writeThreadsFor(owner, (cur) => ({ file: { ...cur, threads: [...cur.threads.filter((t) => t.id !== c.id), c] }, out: null, changed: { kind: 'updated', threadId: c.id } }))
const changeCard = (owner: string, id: string, over: Partial<OrgThread>) =>
  writeThreadsFor(owner, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, ...over, updatedAt: new Date().toISOString() } as OrgThread : t)) }, out: null, changed: { kind: 'updated', threadId: id } }))
const closedMark = () => ({ how: 'acked', at: new Date().toISOString(), by: `task:${lead}` }) as OrgThread['closed']

/** The subtask's status set through the report route (task_report_set), pointing at `sameAs`.
 *  Its own words, unlike its card's and its teammates', so only the pointer can fold it. */
const pointAt = (s: { id: string; sid: string; title: string }, sameAs: string, ask = `${s.title} cannot start until you have said how.`) =>
  call('PUT', `/api/v1/tasks/${s.id}/report`, { state: 'needs', ask, same_as: sameAs, ...KIND, ask_more: MORE }, s.sid)

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await syncUserStatuses(null, Date.now() + 60_000)
  await settleUserStatusSync()
  // The note is sent after the pass, not inside it.
  await new Promise((r) => setTimeout(r, 300))
}
const sentTo = (sid: string) => sent.filter((m) => m.sid === sid)

/** He answers on the lead's card (the card's reply path). */
async function answers(threadId: string, askId: string, text: string): Promise<void> {
  await replyOnThread({ viewer: lead, node: lead, threadId, text, askId, by: 'human', at: new Date().toISOString() })
}

async function pointsAt(s: { id: string }, threadId: string): Promise<void> {
  await settle()
  const t = await getTask(s.id)
  expect(t.status_report?.decision_owner).toMatchObject({ taskId: lead, thread: threadId })
  expect(t.user_status).toMatchObject({ state: 'waiting', sameAsk: { id: lead, team: true } })
  expect(t.user_status?.sameAsk?.answered).toBeUndefined()
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  lead = (await ensureProjectLead(PROJECT)).id
  await setSwitches({ threads_reply_tag: true, asks_same_by_meaning: true })
  await vi.waitFor(async () => expect(replyTagNow() && await meaningCheckOn()).toBe(true), { timeout: 5000 })
}, 120_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a subtask points at the card that asks its decision', () => {
  let beans: { id: string; sid: string; title: string }

  beforeAll(async () => {
    beans = await subtask('Bean rows')
    await putCard(lead, card(lead, 'th-ca0d0001', 'ask-bean0001', 'Sow the broad beans this week or wait for March?', [beans.id]))
    await putCard(lead, card(lead, 'th-ca0d0002', 'ask-shed0001', 'Paint the tool shed green or leave it bare?'))
    await putCard(lead, card(lead, 'th-ca0d0003', 'ask-hose0001', 'Buy a longer hose or move the water butt?'))
  })

  it('the status question names the card by its id and asks for needs-you with FOR_USER_ASK_SAME', async () => {
    const q = await sameAskQuestionFor(beans.id)
    expect(q).toContain('its card th-ca0d0001 "')
    expect(q).toContain('answer needs-you with that card\'s id in FOR_USER_ASK_SAME')
    expect(q).not.toContain('report waiting on it')
    const answer = readStatusReport('FOR_USER_STATE: needs-you\nFOR_USER_ASK: Your word on the sowing.\nFOR_USER_ASK_OWN: irreversible: seed cannot be taken back\nFOR_USER_ASK_SAME: th-ca0d0001\nFOR_USER_NOW: waiting on the sowing week')
    expect(answer).toMatchObject({ state: 'needs', same_as: 'th-ca0d0001' })
  })

  it('same_as with the card id, in other words than the card: one item for him, no clock', async () => {
    const r = await pointAt(beans, 'th-ca0d0001')
    expect(r.status, r.text).toBe(200)
    await pointsAt(beans, 'th-ca0d0001')
    const t = await getTask(beans.id)
    expect(t.phase).toBe('NEED_ACTION')
    expect(t.wait_until).toBeFalsy()
    expect(t.user_status?.ask).toBeUndefined()
    expect((t.user_status?.actions ?? []).filter((a) => a.kind === 'ask')).toEqual([])
  })

  it('same_as with the lead\'s id and other words: the card that names the subtask', async () => {
    const leeks = await subtask('Leek bed')
    await putCard(lead, card(lead, 'th-ca0d0004', 'ask-leek0001', 'Lift the leeks now or leave them in over the frost?', [leeks.id]))
    const r = await pointAt(leeks, lead)
    expect(r.status, r.text).toBe(200)
    await pointsAt(leeks, 'th-ca0d0004')
  })

  it('two open cards name it: the lead\'s id is refused with the fix, a card\'s id goes through', async () => {
    const herbs = await subtask('Herb spiral')
    await putCard(lead, card(lead, 'th-ca0d0005', 'ask-herb0001', 'Plant the mint in the spiral or in its own pot?', [herbs.id]))
    await putCard(lead, card(lead, 'th-ca0d0006', 'ask-herb0002', 'Edge the spiral with brick or with slate?', [herbs.id]))
    const refused = await pointAt(herbs, lead)
    expect(refused.status, refused.text).toBe(409)
    expect(refused.text).toContain('name you (th-ca0d0005, th-ca0d0006)')
    expect(refused.text).toContain('pass the id of the one that asks your decision')
    const r = await pointAt(herbs, 'th-ca0d0006')
    expect(r.status, r.text).toBe(200)
    await pointsAt(herbs, 'th-ca0d0006')
  })

  it('a card of another team, a closed card and a card that asks no more are each refused with why', async () => {
    const figs = await subtask('Fig wall')
    const other = (await ensureProjectLead('Orchard')).id
    await putCard(other, card(other, 'th-ca0d0007', 'ask-fig00001', 'Net the figs before the birds get them?'))
    await putCard(lead, { ...card(lead, 'th-ca0d0008', 'ask-fig00002', 'Prune the fig wall hard this year?', [figs.id]), closed: closedMark() } as OrgThread)
    await putCard(lead, { ...card(lead, 'th-ca0d0009', 'ask-fig00003', 'Tie the fig to wires or to canes?', [figs.id]), state: 'answered' } as OrgThread)
    const outside = await pointAt(figs, 'th-ca0d0007')
    expect(outside.status).toBe(409)
    expect(outside.text).toContain('No card th-ca0d0007 on a Threads list in your team')
    for (const id of ['th-ca0d0008', 'th-ca0d0009']) {
      const r = await pointAt(figs, id)
      expect(r.status).toBe(409)
      expect(r.text).toContain(`Card ${id}`)
      expect(r.text).toContain('is closed or no longer asks him')
    }
    const nobody = await pointAt(figs, 'abcd1234-5678')
    expect(nobody.status).toBe(409)
    expect(nobody.text).toContain('No task or card abcd1234-5678 in your team')
    expect((await getTask(figs.id)).status_report?.decision_owner).toBeUndefined()
  })
})

describe('he answers on the card a subtask points at', () => {
  it('its stopped session gets one note with his words and the card id, and never a second', async () => {
    const peas = await subtask('Pea frames')
    await putCard(lead, card(lead, 'th-ca0d0010', 'ask-pea00001', 'Build the pea frames from hazel or from bamboo?', [peas.id]))
    expect((await pointAt(peas, 'th-ca0d0010')).status).toBe(200)
    await pointsAt(peas, 'th-ca0d0010')
    await updateSessionRecord(peas.sid, { process_status: 'stopped' } as never)
    expect(sentTo(peas.sid)).toEqual([])
    await answers('th-ca0d0010', 'ask-pea00001', 'Hazel, cut from the bottom hedge.')
    await changeCard(lead, 'th-ca0d0010', { state: 'answered', reply: 'Hazel it is.' })
    await settle()
    expect((await getTask(peas.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: lead, answered: true } })
    expect(sentTo(peas.sid)).toHaveLength(1)
    const note = sentTo(peas.sid)[0]!.text
    expect(note).toContain('th-ca0d0010')
    expect(note).toContain('Hazel, cut from the bottom hedge.')
    expect(note).toContain('do not ask him again')
    expect((await getTask(peas.id)).status_report?.decision_owner?.told_at).toBeTruthy()
    await changeCard(lead, 'th-ca0d0010', { reply: 'Hazel it is, frames go up on Saturday.' })
    await settle()
    expect(sentTo(peas.sid)).toHaveLength(1)
  })

  it('told too when the card asks its next question at once, and when it is closed', async () => {
    const kale = await subtask('Kale cage')
    const chard = await subtask('Chard row')
    await putCard(lead, card(lead, 'th-ca0d0011', 'ask-kale0001', 'Cage the kale with fine mesh or coarse net?', [kale.id]))
    await putCard(lead, card(lead, 'th-ca0d0012', 'ask-char0001', 'Thin the chard row or leave it crowded?', [chard.id]))
    expect((await pointAt(kale, 'th-ca0d0011')).status).toBe(200)
    expect((await pointAt(chard, 'th-ca0d0012')).status).toBe(200)
    await pointsAt(kale, 'th-ca0d0011')
    await pointsAt(chard, 'th-ca0d0012')

    await answers('th-ca0d0011', 'ask-kale0001', 'Fine mesh.')
    await changeCard(lead, 'th-ca0d0011', { state: 'needs', askId: 'ask-kale0002', ask: 'Peg the mesh down or weigh it with bricks?' })
    await answers('th-ca0d0012', 'ask-char0001', 'Thin it.')
    await changeCard(lead, 'th-ca0d0012', { state: 'answered', closed: closedMark() })
    await settle()

    for (const [task, words] of [[kale, 'Fine mesh.'], [chard, 'Thin it.']] as const) {
      expect((await getTask(task.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: lead, answered: true } })
      expect(sentTo(task.sid)).toHaveLength(1)
      expect(sentTo(task.sid)[0]!.text).toContain(words)
    }
  })

  it('a card taken back with no word of his puts the subtask\'s own ask back, and sends nothing', async () => {
    const squash = await subtask('Squash mound')
    await putCard(lead, card(lead, 'th-ca0d0013', 'ask-squa0001', 'Grow the squash on the mound or up the fence?', [squash.id]))
    expect((await pointAt(squash, 'th-ca0d0013')).status).toBe(200)
    await pointsAt(squash, 'th-ca0d0013')
    await changeCard(lead, 'th-ca0d0013', { state: 'answered', reply: 'No need to choose: the mound washed out.' })
    await settle()
    expect((await getTask(squash.id)).user_status).toMatchObject({ state: 'needs' })
    expect(sentTo(squash.sid)).toEqual([])
  })

  it('works with the reply-tag experiment off: the pointer reads its card all the same', async () => {
    await setSwitches({ threads_reply_tag: false })
    await vi.waitFor(() => expect(replyTagNow()).toBe(false), { timeout: 5000 })
    const beet = await subtask('Beet patch')
    await putCard(lead, card(lead, 'th-ca0d0014', 'ask-beet0001', 'Lime the beet patch before sowing?', [beet.id]))
    expect((await pointAt(beet, 'th-ca0d0014')).status).toBe(200)
    await pointsAt(beet, 'th-ca0d0014')
    await answers('th-ca0d0014', 'ask-beet0001', 'Yes, lime it.')
    await settle()
    expect(sentTo(beet.sid)).toHaveLength(1)
  })
})

describe('where a pointer to a card stands (pure)', () => {
  const owner = { id: 'lead', title: 'Allotment lead', org_role: 'lead', phase: 'IN_PROGRESS', status: 'in_progress' } as Task
  const asked = card('lead', 'th-ca0d0020', 'ask-pure0001', 'Mulch the paths with bark or straw?')
  const ref = { taskId: 'lead', thread: asked.id, decisionId: 'ask-pure0001', askKey: askKey(asked.ask), at: ago(10) }
  const his = { id: 'tm-ca0d0001', at: ago(5), text: 'What does bark cost?', via: 'chat' as const }

  it('his question back is his reply: the pointer reads answered, whether the card still asks or went on', () => {
    for (const state of ['needs', 'working'] as const) {
      const replied = { ...asked, state, messages: [his] } as unknown as OrgThread
      expect(cardPointed(owner, [replied], ref), state).toMatchObject({ id: 'lead', card: asked.id, answered: true })
    }
    // With no word of his the card still asks, and the pointer holds.
    expect(cardPointed(owner, [asked], ref)?.answered).toBeUndefined()
    expect(cardPointed(owner, [asked], ref)).toMatchObject({ id: 'lead', card: asked.id })
  })

  it('words from before the pointer are no answer; a finished lead\'s card still reads his later words', () => {
    const early = { ...asked, state: 'answered', messages: [{ ...his, at: ago(20) }] } as OrgThread
    expect(cardPointed(owner, [early], ref)).toBeUndefined()
    const later = { ...asked, messages: [{ ...his, text: 'Bark.' }] } as OrgThread
    expect(cardPointed({ ...owner, phase: 'COMPLETE' } as Task, [later], ref)).toMatchObject({ answered: true })
  })

  const file = (t: OrgThread[]) => ({ version: 1, taskId: 'lead', threads: t }) as never
  const said = (t: OrgThread, text: string, askId: string) =>
    fileMessage(file([t]), { text, via: 'follow-up', threadId: t.id, at: ago(5), answers: { ask_id: askId } } as never).thread

  it('any reply of his that names the pointed decision reads answered: a question, a "first", a choice in words', () => {
    for (const text of ['What does bark cost?', 'Tell me the price of both first', 'Bark.']) {
      expect(cardPointed(owner, [said(asked, text, 'ask-pure0001')], ref), text).toMatchObject({ answered: true })
    }
  })

  it('a choice he pressed is his answer, though its label reads like putting off and the card dropped its choices', () => {
    const picks = { ...asked, options: [{ label: 'Wait until spring' }, { label: 'Sow now' }] } as unknown as OrgThread
    const pointer = pointerTo(cardAsk(owner, picks), ago(10))
    const after = said(picks, 'Wait until spring', 'ask-pure0001')
    expect(after.options).toBeUndefined()
    expect(cardPointed(owner, [after], pointer)).toMatchObject({ answered: true })
  })

  it('a reply with no decision id is one to the pointed decision only until the card asks another', () => {
    const reply = { ...his, text: 'Bark.' }
    const next = { ask: 'Peg the mesh down or use bricks?', askId: 'ask-pure0002', messages: [reply] }
    // Reworded while it waited, so it has waited since before the pointer: his later word is to the new one.
    expect(hisAnswersSince({ ...asked, ...next } as OrgThread, ref)).toEqual([])
    // Put before him again since his word: whether it answered the pointed one is not certain, so no.
    expect(hisAnswersSince({ ...asked, ...next, needsAt: ago(2) } as OrgThread, ref)).toEqual([])
    // Settled, still holding the pointed decision: it counts, whatever the card's state.
    expect(hisAnswersSince({ ...asked, state: 'working', messages: [reply] } as unknown as OrgThread, ref)).toEqual(['Bark.'])
    // An id the card minted for itself is no decision id a pointer holds: read as no id.
    const { decisionId: _none, ...byWords } = ref
    const minted = { ...reply, answers: { ask_id: 'ak-pure000002' } }
    expect(hisAnswersSince({ ...asked, ...next, askId: 'ak-pure000002', messages: [minted] } as unknown as OrgThread, byWords)).toEqual([])
    expect(hisAnswersSince({ ...asked, askId: 'ak-pure000001', messages: [minted] } as unknown as OrgThread, byWords)).toEqual(['Bark.'])
    // A card that says its question only in its summary reads other words once settled: still his answer.
    const { ask: _ask, askId: _id, ...bare } = asked
    const settled = { ...bare, state: 'answered', reply: 'Bark it is.', messages: [reply] } as OrgThread
    const { decisionId: _decision, ...unnamed } = ref
    expect(hisAnswersSince(settled, unnamed)).toEqual(['Bark.'])
  })
})

describe('only his answer to the pointed decision tells the subtask', () => {
  const noteless = async (s: { id: string; sid: string }) => {
    expect((await getTask(s.id)).user_status?.sameAsk?.answered).toBeUndefined()
    expect(sentTo(s.sid)).toEqual([])
  }
  /** A subtask pointing at a card of the lead that names it. */
  async function pointing(title: string, threadId: string, askId: string, ask: string) {
    const s = await subtask(title)
    await putCard(lead, card(lead, threadId, askId, ask, [s.id]))
    const r = await pointAt(s, threadId)
    expect(r.status, r.text).toBe(200)
    await pointsAt(s, threadId)
    return s
  }
  const catchUp = async () => {
    const m = await import('../../src/core/sessions/card-answered.js') as { runCardAnswers?: () => Promise<string[]> }
    await m.runCardAnswers?.()
  }

  it('his answer to the card\'s next decision is not one to the decision pointed at', async () => {
    const s = await pointing('Mesh pegs', 'th-ca0d0030', 'ask-mesh0001', 'Net the brassicas with fine mesh or with fleece?')
    await changeCard(lead, 'th-ca0d0030', { askId: 'ask-mesh0002', ask: 'Peg the mesh down or use bricks?' })
    await settle()
    await answers('th-ca0d0030', 'ask-mesh0002', 'Bricks')
    await settle()
    await noteless(s)
    expect((await getTask(s.id)).user_status?.state).toBe('needs')
  })

  it('his Follow up with no decision id to the card\'s next question is not one to the decision pointed at', async () => {
    const s = await pointing('Slug line', 'th-ca0d0038', 'ask-slug0001', 'Keep the slugs off with copper tape or with grit?')
    // Reworded while it still waits on him, as a card write in place leaves it.
    await changeCard(lead, 'th-ca0d0038', { askId: 'ask-slug0002', ask: 'Lay the grit before the rain or after it?' })
    await settle()
    await fileThreadMessage(lead, { text: 'Before it.', images: [], via: 'follow-up', threadId: 'th-ca0d0038', at: new Date().toISOString(), key: 'slug-1' })
    await settle()
    await catchUp()
    await noteless(s)
    expect((await getTask(s.id)).user_status?.state).toBe('needs')
  })

  it('a question back is his reply: the subtask is told with it and judges what it decides', async () => {
    const s = await pointing('Path bark', 'th-ca0d0031', 'ask-bark0001', 'Cover the path with bark or with gravel?')
    await answers('th-ca0d0031', 'ask-bark0001', 'What does bark cost?')
    await settle()
    await vi.waitFor(() => expect(sentTo(s.sid)).toHaveLength(1), { timeout: 5000 })
    expect(sentTo(s.sid)[0]!.text).toContain('He wrote there: "What does bark cost?"')
    expect(sentTo(s.sid)[0]!.text).toContain('ask it as a new decision')
    await catchUp()
    expect(sentTo(s.sid)).toHaveLength(1)
  })

  /** The notes that name a card: the report a test writes draws other notes of Walnut's own. */
  const notes = (s: { sid: string }) => sentTo(s.sid).filter((m) => m.text.includes('th-ca0d'))

  /** His question back reaches the subtask; then its report is rewritten, so it holds no pointer. */
  async function toldQuestion(title: string, threadId: string, askId: string, ask: string) {
    const s = await pointing(title, threadId, askId, ask)
    await answers(threadId, askId, 'What would each cost?')
    await settle()
    await vi.waitFor(() => expect(notes(s)).toHaveLength(1), { timeout: 5000 })
    const r = await call('PUT', `/api/v1/tasks/${s.id}/report`, { state: 'working', now: 'pricing the two' }, s.sid)
    expect(r.status, r.text).toBe(200)
    await settle()
    const t = await getTask(s.id)
    expect(t.status_report?.decision_owner).toBeUndefined()
    // It still follows that card, pointer or none.
    expect(t.card_follows).toMatchObject([{ node: lead, threadId }])
    return s
  }

  it('his answer after his question back reaches the subtask too: the new words alone, once', async () => {
    const s = await toldQuestion('Cold frame', 'th-ca0d0040', 'ask-cold0001', 'Glaze the cold frame with glass or with plastic?')
    expect((await readThreads(lead)).threads.find((t) => t.id === 'th-ca0d0040')?.state).toBe('working')
    await answers('th-ca0d0040', 'ask-cold0001', 'Glass, the old panes.')
    await catchUp()
    expect(notes(s)).toHaveLength(2)
    const second = notes(s)[1]!.text
    expect(second).toContain('th-ca0d0040')
    expect(second).toContain('Glass, the old panes.')
    expect(second).not.toContain('What would each cost?')
    await catchUp()
    expect(notes(s)).toHaveLength(2)
    // A later word with no decision id, typed on the same card: still to that decision.
    await fileThreadMessage(lead, { text: 'Start with the small one.', images: [], via: 'follow-up', threadId: 'th-ca0d0040', at: new Date().toISOString(), key: 'cold-1' })
    failNext.on = true
    await catchUp()
    expect(notes(s)).toHaveLength(2)
    await catchUp()
    expect(notes(s)).toHaveLength(3)
    expect(notes(s)[2]!.text).toContain('Start with the small one.')
    expect(notes(s)[2]!.text).not.toContain('Glass, the old panes.')
  })

  it('after the first note, a card closed or asking a new decision with no more words says nothing', async () => {
    const closed = await toldQuestion('Rain gauge', 'th-ca0d0041', 'ask-rain0001', 'Fix the rain gauge to the post or the wall?')
    const anew = await toldQuestion('Seed tin', 'th-ca0d0042', 'ask-tins0001', 'Keep the seed in tins or in paper?')
    await changeCard(lead, 'th-ca0d0041', { state: 'answered', closed: closedMark() })
    await changeCard(lead, 'th-ca0d0042', { state: 'needs', askId: 'ask-tins0002', ask: 'Label the tins by month or by bed?', needsAt: new Date().toISOString() })
    await settle()
    await catchUp()
    expect(notes(closed)).toHaveLength(1)
    expect(notes(anew)).toHaveLength(1)
    // His answer to the new decision is not one more word on the old.
    await answers('th-ca0d0042', 'ask-tins0002', 'By bed.')
    await settle()
    await catchUp()
    expect(notes(anew)).toHaveLength(1)
    for (const s of [closed, anew]) expect((await getTask(s.id)).card_follows ?? []).toEqual([])
  })

  it('a task the write check had pointed at the card gets one note for one answer', async () => {
    const s = await pointing('Twine reel', 'th-ca0d0043', 'ask-twin0001', 'Tie the raspberries with twine or with clips?')
    const { followed, runStandingEnded } = await import('../../src/core/sessions/standing-asks.js')
    await setSwitches({ asks_once_across_org: true, asks_standing_tell: true })
    await followed(s.id, { node: lead, threadId: 'th-ca0d0043', title: 'Tie the raspberries', ask: 'Tie the raspberries with twine or with clips?', at: ago(30), open: true } as never)
    await answers('th-ca0d0043', 'ask-twin0001', 'Twine.')
    await settle()
    await vi.waitFor(() => expect(notes(s)).toHaveLength(1), { timeout: 5000 })
    await call('PUT', `/api/v1/tasks/${s.id}/report`, { state: 'working', now: 'tying in the canes' }, s.sid)
    await settle()
    await runStandingEnded()
    await catchUp()
    expect(notes(s)).toHaveLength(1)
    await setSwitches({ asks_once_across_org: false, asks_standing_tell: false })
  })

  it('his id-less answer to a second question in place is none to the pointed one, though a third is asked', async () => {
    const s = await pointing('Compost lid', 'th-ca0d0044', 'ask-lids0001', 'Lid the compost bay with boards or with carpet?')
    await changeCard(lead, 'th-ca0d0044', { askId: 'ask-lids0002', ask: 'Turn the heap this week or next?' })
    await settle()
    await fileThreadMessage(lead, { text: 'Next week.', images: [], via: 'follow-up', threadId: 'th-ca0d0044', at: new Date().toISOString(), key: 'lids-1' })
    await changeCard(lead, 'th-ca0d0044', { state: 'needs', askId: 'ask-lids0003', ask: 'Add lime to the heap or leave it?', needsAt: new Date().toISOString() })
    await settle()
    await catchUp()
    await noteless(s)
    expect((await getTask(s.id)).user_status?.state).toBe('needs')
  })

  it('asked anew after his word and pointed at again: one note with what is still owed and his new answer', async () => {
    const s = await toldQuestion('Water barrel', 'th-ca0d0045', 'ask-barl0001', 'Stand the water barrel by the shed or the gate?')
    await answers('th-ca0d0045', 'ask-barl0001', 'Not by the gate.')
    await changeCard(lead, 'th-ca0d0045', { state: 'needs', askId: 'ask-barl0002', ask: 'Raise the barrel on bricks or on a pallet?', needsAt: new Date().toISOString() })
    const r = await pointAt(s, 'th-ca0d0045')
    expect(r.status, r.text).toBe(200)
    await pointsAt(s, 'th-ca0d0045')
    await answers('th-ca0d0045', 'ask-barl0002', 'Bricks.')
    await settle()
    await catchUp()
    expect(notes(s)).toHaveLength(2)
    expect(notes(s)[1]!.text).toContain('Not by the gate. / Bricks.')
    await catchUp()
    expect(notes(s)).toHaveLength(2)
  })

  it('the lead\'s only open card is not taken for being the only one: refused with the card ids', async () => {
    const solo = (await ensureProjectLead('Greenhouse')).id
    const pear = await subtask('Old pear', solo, 'Greenhouse')
    await putCard(solo, card(solo, 'th-ca0d0034', 'ask-shed0009', 'Paint the tool shed before winter?'))
    const refused = await pointAt(pear, solo, 'Fell the old pear tree by the gate?')
    expect(refused.status, refused.text).toBe(409)
    expect(refused.text).toContain('Open there: th-ca0d0034.')
    expect((await getTask(pear.id)).status_report?.decision_owner).toBeUndefined()
    const same = await pointAt(pear, solo, 'Paint the tool shed before winter?')
    expect(same.status, same.text).toBe(200)
    expect((await getTask(pear.id)).status_report?.decision_owner).toMatchObject({ taskId: solo, thread: 'th-ca0d0034' })
  })

  it('a note that failed to send goes on the clock\'s next pass, once', async () => {
    const s = await pointing('Bean poles', 'th-ca0d0035', 'ask-pole0001', 'Stake the beans with hazel or with bamboo?')
    failNext.on = true
    await answers('th-ca0d0035', 'ask-pole0001', 'Hazel.')
    await changeCard(lead, 'th-ca0d0035', { state: 'answered' })
    await settle()
    expect(failNext.on).toBe(false)
    expect(sentTo(s.sid)).toEqual([])
    expect((await getTask(s.id)).status_report?.decision_owner?.told_at).toBeUndefined()
    await catchUp()
    expect(sentTo(s.sid)).toHaveLength(1)
    await catchUp()
    expect(sentTo(s.sid)).toHaveLength(1)
  })

  it('with no session when he answered, the note goes once one is there', async () => {
    const s = await pointing('Gate post', 'th-ca0d0036', 'ask-gate0001', 'Set the gate post in concrete or in gravel?')
    await updateSessionRecord(s.sid, { archived: true } as never)
    await answers('th-ca0d0036', 'ask-gate0001', 'Gravel.')
    await changeCard(lead, 'th-ca0d0036', { state: 'answered' })
    await settle()
    await catchUp()
    expect(sentTo(s.sid)).toEqual([])
    await updateSessionRecord(s.sid, { archived: false } as never)
    await settle()
    await catchUp()
    expect(sentTo(s.sid)).toHaveLength(1)
  })

  it('a password in his words does not reach the other session', async () => {
    const s = await pointing('Shed lock', 'th-ca0d0037', 'ask-lock0001', 'Open the shed with the keypad or the key?')
    await answers('th-ca0d0037', 'ask-lock0001', 'Keypad. The password is hunter2') // a made-up example value, not a real one
    await changeCard(lead, 'th-ca0d0037', { state: 'answered' })
    await settle()
    expect(sentTo(s.sid)).toHaveLength(1)
    expect(sentTo(s.sid)[0]!.text).toContain('Keypad.')
    expect(sentTo(s.sid)[0]!.text).not.toContain('hunter2')
  })
})
