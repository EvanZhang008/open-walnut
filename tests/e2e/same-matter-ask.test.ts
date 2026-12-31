/**
 * Two teams ask the user about one ticket, against a real server (src/core/ask-matter.ts, src/core/same-ask-tree.ts,
 * src/core/sessions/matter-news.ts). A ticket both name does not say that their questions are one: no write is refused for it and
 * no status is folded under the other, so both show. The session is told instead: its turn-end status question lists the other
 * team's ask and latest word on the ticket, and an asker gets one note when another team reports after its ask.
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
const kind = { user_kind: 'user_own', user_kind_why: 'It is the user\'s garden' }
/**
 * What a status ask says under its question. Plain words with no ticket id and none of the letter's subject, so only the ticket ties
 * the asks, as before.
 */
const more = (text: string) => ({ ask_more: text })
const OLD_BED_WHY = more('The old bed is empty and nothing grows in it, so weeds spread from there. I recommend a helper digs it over and you look at it after, which takes you a minute.')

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

describe('two teams ask about one ticket', () => {
  let lead: { id: string; sid: string }
  let finding: { id: string; sid: string }
  let letter = ''

  beforeAll(async () => {
    lead = await making('Garden lead', 'Garden Team', ['ticket:https://tickets.example.com/TKT-1001'])
    finding = await making('The bed by the fence is empty', 'Garden Helpers',
      ['ticket:TKT-1101', 'ticket-id:00000000-0000-4000-8000-000000000101', 'ticket:https://tickets.example.com/00000000-0000-4000-8000-000000000101'])
  })

  it("the second team's status ask goes out beside the first team's open letter", async () => {
    const sent1 = await call('POST', '/api/v1/human-inbox', {
      type: 'action_required', subject: 'May a helper clear the plot by the fence?',
      markdown: 'New ticket **TKT-1101**: nothing grows on the plot. Recommended: a helper clears it and you look.',
      actions: [{ id: 'teammate', label: 'A helper clears it, I look' }, { id: 'me', label: 'I clear it' }], ...kind,
    }, lead.sid)
    expect(sent1.status, await sent1.clone().text()).toBe(201)
    letter = await idOf(sent1)
    // Not one word of the letter's subject: only the ticket ties them.
    const again = await call('PUT', `/api/v1/tasks/${finding.id}/report`, { state: 'needs', ask: 'Who digs over the old bed: a neighbour with your look after, or me with the small spade?', ask_kind: 'single', ask_options: reportAskOptions('A neighbour digs it, you look it over', 'I dig it with the small spade'), ...OLD_BED_WHY, ...kind }, finding.sid)
    expect(again.status, await again.clone().text()).toBe(200)
    await settle()
    expect((await getTask(finding.id)).user_status).toMatchObject({ state: 'needs' })
    expect((await getTask(finding.id)).user_status).not.toHaveProperty('sameAsk')
  })

  it('the turn-end status question names the other team\'s letter, so the session does not ask in its chat either', async () => {
    const q = await sameAskQuestionFor(finding.id)
    expect(q).toContain(letter)
    expect(q).toContain('about TKT-1101')
  })

  it('a Board choice about the ticket goes up, by a write of the page and by an edit', async () => {
    const owner = await making('Garden board owner', 'Garden Board')
    const html = (title: string, options: string) => `<html><body><h1>Garden</h1><walnut-choice id="pick1" title="${title}" options="${options}"></walnut-choice></body></html>`
    const put = await call('PUT', `/api/v1/tasks/${owner.id}/board`, { html: html('Clear the bed of TKT-1101 now?', 'a:Clear the bed today,b:Keep the bed a week') }, owner.sid)
    expect(put.status, await put.clone().text()).toBe(200)
    const added = await call('POST', `/api/v1/tasks/${owner.id}/board/edits`, { edits: [{ old: '</body>', new: '<walnut-choice id="pick2" title="Dig over the bed of TKT-1101?" options="a:Dig it now,b:Leave it a week"></walnut-choice></body>' }] }, owner.sid)
    expect(added.status, await added.clone().text()).toBe(200)
  })

  it('two statuses about the ticket both show: neither hides the other', async () => {
    await reported(lead.id, { state: 'needs', ask: 'Who clears the bed of TKT-1101?', ask_id: 'ask-lead1101', ask_own: { kind: 'user_own', why: 'It is his garden' } })
    await reported(finding.id, { state: 'needs', ask: 'Who digs over the old bed of TKT-1101?', ask_id: 'ask-find1101', ask_own: { kind: 'user_own', why: 'It is his garden' } })
    await settle()
    for (const id of [lead.id, finding.id]) {
      const s = (await getTask(id)).user_status
      expect(s?.state).toBe('needs')
      expect(s?.sameAsk).toBeUndefined()
    }
  })

  it('an ask about an unrelated ticket of another team is not touched', async () => {
    const x = await making('The pots on the porch', 'Garden Helpers', ['ticket:TKT-1999'])
    const res = await call('PUT', `/api/v1/tasks/${x.id}/report`, { state: 'needs', ask: 'Who waters the pots on the porch?', ...OLD_BED_WHY, ...kind }, x.sid)
    expect(res.status, await res.clone().text()).toBe(200)
  })
})

