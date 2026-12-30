/**
 * One matter is one ask of the user across teams, against a real server (src/core/ask-matter.ts,
 * src/core/same-ask-tree.ts, src/core/sessions/matter-news.ts). Two requirements:
 *  - a decision about a ticket that one team's letter already asks is not asked again by a task
 *    imported for the same ticket, even in another project with no shared leader;
 *  - a letter asking the user to act by hand is held until its asker reads what another team's task
 *    reported on the same ticket, because that task may show the action is not needed.
 * Covered outlets: a status ask, a decision letter, a Board choice, the fold of two statuses, the
 * turn-end status question, and the note to an asker when another team reports after its ask.
 * Ticket ids and hosts are invented. Only the session message send is stubbed (its argument checked).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { reportAskOptions } from '../helpers/choice-card.js'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-same-matter-ask'))
const sent: Array<{ sid: string; text: string }> = []
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => { sent.push({ sid, text }); return { queued: true } }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, listTasks, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { syncUserStatuses } from '../../src/core/user-status-sync.js'
import { sameAskQuestionFor } from '../../src/core/same-ask-tree.js'
import { runMatterNews } from '../../src/core/sessions/matter-news.js'

let base = ''
let n = 0

async function making(title: string, project: string, tags: string[] = []): Promise<{ id: string; sid: string }> {
  n += 1
  const id = (await addTask({ title, project, ...(tags.length ? { tags } : {}) } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, project, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { session_id: sid } as never, { source: 'test' })
  await new Promise((r) => setTimeout(r, 15))
  return { id, sid }
}

/** A status written as a session's turn end would (no write check), for the fold and the reports. */
async function reported(id: string, report: Record<string, unknown>): Promise<void> {
  if (report.state === 'needs') await updateTask(id, { phase: 'NEED_ACTION' })
  await updateTaskRaw(id, { status_report: { at: new Date().toISOString(), rule: 2, ...report } } as never, { source: 'test' })
}

async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) await syncUserStatuses(null, Date.now() + 60_000)
}

async function call(method: string, url: string, body: unknown, callerSid?: string): Promise<Response> {
  return fetch(`${base}${url}`, {
    method, headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) }, body: JSON.stringify(body),
  })
}
const idOf = async (res: Response) => { const b = (await res.json()) as { id?: string; letter?: { id: string } }; return b.letter?.id ?? b.id! }
const kind = { user_kind: 'cloud_delete', user_kind_why: 'It deletes a shared catalogue record' }
/**
 * What a status ask says under its question. Plain words with no ticket id and none of the letter's subject, so only the ticket ties
 * the asks, as before.
 */
