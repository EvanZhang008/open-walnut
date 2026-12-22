/**
 * One machine's sign-in is asked of the user once, in whatever outlet and words, against a real
 * server (src/core/sign-in-places.ts; 2026-11-30: a dev box's sign-in expired and the user was asked
 * three times with three commands: a task's letter, a task's card on its Threads, another task's
 * card that named the Mac's certificate letter as the place). The places: a decision letter, a
 * task's Needs you, a card waiting on him on any node's Threads; each meets the others by MACHINE.
 * Only the Claude CLI is mocked (nothing here runs one).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { choiceOptions } from '../helpers/choice-card.js'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-sign-in-one-machine'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { saveConfig, getConfig } from '../../src/core/config-manager.js'
import { sendLetterOnce, setArchived } from '../../src/core/human-inbox/store.js'

let base = ''
let n = 0
const MORE = { ask_more: 'The push of the plugin change waits on it; nothing else in the task can move until it is done.' }
const KIND = { user_kind: 'credentials', user_kind_why: 'Only he can sign in' }

async function worker(title: string, project: string): Promise<{ id: string; sid: string }> {
  n += 1
  const id = (await addTask({ title, project } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-ffffffffffff`
  await createSessionRecord(sid, id, project, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { session_id: sid } as never, { source: 'test' })
  return { id, sid }
}

async function call(method: string, url: string, body: unknown, callerSid?: string): Promise<Response> {
  return fetch(`${base}${url}`, {
    method, headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) }, body: JSON.stringify(body),
  })
}

const letterAsking = (subject: string, markdown: string) => ({ type: 'action_required', subject, markdown, actions: [{ id: 'done', label: 'Signed in' }], ...KIND })

let vp = ''
const VP_SID = 'abababab-aaaa-4bbb-8ccc-ffffffffffff'
let cardId = ''

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await saveConfig({ ...await getConfig(), ssh_login_hint: 'run acmelogin on the Mac', hosts: {
    devbox: { hostname: 'devbox.example.test', user: 'dev', label: 'Dev box' },
  } } as never)
  vp = (await ensureProjectLead('Fleet')).id
  await createSessionRecord(VP_SID, vp, 'Fleet', WALNUT_HOME)
  await updateSessionRecord(VP_SID, { process_status: 'stopped' } as never)
})

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a card on the Threads asks first: the letter, the status and another card wait on it', () => {
  it('the card goes up', async () => {
    const res = await call('POST', `/api/v1/tasks/${vp}/threads/open`, {
      title: 'Push the plugin change once devbox is signed in',
      text: 'Run acmelogin -s on devbox so the plugin change can be pushed; it is ready as a patch.', from: 'task', ...KIND,
    }, VP_SID)
    expect(res.status, await res.clone().text()).toBe(201)
    cardId = ((await res.json()) as { thread: { id: string } }).thread.id
  })

  it('a task\'s decision letter for the same machine, in other words and another command, is refused naming the card', async () => {
    const b = await worker('Log redaction review', 'Fleet')
    const res = await call('POST', '/api/v1/human-inbox', letterAsking('devbox sign-in expired: please run acmelogin -o', 'Please run acmelogin -o on devbox so the review can be pulled.'), b.sid)
    expect(res.status, await res.clone().text()).toBe(409)
    const body = JSON.stringify(await res.json())
    expect(body).toContain('same_ask')
    expect(body).toContain(cardId)
    expect(body).toContain('already asks the user to sign devbox in')
  })

  it('a task\'s status ask for it is refused too, and so is a second card', async () => {
    const c = await worker('Memory cap rollout', 'Fleet')
    const line = await call('PUT', `/api/v1/tasks/${c.id}/report`, { state: 'needs', ...MORE, ask: 'Sign in on devbox again so I can deploy', ...KIND }, c.sid)
    expect(line.status, await line.clone().text()).toBe(409)
    expect(JSON.stringify(await line.json())).toContain(cardId)
    const lead2 = (await ensureProjectLead('Insights')).id
    const SID2 = 'cdcdcdcd-aaaa-4bbb-8ccc-ffffffffffff'
    await createSessionRecord(SID2, lead2, 'Insights', WALNUT_HOME)
    await updateSessionRecord(SID2, { process_status: 'stopped' } as never)
    const card = await call('POST', `/api/v1/tasks/${lead2}/threads/open`, {
      title: 'Weekly report waits on the dev box', text: 'Please run acmelogin on devbox, then the report re-measures.', from: 'task', ...KIND,
    }, SID2)
    expect(card.status, await card.clone().text()).toBe(409)
    expect(JSON.stringify(await card.json())).toContain(cardId)
  })

  it('another machine\'s sign-in is another ask: it goes', async () => {
    const d = await worker('Mac certificate check', 'Fleet')
    const res = await call('POST', '/api/v1/human-inbox', letterAsking('Run acmelogin on the Mac', 'Please run acmelogin on the Mac: its certificate expired.'), d.sid)
    expect(res.status, await res.clone().text()).toBe(201)
    await setArchived(((await res.json()) as { id: string }).id, true)
  })

  it('the card closed, the same letter goes', async () => {
    const closed = await call('PATCH', `/api/v1/tasks/${vp}/threads/${cardId}`, { close: 'acked' })
    expect(closed.status, await closed.clone().text()).toBe(200)
    const b = await worker('Log redaction review two', 'Fleet')
    const res = await call('POST', '/api/v1/human-inbox', letterAsking('devbox sign-in expired: please run acmelogin -o', 'Please run acmelogin -o on devbox so the review can be pulled.'), b.sid)
    expect(res.status, await res.clone().text()).toBe(201)
    await setArchived(((await res.json()) as { id: string }).id, true)
  })
})

describe('only an ask is a place, and a reply in a letter\'s thread meets the others', () => {
  it('a card that only tells of a sign-in that ran is no place: the ask goes', async () => {
    const card = await call('POST', `/api/v1/tasks/${vp}/threads/open`, {
      title: 'Pick a deploy window', text: 'I ran acmelogin -o on devbox and the deploy finished. Pick a window for the next one.', from: 'task', options: choiceOptions('Tonight after 8 pm', 'Tomorrow morning'), ...KIND,
    }, VP_SID)
    expect(card.status, await card.clone().text()).toBe(201)
    const g = await worker('Plugin push two', 'Fleet')
    const res = await call('PUT', `/api/v1/tasks/${g.id}/report`, { state: 'needs', ...MORE, ask: 'Please run acmelogin -s on devbox so the push can go on', ...KIND }, g.sid)
    expect(res.status, await res.clone().text()).toBe(200)
    // Leave no place for the next steps.
    await updateTaskRaw(g.id, { phase: 'COMPLETE', status: 'done' } as never, { source: 'test' })
    const id = ((await card.json()) as { thread: { id: string } }).thread.id
    expect((await call('PATCH', `/api/v1/tasks/${vp}/threads/${id}`, { close: 'acked' })).status).toBe(200)
  })

  it('a task\'s reply in its own letter\'s thread asking devbox\'s sign-in waits on the devbox letter', async () => {
    const own = await sendLetterOnce({ subject: 'devbox sign-in expired: sign in on devbox', type: 'action_required', markdown: 'Please run acmelogin -o -s on devbox.',
      actions: [{ id: 'done', label: 'Signed in' }], credentialAsk: { host: 'devbox', kind: 'login' }, sender: { sessionId: 'external', host: 'local' } })
    const h = await worker('Desk plant rota', 'Fleet')
    const mine = await sendLetterOnce({ subject: 'Which desk plant rota for next month?', type: 'action_required', markdown: 'Two rotas are drafted for next month.', actions: [{ id: 'a', label: 'Rota A' }, { id: 'b', label: 'Rota B' }], sender: { sessionId: h.sid, taskId: h.id, host: 'local' } })
    const res = await call('POST', `/api/v1/human-inbox/${mine.letter.id}/reply`, { text: 'Please run acmelogin on devbox so the rota can be published.' }, h.sid)
    expect(res.status, await res.clone().text()).toBe(409)
    expect(JSON.stringify(await res.json())).toContain(own.letter.id)
    await setArchived(own.letter.id, true)
    await setArchived(mine.letter.id, true)
  })
})

describe('Walnut\'s own letter for a machine is the place; the Mac\'s certificate letter is not the place for another machine', () => {
  it('a card for devbox waits on Walnut\'s devbox letter', async () => {
    const own = await sendLetterOnce({ subject: 'devbox sign-in expired: sign in on devbox', type: 'action_required', markdown: 'Please run acmelogin -o -s on devbox.',
      actions: [{ id: 'done', label: 'Signed in' }], credentialAsk: { host: 'devbox', kind: 'login' }, sender: { sessionId: 'external', host: 'local' } })
    const res = await call('POST', `/api/v1/tasks/${vp}/threads/open`, {
      title: 'Deploy waits on devbox', text: 'Please run acmelogin -s on devbox so the deploy can go on.', from: 'task', ...KIND,
    }, VP_SID)
    expect(res.status, await res.clone().text()).toBe(409)
    expect(JSON.stringify(await res.json())).toContain(own.letter.id)
    await setArchived(own.letter.id, true)
  })

  it('with only the Mac\'s certificate letter open, a devbox ask is not pointed at it', async () => {
    const mac = await sendLetterOnce({ subject: 'The SSH certificate on this Mac expired', type: 'action_required', markdown: 'Please run acmelogin on the Mac.',
      actions: [{ id: 'done', label: 'Renewed' }], credentialAsk: { host: '__local__', kind: 'ssh-certificate', expiresAt: 5000 }, sender: { sessionId: 'external', host: 'local' } }, { opKey: 'ssh-cert-expiry:5000' })
    const dir = path.join(WALNUT_HOME, 'local')
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, 'ssh-cert-expiry-alert.json'), JSON.stringify({ episode: { letterId: mac.letter.id, expiredTold: true, expiresAt: 5000 } }))
    const e = await worker('Plugin push', 'Fleet')
    const res = await call('PUT', `/api/v1/tasks/${e.id}/report`, { state: 'needs', ...MORE, ask: 'Please run acmelogin -s on devbox so the push can go on', ...KIND }, e.sid)
    expect(res.status, await res.clone().text()).toBe(200)
    // The Mac's own sign-in ask still waits on it.
    const f = await worker('Mac build', 'Fleet')
    const mine = await call('PUT', `/api/v1/tasks/${f.id}/report`, { state: 'needs', ...MORE, ask: 'Please run acmelogin on the Mac so the build can sign', ...KIND }, f.sid)
    expect(mine.status, await mine.clone().text()).toBe(409)
    expect(JSON.stringify(await mine.json())).toContain(mac.letter.id)
  })
})