describe('an ask to do what another team reported on', () => {
  let lead: { id: string; sid: string }
  let barrel: { id: string; sid: string }

  beforeAll(async () => {
    for (const t of await listTasks()) await updateTaskRaw(t.id, { phase: 'COMPLETE' } as never, { source: 'test' })
    lead = await making('Garden lead (2)', 'Garden Team')
    barrel = await making('The watering moved to the rain barrel', 'Garden Helpers',
      ['ticket:TKT-2201', 'ticket:https://tickets.example.com/TKT-2202', 'ticket:https://tickets.example.com/TKT-2203'])
  })

  it("the letter goes: another team's report on the ticket holds nothing back", async () => {
    await reported(barrel.id, { state: 'working', now: 'The timer turns the tap back on by itself and is in its short wait' })
    await settle()
    expect((await getTask(barrel.id)).user_status?.now).toContain('turns the tap back on')
    const body = { type: 'action_required', subject: 'The hose is mended: you need to turn the tap back on by hand', markdown: 'Wait for ticket TKT-2202 to close, then follow its steps; the barrel ticket is TKT-2203.', actions: [{ id: 'ok', label: 'I turn the tap by hand' }], user_kind: 'user_own', user_kind_why: 'It is his garden' }
    const letter = await call('POST', '/api/v1/human-inbox', body, lead.sid)
    expect(letter.status, await letter.clone().text()).toBe(201)
  })

  it('a report after the ask brings one note to the asker, never twice', async () => {
    sent.length = 0
    await new Promise((r) => setTimeout(r, 20))
    await reported(barrel.id, { state: 'working', now: 'The timer turned the tap back on; every bed gets water' })
    await settle()
    const woken = await runMatterNews(Date.now())
    expect(woken).toContain(lead.id)
    const note = sent.find((m) => m.sid === lead.sid)
    expect(note?.text).toContain('turned the tap back on')
    expect(note?.text).toContain(barrel.id)
    expect(note?.text).toContain('settle the letter')
    expect(await runMatterNews(Date.now())).not.toContain(lead.id)
    // Its finish is news again, once.
    sent.length = 0
    await updateTaskRaw(barrel.id, { phase: 'COMPLETE', result_report: { result: 'Turned back on its own; the barrel is full again', at: new Date().toISOString() } } as never, { source: 'test' })
    expect(await runMatterNews(Date.now())).toContain(lead.id)
    expect(sent.find((m) => m.sid === lead.sid)?.text).toContain('the barrel is full')
    expect(await runMatterNews(Date.now())).not.toContain(lead.id)
  })
})

describe('what another team says or asks on the matter, kept local', () => {
  const PRIVATE = { sync_hold: { target: 'local', state: 'private', by: 'user', at: '2026-12-20T00:00:00.000Z' } }

  it.each([
    ['the same project', 'Garden Works', 'EXAMPLE-3301'],
    ['another project', 'Garden Notes', 'EXAMPLE-3302'],
  ])('the note about its news, and the status question about its letter, to a task of %s: in full', async (_why, project, ticket) => {
    for (const t of await listTasks()) await updateTaskRaw(t.id, { phase: 'COMPLETE' } as never, { source: 'test' })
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
    expect(note).toContain('the reeds were cut')
    expect(note).toContain('Pond pump watch')
    expect(note).not.toContain(`task_get {"id":"${other.id}"} reads it`)
    // Told once, in words or by its id.
    expect(await runMatterNews(Date.now())).not.toContain(asker.id)

    const letter = await call('POST', '/api/v1/human-inbox', { type: 'action_required', subject: 'May the reeds be cut every month?', markdown: `The pump of ${ticket} stops when they grow back.`, actions: [{ id: 'yes', label: 'Cut them monthly' }], user_kind: 'user_own', user_kind_why: 'It is his garden', same_ask_reason: 'Another decision than digging up the pump' }, other.sid)
    expect(letter.status, await letter.clone().text()).toBe(201)
    const id = await idOf(letter)
    const q = await sameAskQuestionFor(asker.id)
    for (const words of [id, other.id, 'May the reeds be cut', 'Pond pump watch']) expect(q, words).toContain(words)
  })
})