const more = (text: string) => ({ ask_more: text })
const STALE_ENTRY_WHY = more('The NS entry points at a zone that no longer exists, so anyone could claim the name. I recommend a colleague removes it and you look it over after, which takes you a minute.')

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), 'ssh_login_hint: run acmelogin on this Mac\n')
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a decision about one ticket is asked once across teams (a shared record)', () => {
  let lead: { id: string; sid: string }
  let finding: { id: string; sid: string }
  let letter = ''

  beforeAll(async () => {
    lead = await making('Village library lead', 'Library Team', ['ticket:https://tickets.example.com/EXAMPLE-1001'])
    finding = await making('Catalogue finding: shelf label is outdated', 'workshop-import',
      ['ticket:EXAMPLE-1101', 'ticket-id:00000000-0000-4000-8000-000000000101', 'ticket:https://tickets.example.com/00000000-0000-4000-8000-000000000101'])
  })

  it("the second team's status ask, in other words, is refused naming the first team's open letter", async () => {
    const sent1 = await call('POST', '/api/v1/human-inbox', {
      type: 'action_required', subject: 'Another outdated shelf label record: may a teammate delete it?',
      markdown: 'New ticket **EXAMPLE-1101**: the record points at a shelf that is gone. Recommended: a teammate deletes it and you review.',
      actions: [{ id: 'teammate', label: 'A teammate deletes it, I review' }, { id: 'me', label: 'I delete it' }], ...kind,
    }, lead.sid)
    expect(sent1.status, await sent1.clone().text()).toBe(201)
    letter = await idOf(sent1)
    // Not one word of the letter's subject: only the ticket ties them.
    const again = await call('PUT', `/api/v1/tasks/${finding.id}/report`, { state: 'needs', ask: 'Who removes the stale catalogue entry: a colleague with your review, or me with write access?', ask_kind: 'single', ask_options: reportAskOptions('A colleague removes it, you look it over', 'I remove it with write access'), ...STALE_ENTRY_WHY, ...kind }, finding.sid)
    expect(again.status).toBe(409)
    const why = JSON.stringify(await again.json())
    expect(why).toContain(letter)
    expect(why).toContain(lead.id)
    expect(why).toContain('EXAMPLE-1101')
    // The same in a letter of its own.
    const asLetter = await call('POST', '/api/v1/human-inbox', { type: 'action_required', subject: 'Approve removing the stale catalogue entry?', markdown: 'It is the card of this ticket; the shelf it names is no longer in the library.', actions: [{ id: 'yes', label: 'Remove the catalogue card' }], ...kind }, finding.sid)
    expect(asLetter.status).toBe(409)
  })

  it('the turn-end status question names the other team\'s letter, so the session does not ask in its chat either', async () => {
    const q = await sameAskQuestionFor(finding.id)
    expect(q).toContain(letter)
    expect(q).toContain('about EXAMPLE-1101')
  })

  it('a Board choice about the ticket is refused the same way; another matter goes as before', async () => {
    const owner = await making('Ops board owner', 'Ops Board')
    // Each lettered option says what it is in its own label (a choice is refused when nothing says what A is).
    const html = (title: string, options: string) => `<html><body><h1>Ops</h1><walnut-choice id="pick1" title="${title}" options="${options}"></walnut-choice></body></html>`
    const refused = await call('PUT', `/api/v1/tasks/${owner.id}/board`, { html: html('Delete the EXAMPLE-1101 record now?', 'a:Go with plan A: delete the record today,b:Go with plan B: keep the record a week') }, owner.sid)
    expect(refused.status).toBe(409)
    expect(JSON.stringify(await refused.json())).toContain(letter)
    const other = await call('PUT', `/api/v1/tasks/${owner.id}/board`, { html: html('Pick the watering rotation for the garden beds?', 'a:Go with plan A: the same order as before,b:Go with plan B: a new weekly order') }, owner.sid)
    expect(other.status, await other.clone().text()).toBe(200)
    // A choice added by an edit is checked too.
    const added = await call('POST', `/api/v1/tasks/${owner.id}/board/edits`, { edits: [{ old: '</body>', new: '<walnut-choice id="pick2" title="Remove the EXAMPLE-1101 record?" options="a:Remove it now,b:Keep it a week"></walnut-choice></body>' }] }, owner.sid)
    expect(added.status).toBe(409)
    expect(JSON.stringify(await added.json())).toContain('Choice not added')
    // A choice already on the Board is not checked again when the page is edited around it.
    const edited = await call('POST', `/api/v1/tasks/${owner.id}/board/edits`, { edits: [{ old: '<h1>Ops</h1>', new: '<h1>Ops EXAMPLE-1101</h1>' }] }, owner.sid)
    expect(edited.status, await edited.clone().text()).toBe(200)
  })

  it('with same_ask_reason it goes; two statuses about the ticket then show once, the older task', async () => {
    const own = await call('PUT', `/api/v1/tasks/${finding.id}/report`, { state: 'needs', ask: 'Who removes the stale catalogue entry?', ask_more: 'The entry points at a library shelf that is gone, so readers would look for the book in the wrong place.', same_ask_reason: 'The lead handed the ticket to this task and settles its letter', ...kind }, finding.sid)
    expect(own.status, await own.clone().text()).toBe(200)
    const { setArchived } = await import('../../src/core/human-inbox/store.js')
    await setArchived(letter, true)
    await settle()
    // The lead asks it again later in its own status, naming the ticket: refused, naming the finding's ask.
    const lead2 = await call('PUT', `/api/v1/tasks/${lead.id}/report`, { state: 'needs', ask: 'Only one thing for you: who deletes the EXAMPLE-1101 record? Reply 1 or 2.', ...more('Reply 1 for a colleague who removes it while you look it over, or 2 to remove it yourself. I recommend 1: it takes you a minute.'), ...kind }, lead.sid)
    expect(lead2.status).toBe(409)
    expect(JSON.stringify(await lead2.json())).toContain(finding.id)
    // Both statuses written past the check (turn ends): one Needs you.
    await reported(lead.id, { state: 'needs', ask: 'Only one thing for you: who deletes the EXAMPLE-1101 record? Reply 1 or 2.', ask_own: { kind: 'cloud_delete', why: 'It deletes a shared catalogue record' } })
    await reported(finding.id, { state: 'needs', ask: 'Who removes the stale catalogue entry?', ask_own: { kind: 'cloud_delete', why: 'It deletes a shared catalogue record' } })
    await settle()
    const states = [(await getTask(lead.id)).user_status, (await getTask(finding.id)).user_status]
    expect(states.filter((s) => s?.state === 'needs')).toHaveLength(1)
    expect((await getTask(finding.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: lead.id } })
  })

  it('an ask given a reason stays apart in the fold too', async () => {
    const second = await making('Second finding on the ticket', 'workshop-import', ['ticket:EXAMPLE-1101'])
    const res = await call('PUT', `/api/v1/tasks/${second.id}/report`, { state: 'needs', ask: 'Approve the shelf move this ticket also needs?', ...more('The shelf moves to the new reading room in one step and moves back within an hour if it fails. I recommend approving it for tomorrow morning, when the library is quiet.'), same_ask_reason: 'A separate change on the same ticket that the user must approve too', ...kind }, second.sid)
    expect(res.status, await res.clone().text()).toBe(200)
    await settle()
    expect((await getTask(second.id)).user_status?.state).toBe('needs')
  })

  it('an ask about an unrelated ticket of another team is not touched', async () => {
    const x = await making('Unrelated finding', 'workshop-import', ['ticket:EXAMPLE-1999'])
    const res = await call('PUT', `/api/v1/tasks/${x.id}/report`, { state: 'needs', ask: 'Who removes the stale catalogue entry for this other shelf?', ...STALE_ENTRY_WHY, ...kind }, x.sid)
    expect(res.status, await res.clone().text()).toBe(200)
  })
})

