/**
 * A task whose decision is already asked on a card of its lead points at that card
 * (src/core/org/card-pointer.ts, src/core/decision-owner.ts, src/core/sessions/card-answered.ts).
 *
 * On invented garden data: the one thing a subtask has left is a decision on a card of its lead.
 * Reporting that it waits on the lead would wake it again and again with nothing new, so `same_as`
 * must accept the card, and also the lead when the lead holds many cards.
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
import { followPlaceOf } from '../helpers/standing-mark.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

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
import { fileThreadMessage, mergeThread, moveThread, readThreads, splitThread, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { boxFields } from '../../src/core/org/thread-capture.js'
import { replyOnThread } from '../../src/core/org/thread-reply.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { sameAskQuestionFor } from '../../src/core/same-ask-tree.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { cardAsk, cardPointed, goneOn, hisAnswersSince, pointerTo } from '../../src/core/org/card-pointer.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup-rules.js'
import { fileMessage } from '../../src/core/org/threads-model.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { answerBeforeAskNow, setAnswerBeforeAsk } from '../../src/core/org/answer-before-ask-switch.js'
import { bindDecisionOwnerNow } from '../../src/core/decision-owner.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import { exactWords } from '../../src/core/same-ask.js'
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

const catchUp = async () => {
  const m = await import('../../src/core/sessions/card-answered.js') as { runCardAnswers?: () => Promise<string[]> }
  await m.runCardAnswers?.()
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
  // The sessions here have no process: a tick of the monitor marks them failed in the middle of a test.
  vi.spyOn(SessionHealthMonitor.prototype, 'start').mockImplementation(() => {})
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  lead = (await ensureProjectLead(PROJECT)).id
  await setSwitches({ threads_reply_tag: true, asks_once_across_org: true })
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

})

describe('where a pointer to a card stands (pure)', () => {
  const owner = { id: 'lead', title: 'Allotment lead', org_role: 'lead', phase: 'IN_PROGRESS', status: 'in_progress' } as Task
  const asked = card('lead', 'th-ca0d0020', 'ask-pure0001', 'Mulch the paths with bark or straw?')
  const ref = { taskId: 'lead', thread: asked.id, decisionId: 'ask-pure0001', askKey: exactWords(asked.ask), at: ago(10) }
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
    // It is of the question that waited there as it was set, whatever its words (an older Walnut kept only some of them): his reply to that is the answer.
    expect(hisAnswersSince({ ...asked, ...next, askId: 'ak-pure000002', messages: [minted] } as unknown as OrgThread, byWords)).toEqual(['Bark.'])
    // Put before him after the pointer was set: another question.
    expect(hisAnswersSince({ ...asked, ...next, askId: 'ak-pure000002', needsAt: ago(2), messages: [minted] } as unknown as OrgThread, byWords)).toEqual([])
    expect(hisAnswersSince({ ...asked, askId: 'ak-pure000001', messages: [minted] } as unknown as OrgThread, byWords)).toEqual(['Bark.'])
    // The same with a pointer that has a decision id: the card asked it again under an id it minted.
    const again = { ...asked, askId: 'ak-pure000002', messages: [minted] } as unknown as OrgThread
    expect(hisAnswersSince(again, ref)).toEqual(['Bark.'])
    expect(hisAnswersSince({ ...again, ask: next.ask } as OrgThread, ref)).toEqual([])
    // The same under a new decision id, as the store gives a card that asks again after his word: no other
    // question, and his pick that names the new id is an answer to the pointed one.
    const anew = { ...asked, askId: 'ask-pure0009', needsAt: ago(2), messages: [{ ...reply, answers: { ask_id: 'ask-pure0009' } }] } as unknown as OrgThread
    expect(hisAnswersSince(anew, ref)).toEqual(['Bark.'])
    expect(goneOn(anew, ref)).toBe(false)
    expect(hisAnswersSince({ ...anew, ask: next.ask } as OrgThread, ref)).toEqual([])
    expect(goneOn({ ...anew, ask: next.ask } as OrgThread, ref)).toBe(true)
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
    failNext.on = true
    await fileThreadMessage(lead, { text: 'Start with the small one.', images: [], via: 'follow-up', threadId: 'th-ca0d0040', at: new Date().toISOString(), key: 'cold-1' })
    await vi.waitFor(() => expect(failNext.on).toBe(false), { timeout: 5000 })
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

  it('a task an older Walnut also told to leave its ask to the card gets one note for one answer', async () => {
    const s = await pointing('Twine reel', 'th-ca0d0043', 'ask-twin0001', 'Tie the raspberries with twine or with clips?')
    const { runStandingEnded } = await import('../../src/core/sessions/standing-asks.js')
    await followPlaceOf(s.id, lead, 'th-ca0d0043')
    await answers('th-ca0d0043', 'ask-twin0001', 'Twine.')
    await settle()
    await vi.waitFor(() => expect(notes(s)).toHaveLength(1), { timeout: 5000 })
    await call('PUT', `/api/v1/tasks/${s.id}/report`, { state: 'working', now: 'tying in the canes' }, s.sid)
    await settle()
    await runStandingEnded()
    await catchUp()
    expect(notes(s)).toHaveLength(1)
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
    // No session to tell when he answered: his words stay owed.
    await updateSessionRecord(s.sid, { archived: true } as never)
    await answers('th-ca0d0045', 'ask-barl0001', 'Not by the gate.')
    await changeCard(lead, 'th-ca0d0045', { state: 'needs', askId: 'ask-barl0002', ask: 'Raise the barrel on bricks or on a pallet?', needsAt: new Date().toISOString() })
    await settle()
    expect(notes(s)).toHaveLength(1)
    await updateSessionRecord(s.sid, { archived: false } as never)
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

  /** His question back reaches the subtask, which still waits on the card by its pointer. */
  async function askedBack(title: string, threadId: string, askId: string, ask: string) {
    const s = await pointing(title, threadId, askId, ask)
    await answers(threadId, askId, 'What would each cost?')
    await settle()
    await vi.waitFor(() => expect(notes(s)).toHaveLength(1), { timeout: 5000 })
    await vi.waitFor(async () => expect((await getTask(s.id)).card_follows).toMatchObject([{ node: lead, threadId }]), { timeout: 5000 })
    expect((await getTask(s.id)).status_report?.decision_owner?.told_at).toBeTruthy()
    return s
  }
  const asksNow = (threadId: string, over: Partial<OrgThread>) => changeCard(lead, threadId, { state: 'needs', needsAt: new Date().toISOString(), ...over })
  /** The id his page names in an answer: the one the card shows then. */
  const shownId = async (threadId: string) => (await readThreads(lead)).threads.find((t) => t.id === threadId)!.askId!
  const types = (threadId: string, text: string, node = lead) =>
    fileThreadMessage(node, { text, images: [], via: 'follow-up', threadId, at: new Date().toISOString(), key: `typed-${threadId}-${text}` })

  for (const [how, threadId, first, again] of [
    ['under its id', 'th-ca0d0050', 'ask-mint0001', 'ask-mint0001'],
    ['under an id the card minted', 'th-ca0d0051', 'ask-mint0002', 'ak-mint000009'],
  ] as const) {
    it(`the same decision asked again ${how} after his question back: his pick reaches the subtask, once`, async () => {
      const s = await askedBack(`Mint pot ${threadId}`, threadId, first, 'Keep the mint in a pot or in the bed?')
      await asksNow(threadId, { askId: again, reply: 'A pot costs little. Which do you want?' })
      await settle()
      await catchUp()
      expect(notes(s)).toHaveLength(1)
      await answers(threadId, await shownId(threadId), 'In a pot.')
      await changeCard(lead, threadId, { state: 'answered' })
      await settle()
      await catchUp()
      expect(notes(s)).toHaveLength(2)
      expect(notes(s)[1]!.text).toContain('Only his new words: "In a pot."')
      await catchUp()
      expect(notes(s)).toHaveLength(2)
    })
  }

  it('a card of its own that asks him, named at a turn end: nothing is said of it, and a card of its own that asks no more still is', async () => {
    const s = await subtask('Dahlia bed')
    await putCard(s.id, card(s.id, 'th-ca0d00b1', 'ask-dahl0001', 'Lift the dahlias before the frost or leave them in?'))
    const said = (same: string) => readStatusReport(`FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${s.title} cannot start until you have said how.\nFOR_USER_ASK_OWN: irreversible: ${KIND.user_kind_why}\nFOR_USER_ASK_SAME: ${same}\nFOR_USER_NOW: ready to dig`)!
    const { pendingRiding } = await import('../../src/core/sessions/status-riding.js')
    expect(await applyStatusAnswer(s.id, s.sid, said('th-ca0d00b1'), Date.now())).toBeTruthy()
    expect(pendingRiding(s.sid)?.text ?? '').not.toContain('does not hold')
    expect((await getTask(s.id)).status_report?.same_as_unbound).toBeUndefined()
    await changeCard(s.id, 'th-ca0d00b1', { state: 'answered' })
    expect(await applyStatusAnswer(s.id, s.sid, said('th-ca0d00b1'), Date.now() + 1000)).toBeTruthy()
    expect(pendingRiding(s.sid)?.text ?? '').toContain('does not hold')
  })

  it('pointed at again at a turn end while the card asks it again: a fresh pointer, and his pick is told once', async () => {
    const s = await askedBack('Thyme step', 'th-ca0d0052', 'ask-thym0001', 'Plant the thyme on the step or in the wall?')
    const told = (await getTask(s.id)).status_report!.decision_owner!
    await asksNow('th-ca0d0052', { reply: 'Both cost the same. Which do you want?' })
    const said = readStatusReport(`FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${s.title} cannot start until you have said how.\nFOR_USER_ASK_OWN: irreversible: ${KIND.user_kind_why}\nFOR_USER_ASK_SAME: th-ca0d0052\nFOR_USER_NOW: ready to plant`)!
    // The turn his question back began, not the one that pointed.
    expect(await applyStatusAnswer(s.id, s.sid, said, Date.now(), { bound: { sid: s.sid, since: told.told_at } })).toBeTruthy()
    await settle()
    const t = await getTask(s.id)
    expect(t.status_report?.decision_owner).toMatchObject({ taskId: lead, thread: 'th-ca0d0052' })
    expect(t.status_report?.decision_owner?.told_at).toBeUndefined()
    expect(t.status_report!.decision_owner!.at! > told.at!).toBe(true)
    expect(t.user_status?.sameAsk?.answered).toBeUndefined()
    await answers('th-ca0d0052', await shownId('th-ca0d0052'), 'In the wall.')
    await settle()
    await catchUp()
    expect(notes(s)).toHaveLength(2)
    expect(notes(s)[1]!.text).toContain('He wrote there: "In the wall."')
  })

  it('the card goes on to another decision while the subtask still waits on it: told once why, after its turn', async () => {
    const s = await askedBack('Bird bath', 'th-ca0d0053', 'ask-bath0001', 'Set the bird bath on the lawn or by the pond?')
    // It may be acting on his words in this turn: nothing yet.
    await updateSessionRecord(s.sid, { process_status: 'running' } as never)
    await asksNow('th-ca0d0053', { askId: 'ask-bath0002', ask: 'Fill the bath from the butt or from the tap?' })
    await settle()
    await catchUp()
    expect(notes(s)).toHaveLength(1)
    await updateSessionRecord(s.sid, { process_status: 'idle' } as never)
    await catchUp()
    expect(notes(s)).toHaveLength(2)
    expect(notes(s)[1]!.text).toContain('went on to another question.')
    expect(notes(s)[1]!.text).toContain('If it does not and you still need your decision, ask him yourself, as a new one')
    expect((await getTask(s.id)).card_follows ?? []).toEqual([])
    await answers('th-ca0d0053', 'ask-bath0002', 'From the butt.')
    await settle()
    await catchUp()
    expect(notes(s)).toHaveLength(2)
  })

  it('a reply he types with no decision id is told when it lands, before the card\'s next question and with no clock', async () => {
    const s = await toldQuestion('Glass pane', 'th-ca0d0054', 'ask-pane0001', 'Mend the frame with glass or with plastic?')
    await types('th-ca0d0054', 'Glass, the old panes.')
    await vi.waitFor(() => expect(notes(s)).toHaveLength(2), { timeout: 5000 })
    expect(notes(s)[1]!.text).toContain('Glass, the old panes.')
    await asksNow('th-ca0d0054', { askId: 'ak-pane000002', ask: 'Hinge the lid at the back or at the side?' })
    // To the next question, or unsure: no answer to this one.
    await types('th-ca0d0054', 'At the back.')
    await settle()
    await catchUp()
    expect(notes(s)).toHaveLength(2)
  })

  for (const pointerOnly of [false, true]) {
    it(`a card moved to a task of another area ${pointerOnly ? 'leaving a pointer' : 'leaving a copy'}: only his words from before, under the old holder's name`, async () => {
      await setSwitches({ threads_pop_up: pointerOnly })
      await vi.waitFor(() => expect(threadsPopUpNow()).toBe(pointerOnly), { timeout: 5000 })
      const threadId = pointerOnly ? 'th-ca0d0056' : 'th-ca0d0055'
      const s = await toldQuestion(`Rose bed ${threadId}`, threadId, `ask-rose000${pointerOnly ? 2 : 1}`, 'Move the roses to the front or the back?')
      await updateSessionRecord(s.sid, { archived: true } as never)
      await types(threadId, 'To the front.')
      await settle()
      await new Promise((r) => setTimeout(r, 10))
      const other = (await addTask({ title: `Private greenhouse plan ${threadId}` } as never)).task.id
      await updateTaskRaw(other, { threads_on: true, phase: 'IN_PROGRESS', router_area_id: 'area-kitchen' } as never, { source: 'test' })
      await moveThread({ threadId, from: { task: lead, title: 'Lead' }, to: { task: other, title: 'Private greenhouse plan' }, by: `task:${lead}`, kind: 'hand' })
      expect((await readThreads(lead)).threads.find((t) => t.id === threadId)?.messages.length === 0).toBe(pointerOnly)
      await changeCard(other, threadId, { title: 'Heating for the private plan' })
      await new Promise((r) => setTimeout(r, 10))
      await types(threadId, 'Words only for the private plan.', other)
      await updateSessionRecord(s.sid, { archived: false } as never)
      await catchUp()
      expect(notes(s)).toHaveLength(2)
      const last = notes(s)[1]!.text
      expect(last).toContain('Only his new words: "To the front."')
      expect(last).toContain('Move the roses to the front')
      expect(last).toContain(`(${lead})`)
      expect(last).toContain(`was moved to the task ${other} (thread_get {"id":"${threadId}","task":"${lead}"} reads it)`)
      expect(last).not.toContain('rivate')
      expect((await getTask(s.id)).card_follows ?? []).toEqual([])
      await types(threadId, 'More for the private plan.', other)
      await catchUp()
      expect(notes(s)).toHaveLength(2)
      await setSwitches({ threads_pop_up: false })
    })
  }

  it('a card merged into another: his words from before it alone, never the other card\'s', async () => {
    const s = await toldQuestion('Lawn edge', 'th-ca0d0057', 'ask-edge0001', 'Edge the lawn with steel or with brick?')
    await putCard(lead, { ...card(lead, 'th-ca0d0058', 'ask-edge0001', 'Edge the lawn with steel or with brick?'), title: 'Kept card about edges', state: 'working' } as OrgThread)
    await updateSessionRecord(s.sid, { archived: true } as never)
    await types('th-ca0d0058', 'On the other card.')
    await types('th-ca0d0057', 'Steel.')
    await settle()
    await new Promise((r) => setTimeout(r, 10))
    await mergeThread(lead, 'th-ca0d0057', 'th-ca0d0058', 'human')
    await new Promise((r) => setTimeout(r, 10))
    await types('th-ca0d0058', 'After the merge.')
    await updateSessionRecord(s.sid, { archived: false } as never)
    await catchUp()
    expect(notes(s)).toHaveLength(2)
    expect(notes(s)[1]!.text).toContain('Only his new words: "Steel."')
    expect(notes(s)[1]!.text).toContain('was merged into card th-ca0d0058 "Kept card about edges"')
    for (const words of ['On the other card.', 'After the merge.']) expect(notes(s)[1]!.text).not.toContain(words)
    expect((await getTask(s.id)).card_follows ?? []).toEqual([])
  })

  it('a long answer keeps its end and the newest of several replies, and says it is cut and how to read it', async () => {
    const s = await toldQuestion('Long bed', 'th-ca0d0059', 'ask-long0001', 'Edge the long bed with oak or with larch?')
    const thinking = 'I looked at both beds this morning and the soil on the left side is wet, so I kept thinking about it. '.repeat(5)
    await answers('th-ca0d0059', 'ask-long0001', `${thinking}So: larch.`)
    await vi.waitFor(() => expect(notes(s)).toHaveLength(2), { timeout: 5000 })
    const one = notes(s)[1]!.text
    expect(one).toContain('So: larch."')
    const read = /thread_get (\{.*?\}) reads the whole/.exec(one)
    expect(read, one).toBeTruthy()
    // The call it names finds the card, which is not on the subtask's own Threads.
    const named = JSON.parse(read![1]!) as { id: string; task: string }
    const got = await fetch(`${base}/api/v1/tasks/${named.task}/threads/${named.id}`, { headers: { 'x-walnut-caller-sid': s.sid } })
    expect(got.status).toBe(200)
    expect(await got.text()).toContain('So: larch.')
    await updateSessionRecord(s.sid, { archived: true } as never)
    await types('th-ca0d0059', `${thinking}Oak was close.`)
    await types('th-ca0d0059', 'Order it on Friday.')
    await settle()
    await updateSessionRecord(s.sid, { archived: false } as never)
    await catchUp()
    expect(notes(s)).toHaveLength(3)
    expect(notes(s)[2]!.text).toContain('Oak was close. / Order it on Friday."')
  })

  it('the lead\'s only open card is not taken for being the only one, nor for its words: refused with the card ids, one card or several, and an id goes through', async () => {
    const solo = (await ensureProjectLead('Greenhouse')).id
    const pear = await subtask('Old pear', solo, 'Greenhouse')
    const SHED = 'Paint the tool shed before winter?'
    await putCard(solo, card(solo, 'th-ca0d0034', 'ask-shed0009', SHED))
    const refused = async (ask: string, ids: RegExp) => {
      const r = await pointAt(pear, solo, ask)
      expect(r.status, r.text).toBe(409)
      expect(r.text).toMatch(ids)
      expect((await getTask(pear.id)).status_report?.decision_owner).toBeUndefined()
    }
    for (const ask of ['Fell the old pear tree by the gate?', SHED]) await refused(ask, /Open there: th-ca0d0034\./)
    await putCard(solo, card(solo, 'th-ca0d003a', 'ask-pear0009', 'Fell the old pear tree by the gate?'))
    await refused('Fell the old pear tree by the gate?', /Open there: th-ca0d00(34|3a), th-ca0d00(34|3a)\./)
    const named = await pointAt(pear, 'th-ca0d003a')
    expect(named.status, named.text).toBe(200)
    expect((await getTask(pear.id)).status_report?.decision_owner).toMatchObject({ taskId: solo, thread: 'th-ca0d003a' })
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

/** 2026-12-27: the lead asked on its card, then answered another request there. The card kept the decision (org/undecided.ts), and both statuses said that later answer as the question. */
describe('the lead answers something else on the card that asks', () => {
  const Q = 'Stop the pump from afar, carry on or not?', LATER = 'The seed list is sorted by month now.', ID = 'th-0a5ced000001'
  // A kept decision counts for him with the switches production has on; last here, for the file's other cases run without them.
  beforeAll(() => setSwitches({ ...LIVE_THREADS_FLAGS }))
  /** That card after the write: its question kept under its message, the later answer as its summary. */
  const kept = (c: OrgThread): Partial<OrgThread> => ({
    state: 'working', ask: undefined, reply: LATER, replyAt: ago(2), messages: [{ id: 'tm-0a5ced000001', at: ago(32), text: 'How is the pump?', via: 'chat', req: 1, round: 'A', replies: [
      { name: 'A1', id: 'rp-0a5ced000001', at: c.needsAt!, filedAt: c.needsAt!, kind: 'ask', text: `${Q} The hose is loose.`, from: 'ask', askId: c.askId, options: ['Carry on', 'Not now'], undecided: true, keptOpen: ago(2) },
    ] }] as unknown as OrgThread['messages'],
  })

  it('the task that waits on it, the lead and thread_get go on naming the decision', async () => {
    const [before, after] = [await subtask('Fix the hose'), await subtask('Fill the tank')]
    const c = { ...card(lead, ID, 'ask-pump01', Q, []), ask: undefined, reply: `${Q} The hose is loose.`, options: [{ id: '1', label: 'Carry on' }, { id: '2', label: 'Not now' }] } as OrgThread
    // The lead's one card: its Needs you names the newest that waits.
    await writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: [c] }, out: null, changed: { kind: 'updated', threadId: ID } }))
    expect((await pointAt(before, ID)).status).toBe(200)
    await changeCard(lead, ID, kept(c))
    // One points there only now: the key it keeps is the decision's too.
    expect((await pointAt(after, ID)).status).toBe(200)
    for (const s of [before, after]) {
      await pointsAt(s, ID)
      const t = await getTask(s.id)
      expect(t.user_status?.sameAsk?.ask, s.title).toBe(Q)
      expect(t.user_status?.waitingOn, s.title).toContain(Q)
      expect(t.user_status?.waitingOn, s.title).not.toContain(LATER)
      expect(t.status_report?.decision_owner).toMatchObject({ decisionId: 'ask-pump01', askKey: exactWords(Q) })
    }
    expect((await getTask(lead)).user_status?.threads).toMatchObject({ id: ID, ask: Q })
    const read = JSON.parse((await call('GET', `/api/v1/tasks/${lead}/threads?ids=${ID}&rows=lean`, undefined, before.sid)).text)
    expect(read.threads[0]).toMatchObject({ id: ID, ask: Q, reply: LATER })
    await changeCard(lead, ID, { closed: closedMark() })
    await settle()
    expect((await getTask(lead)).user_status?.threads?.id).not.toBe(ID)
  })

  it.each([['a press', '2'], ['plain words', '3']] as const)('merged into a card that asks another, %s on that one tells the task nothing; his answer to its own does', async (how, k) => {
    const [one, two, mine] = [`th-0a5ced0000${k}1`, `th-0a5ced0000${k}2`, `ask-mine0${k}`], s = await subtask(`Mend the hose ${k}`)
    await putCard(lead, { ...card(lead, one, mine, Q), options: [{ id: '1', label: 'Carry on' }, { id: '2', label: 'Not now' }] } as OrgThread)
    expect((await pointAt(s, one)).status).toBe(200)
    await pointsAt(s, one)
    const c = card(lead, one, mine, Q), held = kept(c).messages![0] as unknown as { replies: object[] }
    await changeCard(lead, one, { ...kept(c), messages: [{ ...held, id: `tm-0a5ced0000${k}1`, replies: held.replies.map((r) => ({ ...r, id: `rp-0a5ced0000${k}1` })) }] as unknown as OrgThread['messages'] })
    await putCard(lead, { ...card(lead, two, `ask-othr0${k}`, 'Sort the seed by month or by bed?'), options: [{ id: '1', label: 'By month' }, { id: '2', label: 'By bed' }] } as OrgThread)
    await mergeThread(lead, one, two, 'human')
    await settle()
    if (how === 'a press') await answers(two, `ask-othr0${k}`, 'By month')
    else await fileThreadMessage(lead, { text: 'By month, I think.', images: [], via: 'follow-up', threadId: two, at: new Date().toISOString(), key: `seed-${k}` })
    await settle()
    await catchUp()
    expect(sentTo(s.sid)).toEqual([])
    expect((await getTask(s.id)).user_status?.sameAsk).toMatchObject({ id: lead, ask: Q })
    expect((await getTask(s.id)).user_status?.sameAsk?.answered).toBeUndefined()
    await answers(two, mine, 'Not now')
    await settle()
    await vi.waitFor(() => expect(sentTo(s.sid)).toHaveLength(1), { timeout: 5000 })
    expect(sentTo(s.sid)[0]!.text).toContain('He wrote there: "Not now"')
    expect(sentTo(s.sid)[0]!.text).not.toContain('By month')
  })

  /** An answer to the older of two decisions of a card, given in that question's own field, names the box it stands in and no decision id. It must still reach the task that waits on that decision, or the task hears nothing and reports waiting on the other one. */
  it.each([['the card as it was', '4'], ['merged into a card that asks another', '5'], ['merged, then split out again', '6']] as const)('his answer in the kept question\'s own field reaches the task that waits on it, %s', async (how, k) => {
    const [one, two, mine] = [`th-0a5ced0000${k}1`, `th-0a5ced0000${k}2`, `ask-mine0${k}`], s = await subtask(`Mend the hose ${k}`), other = await subtask(`Sort the seed ${k}`)
    const c = { ...card(lead, one, mine, Q), options: [{ id: '1', label: 'Carry on' }, { id: '2', label: 'Not now' }] } as OrgThread
    await putCard(lead, c)
    expect((await pointAt(s, one)).status).toBe(200)
    await pointsAt(s, one)
    const held = kept(c).messages![0] as unknown as { replies: object[] }
    await changeCard(lead, one, { ...kept(c), messages: [{ ...held, id: `tm-0a5ced0000${k}1`, replies: held.replies.map((r) => ({ ...r, id: `rp-0a5ced0000${k}1` })) }] as unknown as OrgThread['messages'] })
    let at = one
    if (k !== '4') {
      await putCard(lead, { ...card(lead, two, `ask-othr0${k}`, 'Sort the seed by month or by bed?'), options: [{ id: '1', label: 'By month' }, { id: '2', label: 'By bed' }] } as OrgThread)
      expect((await pointAt(other, two)).status).toBe(200)
      expect((await call('PATCH', `/api/v1/tasks/${lead}/threads/${one}`, { merge_into: two })).status).toBe(200)
      at = two
    }
    if (k === '6') at = (await splitThread(lead, two, `tm-0a5ced0000${k}1`, `task:${lead}`, { keepOpen: true })).thread.id
    await settle()
    expect((await getTask(s.id)).user_status?.sameAsk).toMatchObject({ id: lead, ask: Q })
    // What the page sends from that question's field (web KeptAnswer.tsx): its box, by the name the question has on this card.
    const asks = (await readThreads(lead)).threads.find((t) => t.id === at)!.messages.flatMap((m) => ((m as unknown as { replies?: Array<{ name: string; askId?: string }> }).replies ?? []).map((r) => ({ re: m.id, r }))).find((x) => x.r.askId === mine)!
    await replyOnThread({ viewer: lead, node: lead, threadId: at, text: 'Not now', by: 'human', at: new Date().toISOString(), ...await boxFields({ threadId: at, box: { re: asks.re, replies: [asks.r.name] } }) })
    await settle()
    await vi.waitFor(() => expect(sentTo(s.sid), how).toHaveLength(1), { timeout: 5000 })
    expect(sentTo(s.sid)[0]!.text).toContain('He wrote there: "Not now"')
    expect((await getTask(s.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: lead, ask: Q, answered: true } })
    if (k !== '4') expect((await getTask(other.id)).user_status?.sameAsk).toMatchObject({ ask: 'Sort the seed by month or by bed?' })
    await catchUp()
    expect(sentTo(s.sid)).toHaveLength(1)
    expect(sentTo(other.sid)).toEqual([])
  })
})
