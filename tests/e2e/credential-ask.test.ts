import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('credential-ask-e2e', { IS_EPHEMERAL: true }))
import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sendLetterOnce, listLetters, setArchived } from '../../src/core/human-inbox/store.js'
import { saveConfig, getConfig } from '../../src/core/config-manager.js'
import path from 'node:path'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { executeOp } from '../../src/ops/index.js'
import { createPluginLetters } from '../../src/core/plugins/plugin-letters.js'

let server: Server
let root: string
beforeAll(async () => {
  server = await startServer({ port: 0, dev: true })
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
afterAll(async () => { await stopServer(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

const askAt = (host: string, kind = 'ssh-certificate') => ({
  subject: `Renew ${kind} on ${host}`, type: 'review', markdown: `Please renew ${kind} on ${host}.`,
  credential_ask: { host, kind, expiresAt: 3000 },
})
const ask = askAt
const send = (body: unknown, sid: string) => fetch(`${root}/api/v1/human-inbox`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': sid }, body: JSON.stringify(body),
})
const senderOf = async (id: string) => (await fetch(`${root}/api/v1/human-inbox/${id}`).then(r => r.json()) as { letter: { sender: { taskId?: string } } }).letter.sender
/**
 * The class guard (core/human-inbox/joined-letter.ts): a send's answer never presents another
 * sender's letter as the caller's. `letter` means the caller's own; `joined` says whose it is.
 */
async function landed(res: Response, callerTaskId: string): Promise<{ id: string; outcome: string; joined?: { yours: boolean; turnAdded: boolean; sentBy: string; sentByTaskId?: string }; message?: string }> {
  expect(res.status).toBe(201)
  const out = await res.json() as Awaited<ReturnType<typeof landed>>
  const mine = (await senderOf(out.id)).taskId === callerTaskId
  if (out.outcome === 'letter') expect(mine, `outcome 'letter' handed back ${out.id}, a letter the caller did not send`).toBe(true)
  else { expect(out.outcome).toBe('joined'); expect(out.joined?.yours).toBe(mine) }
  return out
}
const newTask = async (title: string) => {
  const task = (await addTask({ title })).task
  const sid = `credential-${task.id}`
  await createSessionRecord(sid, task.id, '', WALNUT_HOME)
  return { taskId: task.id, sid }
}

describe('credential identity through the real letter API', () => {
  it('a legacy remote cookie decision cannot block a local certificate request', async () => {
    await saveConfig({ ...await getConfig(), ssh_login_hint: 'run acmelogin on the Mac', hosts: {
      'remote-box': { hostname: 'box.example.test', user: 'dev', label: 'Remote workstation' },
    } } as never)
    const prior = await sendLetterOnce({ subject: 'Renew remote cookie', type: 'action_required', markdown: 'Please run acmelogin on remote-box to refresh the cookie.',
      actions: [{ id: 'done', label: 'Done' }], sender: { sessionId: 'legacy-task', host: 'remote-box', taskId: 'legacy-remote-task', taskTitle: 'Legacy remote operation' } })
    // Reproduce an already-open letter from the published old version with no identity field.
    const index = path.join(WALNUT_HOME, 'human-inbox', 'index.json')
    const data = JSON.parse(await fs.readFile(index, 'utf8'))
    delete data.letters.find((letter: { id: string }) => letter.id === prior.letter.id).credentialAsk
    await fs.writeFile(index, JSON.stringify(data))
    const task = (await addTask({ title: 'Local credential operation' })).task
    const sid = `local-${task.id}`
    await createSessionRecord(sid, task.id, '', WALNUT_HOME)
    const response = await send({ ...ask('__local__'), credential_ask: { host: '__local__', kind: 'ssh-certificate', expiresAt: 2000 }, subject: 'Please renew the SSH certificate on the Mac' }, sid)
    expect(response.status).toBe(201)
    const id = (await response.json() as { id: string }).id
    expect(id).not.toBe(prior.letter.id)
    await setArchived(prior.letter.id, true)
    await setArchived(id, true)
  })

  it('a core warning and two unrelated task sends share one letter, another owner gets its own, and another part of that owner\'s sign-in folds into it', async () => {
    const core = await sendLetterOnce({ subject: 'Certificate on this computer expires', type: 'review', markdown: 'Renew the local certificate.',
      credentialAsk: { host: '__local__', kind: 'ssh-certificate', expiresAt: 3000 }, sender: { sessionId: 'external', host: 'local' } }, { opKey: 'core-cert:2000' })
    const owners = await Promise.all(['Operations', 'Build checks'].map(newTask))
    const tasks = owners.map(o => o.sid)
    const repeated = await Promise.all(tasks.map(sid => send(ask('__local__'), sid)))
    for (const [i, res] of repeated.entries()) {
      const out = await landed(res, owners[i]!.taskId)
      expect(out.id).toBe(core.letter.id)
      expect(out.joined).toMatchObject({ yours: false, sentBy: 'Walnut itself' })
    }
    const other = await landed(await send(ask('remote-box'), tasks[0]!), owners[0]!.taskId)
    expect(other.outcome).toBe('letter')
    const otherId = other.id
    expect(otherId).not.toBe(core.letter.id)
    const cookie = await landed(await send(ask('remote-box', 'login-cookie'), tasks[1]!), owners[1]!.taskId)
    expect(cookie.id).toBe(otherId)
    expect(cookie.joined).toMatchObject({ yours: false, turnAdded: true, sentByTaskId: owners[0]!.taskId })
    expect((await listLetters()).letters).toHaveLength(2)
    const detail = await fetch(`${root}/api/v1/human-inbox/${core.letter.id}`).then(r => r.json()) as { letter: { credentialAsk: unknown; body: string } }
    expect(detail.letter.credentialAsk).toEqual({ host: '__local__', kind: 'ssh-certificate', expiresAt: 3000 })
    expect(detail.letter.body).toContain('local certificate')
    for (const id of [core.letter.id, otherId]) await setArchived(id, true)
  })

  // 2026-12-22: both machines of a round were signed in again and its letter stayed open: the sender
  // whose ask had joined it could not say its machine was done.
  it('a sender whose ask joined Walnut\'s letter reports its machine renewed through the op; the last part closes the letter', async () => {
    const core = await sendLetterOnce({ subject: 'Certificate on this computer expires', type: 'review', markdown: 'Renew the local certificate.',
      credentialAsk: { host: '__local__', kind: 'ssh-certificate', expiresAt: 6000, also: [{ host: 'other-box', kind: 'login' }] }, sender: { sessionId: 'external', host: 'local' } }, { opKey: 'ssh-cert-expiry:6000' })
    const box = await newTask('Box check')
    const call = async (op: string, body: unknown) => {
      const r = await executeOp(op, body as never, { apiBase: root, callerSid: box.sid })
      expect(r.ok, r.ok ? '' : r.message).toBe(true)
      return (r as { result: Record<string, any> }).result
    }
    const joined = await call('human_inbox_send', { ...askAt('other-box', 'login'), credential_ask: { host: 'other-box', kind: 'login', expiresAt: 6000 } })
    expect(joined.joinedLetter).toMatchObject({ id: core.letter.id, yours: false, machine: 'other-box' })
    expect(joined.instruction).toContain('"renewed":{"host":"other-box"}')
    const mark = (host: string) => call('human_inbox_mark', { id: core.letter.id, renewed: { host } })
    const first = await mark('other-box')
    expect(first).toMatchObject({ renewed: 'narrowed' })
    expect(JSON.stringify(first)).toContain('It still asks for: __local__')
    expect(await mark('__local__')).toMatchObject({ renewed: 'closed', letter: { archived: true } })
  })

  // 2026-12-01: a check's sign-in ask joined another task's open letter for the same machine; the
  // op answered with that letter as `letterId` and "continue the thread with that letterId", and the
  // caller took the other task's letter for its own.
  it('a sign-in ask that joins another task\'s letter is never handed back as the caller\'s own', async () => {
    const owner = await newTask('Asks first')
    const later = await newTask('Asks second')
    // A later expiry than the letters archived above, so none of them takes it.
    const ask = (host: string, kind = 'ssh-certificate') => ({ ...askAt(host, kind), credential_ask: { host, kind, expiresAt: 4000 } })
    const call = (sid: string, body: unknown) => executeOp('human_inbox_send', body as never, { apiBase: root, callerSid: sid })
    type Sent = { letterId?: string; joinedLetter?: { id: string; yours: boolean; turnAdded: boolean; sentByTaskId?: string }; instruction: string }
    const result = (r: Awaited<ReturnType<typeof call>>): Sent => { expect(r.ok, r.ok ? '' : r.message).toBe(true); return (r as { result: Sent }).result }

    const first = result(await call(owner.sid, ask('remote-box')))
    expect(first.joinedLetter).toBeUndefined()
    expect((await senderOf(first.letterId!)).taskId).toBe(owner.taskId)

    // Another task asks the same: no `letterId` of someone else's, the letter named as not its own.
    const joined = result(await call(later.sid, ask('remote-box')))
    expect(joined.letterId).toBeUndefined()
    expect(joined.joinedLetter).toMatchObject({ id: first.letterId, yours: false, sentByTaskId: owner.taskId, turnAdded: false })
    expect(joined.instruction).toContain('none of yours')
    expect(joined.instruction).toContain(owner.taskId)
    expect(joined.instruction).not.toContain('continue the thread')
    // Another part of that sign-in is added as a turn, and says so.
    const cookie = result(await call(later.sid, ask('remote-box', 'login-cookie')))
    expect(cookie.letterId).toBeUndefined()
    expect(cookie.joinedLetter).toMatchObject({ id: first.letterId, yours: false, turnAdded: true })
    // The owner asking again lands in its own letter, named as its own.
    const again = result(await call(owner.sid, ask('remote-box')))
    expect(again.letterId).toBe(first.letterId)
    expect(again.joinedLetter).toMatchObject({ yours: true })
    expect(again.instruction).toContain('your own letter')

    // A plugin's letter that names the machine joins it too, and hears it is another sender's.
    const warned: string[] = []
    const logger = { warn: (m: string) => { warned.push(m) }, info: () => {}, error: () => {}, debug: () => {} }
    const plugin = createPluginLetters({ pluginId: 'acme-signin', pluginName: 'Acme sign-in', logger } as never)
    const letter = { subject: 'Sign-in needed', markdown: 'Please run acmelogin on remote-box to refresh the cookie.', actions: [{ id: 'done', label: 'Done' }] }
    const sent = await plugin.send({ ...letter, credential_ask: { host: 'remote-box', kind: 'login-cookie' } })
    expect(sent.letterId).toBe(first.letterId)
    expect(sent.joined).toMatchObject({ letterId: first.letterId, yours: false })
    // A plugin written before `joined` still hears it in its log.
    expect(warned.join('\n')).toContain(`not this plugin's letter`)
    // Nothing above made a second letter.
    expect((await listLetters()).letters.filter(l => !l.archived)).toHaveLength(1)
    // A plugin written before the field sends its letter as before: one of its own.
    const plain = await plugin.send(letter)
    expect(plain).toMatchObject({ outcome: 'letter' })
    expect(plain.joined).toBeUndefined()
    expect(plain.letterId).not.toBe(first.letterId)
    await setArchived(plain.letterId, true)
  })

  // 2026-12-21: one round of sign-in, two letters every night: a dev box watch's letter that also
  // gave the Mac's step, and Walnut's own Mac certificate warning beside it.
  it('a letter naming several machines through the op takes Walnut\'s own Mac warning: one letter', async () => {
    // The cases above leave a letter about remote-box open: a fresh inbox for this round.
    for (const l of (await listLetters()).letters) await setArchived(l.id, true)
    const script = await newTask('Dev box sign-in watch')
    const call = (body: unknown) => executeOp('human_inbox_send', body as never, { apiBase: root, callerSid: script.sid })
    const round = await call({ subject: 'Sign in again on remote-box and on the Mac', type: 'action_required', actions: [{ id: 'done', label: 'Done' }],
      user_kind: 'credentials', user_kind_why: 'Signing in needs the user\'s own PIN and security key',
      markdown: '- remote-box: run acmelogin -o on remote-box.\n- Mac: run acmelogin on the Mac.',
      credential_ask: { host: 'remote-box', kind: 'login', expiresAt: 7000, also: [{ host: '__local__', kind: 'ssh-certificate', expiresAt: 8000 }] } })
    expect(round.ok, round.ok ? '' : round.message).toBe(true)
    const id = (round as { result: { letterId: string } }).result.letterId
    const core = await sendLetterOnce({ subject: 'Your Mac certificate expires soon', type: 'review', markdown: 'Run acmelogin on the Mac.',
      credentialAsk: { host: '__local__', kind: 'ssh-certificate', expiresAt: 8000 }, sender: { sessionId: 'external', host: 'local' } }, { opKey: 'ssh-cert-expiry:8000' })
    expect(core.letter.id).toBe(id)
    expect(core.duplicate).toBe(true)
    expect((await listLetters()).letters.filter(l => !l.archived && l.credentialAsk)).toHaveLength(1)
    // A malformed machine in `also` is refused by the op, whole.
    const bad = await call({ subject: 'Sign in', type: 'review', markdown: 'Run acmelogin on remote-box.', credential_ask: { host: 'remote-box', kind: 'login', also: [{ host: '', kind: 'login' }] } })
    expect(bad.ok).toBe(false)
  })
})