describe('an ask to do what another team reported on (the switch back)', () => {
  let lead: { id: string; sid: string }
  let alarm: { id: string; sid: string }

  beforeAll(async () => {
    for (const t of await listTasks()) await updateTaskRaw(t.id, { phase: 'COMPLETE' } as never, { source: 'test' })
    lead = await making('Village library lead (2)', 'Library Team')
    alarm = await making('Alarm: lighthouse model moved off lamp one - switch back', 'workshop-import',
      ['ticket:EXAMPLE-2201', 'ticket:https://tickets.example.com/EXAMPLE-2202', 'ticket:https://tickets.example.com/EXAMPLE-2203'])
  })

  it("the letter is held until the asker reads the other team's latest word; with a reason it goes", async () => {
    await reported(alarm.id, { state: 'working', now: 'The automatic switch back is on by default and is in its wait window' })
    await settle()
    expect((await getTask(alarm.id)).user_status?.now).toContain('automatic switch back')
    const body = { type: 'action_required', subject: 'The lighthouse model has its first lamp again: please turn it round by hand', markdown: 'Once ticket EXAMPLE-2202 is closed, turn the model as its card shows.', actions: [{ id: 'ok', label: 'I turn the model by hand' }], user_kind: 'irreversible', user_kind_why: 'The glue sets, so it cannot be turned again' }
    const held = await call('POST', '/api/v1/human-inbox', body, lead.sid)
    expect(held.status).toBe(409)
    const why = JSON.stringify(await held.json())
    expect(why).toContain(alarm.id)
    expect(why).toContain('automatic switch back')
    const after = await call('POST', '/api/v1/human-inbox', { ...body, same_ask_reason: 'Read the other task: the model did not turn by itself, so a hand is needed' }, lead.sid)
    expect(after.status, await after.clone().text()).toBe(201)
  })

  it('a report after the ask brings one note to the asker, never twice', async () => {
    sent.length = 0
    await new Promise((r) => setTimeout(r, 20))
    await reported(alarm.id, { state: 'working', now: 'The automatic switch back moved the model back to lamp one; every check reads 0' })
    await settle()
    const woken = await runMatterNews(Date.now())
    expect(woken).toContain(lead.id)
    const note = sent.find((m) => m.sid === lead.sid)
    expect(note?.text).toContain('moved the model back')
    expect(note?.text).toContain(alarm.id)
    expect(note?.text).toContain('settle the letter')
    expect(await runMatterNews(Date.now())).not.toContain(lead.id)
    // Its finish is news again, once.
    sent.length = 0
    await updateTaskRaw(alarm.id, { phase: 'COMPLETE', result_report: { result: 'Switched back on its own; the alarm cleared by itself', at: new Date().toISOString() } } as never, { source: 'test' })
    expect(await runMatterNews(Date.now())).toContain(lead.id)
    expect(sent.find((m) => m.sid === lead.sid)?.text).toContain('the alarm cleared')
    expect(await runMatterNews(Date.now())).not.toContain(lead.id)
  })

  it('the ask a task already shows, written again, is not held for news it saw when it was new', async () => {
    const other = await making('Alarm: lamp two', 'workshop-import', ['ticket:EXAMPLE-1303'])
    await reported(other.id, { state: 'working', now: 'Lamp two light is back' })
    await settle()
    const ask = { state: 'needs', ask: 'Confirm the lamp two rollback window EXAMPLE-1303?', ...more('The rollback puts lamp two back on its old wiring and takes about 20 minutes. I recommend tonight, when the workshop is quiet.'), user_kind: 'irreversible', user_kind_why: 'A production write that is hard to undo' }
    const first = await call('PUT', `/api/v1/tasks/${lead.id}/report`, ask, lead.sid)
    expect(first.status).toBe(409)
    const reasoned = await call('PUT', `/api/v1/tasks/${lead.id}/report`, { ...ask, same_ask_reason: 'Read the lamp two task: the rollback window is still the user\'s call' }, lead.sid)
    expect(reasoned.status, await reasoned.clone().text()).toBe(200)
    const again = await call('PUT', `/api/v1/tasks/${lead.id}/report`, ask, lead.sid)
    expect(again.status, await again.clone().text()).toBe(200)
  })
})

describe('what another team says or asks on the matter, where its words may not leave its project', () => {
  const PRIVATE = { sync_hold: { target: 'local', state: 'private', by: 'user', at: '2026-12-20T00:00:00.000Z' } }

  it.each([
    ['the same project: in full', 'Garden Works', true],
    ['another project: by its id and the call that reads it', 'Garden Notes', false],
  ])('the note about its news, and the refusal and status question about its letter, to a task of %s', async (_why, project, told) => {
    for (const t of await listTasks()) await updateTaskRaw(t.id, { phase: 'COMPLETE' } as never, { source: 'test' })
    const ticket = told ? 'EXAMPLE-3301' : 'EXAMPLE-3302'
    const asker = await making('Pond pump repair', 'Garden Works', [`ticket:${ticket}`])
    // Its own subtask, so no lead or parent is above both.
    const top = await making('Pond notes desk', project)
    const other = await making('Pond pump watch', project, [`ticket:${ticket}`])
    await updateTaskRaw(other.id, { parent_task_id: top.id, ...PRIVATE } as never, { source: 'test' })
    await reported(asker.id, { state: 'needs', ask: `Dig up the pond pump for ${ticket}?`, ask_own: { kind: 'user_own', why: 'It is his garden' } })
    await settle()
    await new Promise((r) => setTimeout(r, 20))
    await reported(other.id, { state: 'working', now: 'The pump runs again since the reeds were cut' })
    await settle()
    sent.length = 0
    expect(await runMatterNews(Date.now())).toContain(asker.id)
    const note = sent.find((m) => m.sid === asker.sid)!.text
    expect(note).toContain(other.id)
    expect(note.includes('the reeds were cut')).toBe(told)
    expect(note.includes('Pond pump watch')).toBe(told)
    expect(note.includes(`task_get {"id":"${other.id}"} reads it`)).toBe(!told)
    // Told once, in words or by its id.
    expect(await runMatterNews(Date.now())).not.toContain(asker.id)

    const letter = await call('POST', '/api/v1/human-inbox', { type: 'action_required', subject: 'May the reeds be cut every month?', markdown: `The pump of ${ticket} stops when they grow back.`, actions: [{ id: 'yes', label: 'Cut them monthly' }], user_kind: 'user_own', user_kind_why: 'It is his garden', same_ask_reason: 'Another decision than digging up the pump' }, other.sid)
    expect(letter.status, await letter.clone().text()).toBe(201)
    const id = await idOf(letter)
    const held = await call('PUT', `/api/v1/tasks/${asker.id}/report`, { state: 'needs', ask: `Who clears the pond outlet for ${ticket}?`, ...more('The outlet is blocked and the lawn floods within a day. I recommend a neighbour does it on Monday.'), user_kind: 'user_own', user_kind_why: 'It is his garden' }, asker.sid)
    expect(held.status).toBe(409)
    const why = (await held.json() as { error?: string; message?: string }), text = JSON.stringify(why).replaceAll('\\"', '"')
    expect(text).toContain(id)
    expect(text).toContain(other.id)
    expect(text.includes('May the reeds be cut')).toBe(told)
    expect(text.includes('Pond pump watch')).toBe(told)
    expect(text.includes(`human_inbox_get {"id":"${id}"} reads it`)).toBe(!told)
    const q = await sameAskQuestionFor(asker.id)
    for (const words of [id, other.id, 'May the reeds be cut', 'Pond pump watch']) expect(q.includes(words), words).toBe(told)
  })
})
