/**
 * /api/v1/org end to end, on a real server (src/web/routes/org-v1.ts):
 *   - the main agent's task is made once, even when asked for at the same moment
 *   - a project with 2+ teams gets ONE local, hidden lead on first contact; one
 *     team is talked to directly; the Inbox never gets a lead
 *   - GET /org/reports answers per node (main → projects, lead → teams, task → workers)
 *   - the main agent's update note: what moved since Main was made, one line per
 *     moved project, silent again once told
 *   - one VP for two projects (POST /org/vp): no task changes project, the workers
 *     report to the new lead, the lead that lets go is asked to hand over and Walnut
 *     closes it when that turn ends (at once when it has no session); giving the
 *     project back first withdraws an unread handover and keeps the lead
 * Only the Claude CLI is mocked (no session is started here).
 */
import { describe, it, expect, beforeAll, afterAll, vi, onTestFinished } from 'vitest'
import fs from 'node:fs/promises'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-org-v1'))

import path from 'node:path'
import { PROJECTS_MEMORY_DIR, WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, completeTask, deleteTask, getTask, listTasks, setProjectMetadata, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { createSessionRecord, getSessionsForTask, updateSessionRecord } from '../../src/core/session-tracker.js'
import { _setDigestFoldMsForTesting, buildHandoverText, pendingOrgDigest } from '../../src/core/org/org-store.js'
import { deleteMessage, getQueue } from '../../src/core/session-message-queue.js'
import { __pendingHandovers, __setHandoverSettleMs, cancelHandovers, closeAfterHandover } from '../../src/core/org/handover-close.js'
import { pendingRetiredLeadNote } from '../../src/core/org/retired-lead.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { startUserStatusSync, stopUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import { taskDepth } from '../../src/core/sessions/subtask-limits.js'
import { buildSessionContext } from '../../src/core/sessions/session-context.js'
import { sendLetter } from '../../src/core/human-inbox/store.js'
import { taskDirForHost } from '../../src/core/sessions/task-dir-place.js'

let server: HttpServer
let port: number

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://localhost:${port}/api/v1${p}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

/**
 * Makes a task need the user the way a session does: its turn ends handed back (the caller sets
 * NEED_ACTION, the task's own status, src/core/user-status.ts) with an unanswered action_required
 * letter from it, whose subject is the ask; then waits until the server's status sync wrote it.
 */
async function waitUserState(taskId: string, state: string): Promise<void> {
  const until = Date.now() + 15_000
  while ((await getTask(taskId)).user_status?.state !== state) {
    if (Date.now() > until) throw new Error(`${taskId} never reached ${state}: ${JSON.stringify((await getTask(taskId)).user_status ?? null)}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}

async function askUser(taskId: string, subject: string): Promise<void> {
  await sendLetter({
    subject, type: 'action_required', markdown: subject,
    actions: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }],
    sender: { taskId },
  } as never)
  await waitUserState(taskId, 'needs')
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
})

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('/api/v1/org', () => {
  it('makes the main agent once, however many ask at the same moment', async () => {
    const answers = await Promise.all([1, 2, 3].map(() => api<{ task: { id: string } }>('POST', '/org/main')))
    for (const a of answers) expect(a.status).toBe(200)
    const ids = new Set(answers.map((a) => a.json.task.id))
    expect(ids.size).toBe(1)
    const main = await getTask([...ids][0]!)
    expect(main).toMatchObject({ title: 'CEO', project: 'Ask Walnut', source: 'local', walnut_agent: true, org_role: 'main' })
    expect(main.pinned).toBeFalsy()
    const again = await api<{ task: { id: string } }>('POST', '/org/main')
    expect(again.json.task.id).toBe(main.id)
  })

  it('updates the old default title without replacing the task or overwriting a chosen name', async () => {
    const first = (await api<{ task: { id: string } }>('POST', '/org/main')).json.task;
    await updateTask(first.id, { title: 'Main' });
    const renamed = (await api<{ task: { id: string; title: string } }>('POST', '/org/main')).json.task;
    expect(renamed).toMatchObject({ id: first.id, title: 'CEO' });
    for (const query of ['ceo', 'main']) {
      const result = await fetch(`http://localhost:${port}/api/search?q=${query}&types=task`);
      expect(result.status).toBe(200);
      const body = await result.json() as { results: { taskId: string; title: string }[] };
      expect(body.results[0]).toMatchObject({ taskId: first.id, title: 'CEO' });
    }
    await updateTask(first.id, { title: 'My coordinator' });
    expect((await api<{ task: { title: string } }>('POST', '/org/main')).json.task.title).toBe('My coordinator');
    await updateTask(first.id, { title: 'CEO' });
  });

  it('a project gets one local lead on first contact, whether it has two teams or one', async () => {
    const a = (await addTask({ title: 'Fix the reconnect bug', project: 'Walnut' })).task
    const b = (await addTask({ title: 'Ship the org chart', project: 'Walnut' })).task
    const single = (await addTask({ title: 'Book the lab recheck', project: 'Health' })).task

    const tree = await api<{ tree: { projects: { project: string; needsLead: boolean; contactId?: string }[] } }>('GET', '/org')
    expect(tree.json.tree.projects.find((p) => p.project === 'Walnut')).toMatchObject({ needsLead: true })
    expect(tree.json.tree.projects.find((p) => p.project === 'Walnut')?.contactId).toBeUndefined()
    // One team is no exception (2026-11-25): its task is never the project's contact.
    expect(tree.json.tree.projects.find((p) => p.project === 'Health')).toMatchObject({ needsLead: true })
    expect(tree.json.tree.projects.find((p) => p.project === 'Health')?.contactId).toBeUndefined()

    const contacts = await Promise.all([1, 2, 3].map(() => api<{ task: { id: string; org_role?: string }; kind: string; started: boolean }>('POST', '/org/contact', { to: 'walnut' })))
    const leadIds = new Set(contacts.map((c) => c.json.task.id))
    expect(leadIds.size).toBe(1)
    expect(contacts[0]!.json).toMatchObject({ kind: 'lead', started: false, task: { org_role: 'lead' } })
    const lead = await getTask([...leadIds][0]!)
    expect(lead).toMatchObject({ title: 'Walnut VP', project: 'Walnut', source: 'local', org_role: 'lead' })
    expect(lead.parent_task_id).toBeFalsy()
    // No folder of its own; the contact says where a chat with it would start: a project with
    // no folder runs in the lead's own task directory, as every task start does, never in
    // the memory tree (2026-10-31: every project left an empty memory folder).
    expect(lead.cwd).toBeUndefined()
    const { taskDirForHost } = await import('../../src/core/sessions/task-dir-place.js')
    const leadDir = await taskDirForHost(lead.id, '__local__')
    expect(leadDir).toBeTruthy()
    expect(leadDir!.startsWith(PROJECTS_MEMORY_DIR)).toBe(false)
    for (const c of contacts) expect(c.json).toMatchObject({ started: false, launch: { cwd: leadDir, host: null } })
    // The teams were not touched: no parent link, same project.
    for (const id of [a.id, b.id]) expect((await getTask(id)).parent_task_id).toBeFalsy()
    expect((await listTasks()).filter((x) => x.org_role === 'lead')).toHaveLength(1)

    const health = await api<{ task: { id: string; title: string; org_role?: string }; kind: string }>('POST', '/org/contact', { to: 'Health' })
    expect(health.json).toMatchObject({ kind: 'lead', task: { title: 'Health VP', org_role: 'lead' } })
    expect(health.json.task.id).not.toBe(single.id)
    expect((await getTask(single.id)).parent_task_id).toBeFalsy()

    const byId = await api<{ task: { id: string }; kind: string }>('POST', '/org/contact', { to: a.id })
    expect(byId.json).toMatchObject({ kind: 'task', task: { id: a.id } })
  })

  it('org_send `task`: more for a task already in the contact\'s team goes to it; one outside is refused', async () => {
    // 2026-10-27, the org's reflection: every follow-up Main had for a task went through its VP.
    const lead = (await api<{ task: { id: string } }>('POST', '/org/contact', { to: 'Walnut' })).json.task.id
    const worker = (await listTasks()).find((t) => t.project === 'Walnut' && t.title === 'Fix the reconnect bug')!
    const sub = (await addTask({ title: 'Write the reconnect test', project: 'Walnut', parent_task_id: worker.id })).task
    for (const id of [worker.id, sub.id]) {
      const direct = await api<{ task: { id: string }; kind: string; via: { id: string } }>('POST', '/org/contact', { to: 'Walnut', task: id })
      expect(direct.json).toMatchObject({ kind: 'task', task: { id }, via: { id: lead } })
    }
    const health = (await listTasks()).find((t) => t.project === 'Health')!
    const outside = await api<{ code?: string; error?: string }>('POST', '/org/contact', { to: 'Walnut', task: health.id })
    expect([outside.status, outside.json.code]).toEqual([400, 'task_outside_contact'])
    expect((await api<{ code?: string }>('POST', '/org/contact', { to: 'Walnut', task: 'no-such-task' })).json.code).toBe('task_not_found')
    await deleteTask(sub.id)
  })

  it('a lead\'s launch is its own task directory on its project\'s host, never its project\'s folder, and is never written to the lead', async () => {
    type Contact = { task: { id: string }; started: boolean; launch?: { cwd: string; host: string | null } }
    const own = path.join(WALNUT_HOME, 'repos', 'site')
    await updateConfig({ hosts: { devbox: { label: 'Dev box', hostname: 'org-devbox.invalid', user: 'someone' } } })
    for (const [project, settings] of [
      ['Site', { default_cwd: own }],
      ['Remote', { default_cwd: '/home/dev/app', default_host: 'devbox' }],
      ['Nowhere', { default_cwd: '/home/dev/app', default_host: 'gone-host' }],
      ['Bare', { default_host: 'devbox' }],
    ] as const) {
      await setProjectMetadata(project, settings)
      for (const title of ['One', 'Two']) await addTask({ title: `${project} ${title}`, project })
    }
    const site = await api<Contact>('POST', '/org/contact', { to: 'Site' })
    // A lead runs in its own task directory, never in its project's repository
    // (sessions/org-own-folder.ts: the repository's instruction files rode every request).
    const siteDir = await taskDirForHost(site.json.task.id, '__local__')
    expect(site.json.launch).toEqual({ cwd: siteDir, host: null })
    // The project's folder moves: the lead stays in its own directory.
    const moved = path.join(WALNUT_HOME, 'repos', 'site-2')
    await setProjectMetadata('Site', { default_cwd: moved })
    expect((await api<Contact>('POST', '/org/contact', { to: 'Site' })).json.launch).toEqual({ cwd: siteDir, host: null })
    expect((await getTask(site.json.task.id)).cwd).toBeUndefined()
    // Another host that has not said where its task directories live (not connected): no place
    // to offer yet, and the draft never waits on the host. An unknown host, or a host with no
    // folder, would refuse to start, so there is no place to offer either.
    expect((await api<Contact>('POST', '/org/contact', { to: 'Remote' })).json.launch).toBeUndefined()
    const nowhere = await api<Contact>('POST', '/org/contact', { to: 'Nowhere' })
    expect(nowhere.status).toBe(200)
    expect(nowhere.json.launch).toBeUndefined()
    expect((await api<Contact>('POST', '/org/contact', { to: 'Bare' })).json.launch).toBeUndefined()

    // A lead from before (v1 copied the project's folder in) runs in its own directory on the
    // project's host too, not in the folder it recorded.
    for (const title of ['One', 'Two']) await addTask({ title: `Older ${title}`, project: 'Older' })
    await setProjectMetadata('Older', { default_cwd: '/home/dev/older' })
    const older = (await addTask({ title: 'Older lead', project: 'Older', source: 'local', org_role: 'lead', cwd: '/home/dev/older-then' })).task
    const byId = await api<Contact>('POST', '/org/contact', { to: older.id })
    expect(byId.json).toMatchObject({ task: { id: older.id }, launch: { cwd: await taskDirForHost(older.id, '__local__'), host: null } })

    // A started lead is talked to in its session: no launch.
    await updateTaskRaw(older.id, { session_id: 'org-launch-started' })
    const started = await api<Contact>('POST', '/org/contact', { to: older.id })
    expect(started.json.started).toBe(true)
    expect(started.json.launch).toBeUndefined()

    // The later tests count projects: leave none of these behind.
    for (const t of await listTasks()) {
      if (['Site', 'Remote', 'Nowhere', 'Bare', 'Older'].includes(t.project ?? '')) await deleteTask(t.id)
    }
    await updateConfig({ hosts: {} })
  })

  it('Main and a VP are reached by name through org_send and task_send (2026-11-11: "Main" was unknown_contact)', async () => {
    const main = (await api<{ task: { id: string } }>('POST', '/org/main')).json.task
    await addTask({ title: 'pick apples', project: 'Orchard' })
    await addTask({ title: 'prune trees', project: 'Orchard' })
    const lead = (await api<{ task: { id: string } }>('POST', '/org/contact', { to: 'Orchard' })).json.task
    // Work whose titles contain the names must not catch them.
    const decoy = await addTask({ title: 'Main CEO dashboard', project: 'Orchard' })
    const sids: Record<string, string> = {}
    // Later tests start Main's own session: take these sessions away again, whatever happens here.
    onTestFinished(async () => {
      const { deleteSessionRecords } = await import('../../src/core/session-tracker.js')
      await deleteSessionRecords(new Set(Object.values(sids)), 'test')
      for (const id of Object.keys(sids)) await updateTaskRaw(id, { session_id: '', exec_session_id: '', session_ids: [] } as never)
    })
    for (const id of [main.id, lead.id, decoy.task.id]) {
      const sid = `sid-name-${id}`
      await createSessionRecord(sid, id, 'Orchard', WALNUT_HOME)
      await updateSessionRecord(sid, { title: (await getTask(id)).title })
      await updateTaskRaw(id, { session_id: sid })
      sids[id] = sid
    }
    for (const to of ['Main', 'main', 'CEO', 'the CEO']) {
      const c = await api<{ task: { id: string; org_role?: string } }>('POST', '/org/contact', { to })
      expect([to, c.status, c.json.task?.id]).toEqual([to, 200, main.id])
    }
    for (const to of ['Orchard VP', 'orchard lead']) {
      const c = await api<{ task: { id: string }; kind: string }>('POST', '/org/contact', { to })
      expect([to, c.status, c.json.task?.id, c.json.kind]).toEqual([to, 200, lead.id, 'lead'])
    }
    const { resolveSendTarget } = await import('../../src/core/sessions/session-send-core.js')
    for (const [to, id] of [['Main', main.id], ['CEO', main.id], ['Orchard VP', lead.id]] as const) {
      const r = await resolveSendTarget(to)
      expect([to, r.session.claudeSessionId, r.taskId]).toEqual([to, sids[id], id])
    }
    const unknown = await api<{ error?: string }>('POST', '/org/contact', { to: 'Mainland' })
    expect(unknown.status).toBe(404)
    expect(unknown.json.error).toContain('"Main" (or "CEO")')
  })

  it('the Inbox gets its VP on first contact like any project (the wire says \'\'); an unknown contact is a 404 that names it', async () => {
    await addTask({ title: 'inbox one', project: '' })
    await addTask({ title: 'inbox two', project: 'Inbox' })
    const inbox = await api<{ task: { id: string; title: string; project: string }; kind: string; project: string }>('POST', '/org/contact', { to: 'Inbox' })
    expect(inbox.status).toBe(200)
    // The frozen /api/v1 says '' for the Inbox; the lead's own task is filed in the Inbox.
    expect(inbox.json).toMatchObject({ kind: 'lead', project: '', task: { title: 'Inbox VP', project: '' } })
    expect((await getTask(inbox.json.task.id)).project).toBe('Inbox')
    const again = await api<{ task: { id: string } }>('POST', '/org/contact', { to: 'inbox' })
    expect(again.json.task.id).toBe(inbox.json.task.id)
    expect((await listTasks()).filter((x) => x.org_role === 'lead' && x.project === 'Inbox')).toHaveLength(1)
    const unknown = await api<{ code?: string; error?: string }>('POST', '/org/contact', { to: 'no-such-project' })
    expect(unknown.status).toBe(404)
    expect(unknown.json.error).toContain('no-such-project')
  })

  it('reports per node: main → projects with their contact, lead → teams, task → workers', async () => {
    const leader = (await addTask({ title: 'Ticket investigation', project: 'Tickets' })).task
    const w1 = (await addTask({ title: 'ticket A', project: 'Tickets', parent_task_id: leader.id })).task
    await addTask({ title: 'ticket B', project: 'Tickets', parent_task_id: leader.id })

    const main = await api<{ of: string; rows: { title: string; contact?: { id?: string; kind: string }; teams?: unknown[] }[] }>('GET', '/org/reports')
    expect(main.json.of).toBe('main')
    const titles = main.json.rows.map((r) => r.title)
    expect(titles).toEqual(expect.arrayContaining(['Walnut', 'Health', 'Tickets', 'Inbox']))
    expect(titles.at(-1)).toBe('Inbox')
    expect(main.json.rows.find((r) => r.title === 'Walnut')?.contact).toMatchObject({ kind: 'lead' })
    expect(main.json.rows.find((r) => r.title === 'Tickets')?.contact).toMatchObject({ kind: 'lead', title: 'Tickets lead (made on first contact)' })
    // The Inbox's VP, made on first contact above, is its contact like any project's lead.
    expect(main.json.rows.find((r) => r.title === 'Inbox')?.contact).toMatchObject({ kind: 'lead', title: 'Inbox VP' })
    expect(main.json.rows.find((r) => r.title === 'Inbox')?.teams).toBeUndefined()

    const leadId = (await listTasks()).find((x) => x.org_role === 'lead' && x.project === 'Walnut')!.id
    const lead = await api<{ rows: { title: string; kind: string }[] }>('GET', `/org/reports?of=${leadId}`)
    expect(lead.json.rows.map((r) => r.title).sort()).toEqual(['Fix the reconnect bug', 'Ship the org chart'])
    expect(lead.json.rows.every((r) => r.kind === 'team')).toBe(true)

    const team = await api<{ rows: { id: string; kind: string }[] }>('GET', `/org/reports?of=${leader.id}`)
    expect(team.json.rows).toHaveLength(2)
    expect(team.json.rows.map((r) => r.id)).toContain(w1.id)

    const missing = await api('GET', '/org/reports?of=nope-nope')
    expect(missing.status).toBe(404)
  })

  it('a lead is not a level of work: what it files is top-level for the depth limit', async () => {
    const leadId = (await listTasks()).find((x) => x.org_role === 'lead')!.id
    const child = (await addTask({ title: 'filed by the lead', project: 'Walnut', parent_task_id: leadId })).task
    const grandchild = (await addTask({ title: 'its worker', project: 'Walnut', parent_task_id: child.id })).task
    expect(await taskDepth(child.id)).toBe(0)
    expect(await taskDepth(grandchild.id)).toBe(1)
    // And in the org it is one of the project's teams, not hidden under the lead.
    const tree = await api<{ tree: { projects: { project: string; teams: { id: string }[] }[] } }>('GET', '/org')
    expect(tree.json.tree.projects.find((p) => p.project === 'Walnut')!.teams.map((t) => t.id)).toContain(child.id)
  })

  it('a lead someone closed is reopened on the next contact, not replaced', async () => {
    const lead = (await listTasks()).find((x) => x.org_role === 'lead' && x.project === 'Walnut')!
    await completeTask(lead.id)
    const tree = await api<{ tree: { projects: { project: string; lead?: { id: string }; needsLead: boolean }[] } }>('GET', '/org')
    expect(tree.json.tree.projects.find((p) => p.project === 'Walnut')).toMatchObject({ needsLead: true })
    expect(tree.json.tree.projects.find((p) => p.project === 'Walnut')?.lead).toBeUndefined()
    const again = await api<{ task: { id: string; phase: string } }>('POST', '/org/contact', { to: 'Walnut' })
    expect(again.status).toBe(200)
    expect(again.json.task.id).toBe(lead.id)
    expect(again.json.task.phase).not.toBe('COMPLETE')
    expect((await listTasks()).filter((x) => x.org_role === 'lead' && x.project === 'Walnut')).toHaveLength(1)
  })

  it('tells the main agent and a lead who they are at spawn', async () => {
    const leadId = (await listTasks()).find((x) => x.org_role === 'lead')!.id
    const mainId = (await listTasks()).find((x) => x.org_role === 'main')!.id
    const mainCtx = (await buildSessionContext(mainId)).systemPrompt
    expect(mainCtx).toContain('You are the user\'s main agent')
    expect(mainCtx).toContain('org_send')
    const leadCtx = (await buildSessionContext(leadId)).systemPrompt
    expect(leadCtx).toContain('Your task is the lead of project "Walnut"')
    const plain = (await buildSessionContext((await listTasks()).find((x) => x.title === 'ticket A')!.id)).systemPrompt
    expect(plain).not.toContain('main agent, the head')
    expect(plain).not.toContain('is the lead of project')
  })

  it('the main agent\'s note: what moved since Main was made, one line per project, silent once told', async () => {
    const mainId = (await listTasks()).find((x) => x.org_role === 'main')!.id
    const sid = '11111111-2222-4333-8444-555555555555'
    await createSessionRecord(sid, mainId, 'Ask Walnut', WALNUT_HOME)
    // No fold window here: this test is about what a note says (the next one is about when).
    _setDigestFoldMsForTesting(0)
    try {
      // Main was made before any work existed, so its first note already names the new work.
      const first = await pendingOrgDigest(sid, Date.now())
      expect(first).not.toBeNull()
      expect(first!.text).toMatch(/- Walnut: \d+ new/)
      expect(first!.text).toContain('- Health: 1 new')
      await first!.markTold()
      expect(await pendingOrgDigest(sid, Date.now() + 500)).toBeNull()

      const done = (await listTasks()).find((x) => x.title === 'Book the lab recheck')!
      await completeTask(done.id)
      await addTask({ title: 'a new walnut task', project: 'Walnut' })
      const note = await pendingOrgDigest(sid, Date.now() + 1000)
      expect(note).not.toBeNull()
      expect(note!.text).toContain('kind="notification"')
      expect(note!.text).toContain('outcome="org-update"')
      expect(note!.text).toContain('- Health: 1 done')
      expect(note!.text).toContain('- Walnut: 1 new')
      expect(note!.text).not.toContain('Tickets')
      expect(note!.text).not.toContain('Needs the user now')
      // A second send after the first carries no second note.
      expect(await pendingOrgDigest(sid, Date.now() + 1500)).toBeNull()
      await note!.markTold()

      // Two sends at the same moment: exactly one carries the note.
      const asks = (await addTask({ title: 'a walnut task that needs the user', project: 'Walnut' })).task
      await updateTask(asks.id, { phase: 'NEED_ACTION' }, { source: 'api' })
      await askUser(asks.id, 'Ship it today?')
      const racing = await Promise.all([pendingOrgDigest(sid, Date.now() + 1800), pendingOrgDigest(sid, Date.now() + 1800)])
      expect(racing.filter(Boolean)).toHaveLength(1)
      await racing.find(Boolean)!.markTold()
      expect(await pendingOrgDigest(sid, Date.now() + 2000)).toBeNull()
    } finally {
      _setDigestFoldMsForTesting(null)
    }

    // Any other session never gets one, and pays one indexed read to learn that.
    const other = '22222222-3333-4444-8555-666666666666'
    const health = (await listTasks()).find((x) => x.title === 'Book the lab recheck')!
    await createSessionRecord(other, health.id, 'Health', WALNUT_HOME)
    expect(await pendingOrgDigest(other)).toBeNull()
  })

  it('count moves wait for the fold window; what newly needs the user rides the next message, once', async () => {
    // Main's session from the test above; this one is last, so what it makes stays.
    const sid = '11111111-2222-4333-8444-555555555555'
    const FOLD = 5_000
    _setDigestFoldMsForTesting(FOLD)
    try {
      const t0 = Date.now()
      // A task that asks the user moves a count: inside the window it says nothing, after it the note comes.
      const handed = (await addTask({ title: 'handed back to the user', project: 'Walnut' })).task
      await updateTask(handed.id, { phase: 'NEED_ACTION' }, { source: 'api' })
      await askUser(handed.id, 'Which host?')
      expect(await pendingOrgDigest(sid, t0 + 1_000)).toBeNull()
      const folded = await pendingOrgDigest(sid, t0 + FOLD + 2_500)
      expect(folded!.text).toMatch(/Org update since \d+ min ago:\n- Walnut: [^\n]*waiting on the user/)
      expect(folded!.text).not.toContain('Needs the user now')
      await folded!.markTold()
      const told = t0 + FOLD + 2_500

      // A worker that asks the user a question: told on the next message, the counts still folded.
      const asking = (await addTask({ title: 'asks a question', project: 'Walnut' })).task
      const askSid = '33333333-4444-4555-8666-777777777777'
      await createSessionRecord(askSid, asking.id, 'Walnut', WALNUT_HOME)
      await updateTaskRaw(asking.id, { session_id: askSid })
      await updateTask(asking.id, { phase: 'NEED_ACTION' }, { source: 'api' })
      await updateSessionRecord(askSid, { pendingPermission: { requestId: 'rq-q1', toolName: 'AskUserQuestion', receivedAt: new Date().toISOString() } })
      const racing = await Promise.all([pendingOrgDigest(sid, told + 100), pendingOrgDigest(sid, told + 100)])
      expect(racing.filter(Boolean)).toHaveLength(1)
      const alert = racing.find(Boolean)!
      expect(alert.text).toContain(`Org update:\nNeeds the user now:\n- Walnut: "asks a question" (${asking.id}) asks the user a question\n`)
      expect(alert.text).toContain('Tell the user what is under "Needs the user now"')
      expect(alert.text).not.toContain('waiting on the user')
      await alert.markTold()
      // Told once: the same prompt is not news, and the count move still waits.
      expect(await pendingOrgDigest(sid, told + 200)).toBeNull()

      // A worker whose session failed is news too, also inside the window. The statuses below are
      // written by hand, as the session runtime writes them, so the derive is off from here: on
      // its fast lane it would lay its own reading (a failed worker waits on its lead to retry it)
      // over them 25 ms after each phase write (user-status-sync.ts).
      stopUserStatusSync()
      const broken = (await addTask({ title: 'fails', project: 'Walnut' })).task
      const brokenSid = '44444444-5555-4666-8777-888888888888'
      await createSessionRecord(brokenSid, broken.id, 'Walnut', WALNUT_HOME)
      await updateTaskRaw(broken.id, { session_id: brokenSid })
      await updateSessionRecord(brokenSid, { process_status: 'error' })
      // As the session runtime does when a session fails: the phase (session:error), the record,
      // then the status event.
      await updateTask(broken.id, { phase: 'NEED_ACTION' }, { source: 'api' })
      await updateTaskRaw(broken.id, { user_status: { state: 'needs', source: 'error' } })
      bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: brokenSid, process_status: 'error' }, ['web-ui'], { source: 'session-tracker' })
      const failed = await pendingOrgDigest(sid, told + 300)
      expect(failed!.text).toContain(`- Walnut: "fails" (${broken.id}) stopped on an error`)
      expect(failed!.text).not.toContain('asks a question')
      await failed!.markTold()

      // A session's old error never overrides its task's current permission decision or recovery.
      const deciding = (await addTask({ title: 'asks for install permission', project: 'Walnut' })).task
      const decidingSid = '44444444-5555-4666-8777-888888888889'
      await createSessionRecord(decidingSid, deciding.id, 'Walnut', WALNUT_HOME)
      await updateSessionRecord(decidingSid, { process_status: 'error' })
      for (const live of [
        { state: 'needs' as const, source: 'session' as const, ask: 'Approve installation permission?' },
        { state: 'working' as const },
        { state: 'waiting' as const },
        { state: 'needs' as const, source: 'error' as const, transient: true },
      ]) {
        await updateTaskRaw(deciding.id, { session_id: decidingSid, phase: 'NEED_ACTION', user_status: live })
        const note = await pendingOrgDigest(sid, told + 310)
        expect(note?.text ?? '').not.toContain(`"asks for install permission" (${deciding.id}) stopped on an error`)
        if (note) await note.markTold()
      }
      // Suppressing the old error did not consume its key: a real failure is still told once.
      await updateTaskRaw(deciding.id, { user_status: { state: 'needs', source: 'error' } })
      const liveFailure = await pendingOrgDigest(sid, told + 320)
      expect(liveFailure!.text).toContain(`"asks for install permission" (${deciding.id}) stopped on an error`)
      await liveFailure!.markTold()

      // A lost host is Walnut's to recover (auto-resume), not news for the user.
      const flaky = (await addTask({ title: 'loses its host', project: 'Walnut' })).task
      const flakySid = '55555555-6666-4777-8888-999999999999'
      await createSessionRecord(flakySid, flaky.id, 'Walnut', WALNUT_HOME)
      await updateTaskRaw(flaky.id, { session_id: flakySid })
      await updateSessionRecord(flakySid, { process_status: 'error', status_reason: 'remote_unreachable' })
      expect(await pendingOrgDigest(sid, told + 400)).toBeNull()
      // The failed one is resumed and fails again: a second failure is told again.
      await updateSessionRecord(brokenSid, { process_status: 'running' })
      await updateSessionRecord(brokenSid, { process_status: 'error' })
      const twice = await pendingOrgDigest(sid, told + 450)
      expect(twice!.text).toContain(`- Walnut: "fails" (${broken.id}) stopped on an error`)
      expect(twice!.text).not.toContain('loses its host')
      await twice!.markTold()
      // The host stays lost for 20 minutes: still not the user's (2026-10-28, an SSH drop listed
      // two idle sessions under "Needs the user now"). Walnut has a lead, whose team note tells it.
      const lost = new Date(told - 20 * 60_000).toISOString()
      await updateSessionRecord(flakySid, { status_history: [{ timestamp: lost, process_status: 'error', reason: 'remote_unreachable', changed_by: 'health-monitor' }] })
      expect(await pendingOrgDigest(sid, told + 460)).toBeNull()
      // In a project with no lead, Main is the contact: it hears the stop as background.
      const lone = (await addTask({ title: 'lone host loss', project: 'Leadless' })).task
      const loneSid = '7a7a7a7a-8888-4999-8aaa-bbbbbbbbbbbb'
      await createSessionRecord(loneSid, lone.id, 'Leadless', WALNUT_HOME)
      await updateTaskRaw(lone.id, { session_id: loneSid })
      await updateSessionRecord(loneSid, { process_status: 'error', status_reason: 'remote_unreachable' })
      const stuck = await pendingOrgDigest(sid, told + 470)
      expect(stuck!.text).toContain('Stopped by the machine, not for the user')
      expect(stuck!.text).toContain(`- Leadless: "lone host loss" (${lone.id}) stopped because its host went away`)
      expect(stuck!.text).not.toContain('Needs the user now')
      expect(stuck!.text).not.toContain('loses its host')
      await stuck!.markTold()
      // A lead stopped itself: no team note covers its own session, so Main hears it.
      const walnutLead = (await listTasks()).find((x) => x.org_role === 'lead' && x.project === 'Walnut')!
      const leadOwnSid = '7b7b7b7b-8888-4999-8aaa-bbbbbbbbbbbb'
      await createSessionRecord(leadOwnSid, walnutLead.id, 'Walnut', WALNUT_HOME)
      await updateTaskRaw(walnutLead.id, { session_id: leadOwnSid })
      await updateSessionRecord(leadOwnSid, { process_status: 'error', status_reason: 'remote_unreachable' })
      const leadDown = await pendingOrgDigest(sid, told + 480)
      expect(leadDown!.text).toContain(`- Walnut: "${walnutLead.title}" (${walnutLead.id}) stopped because its host went away`)
      expect(leadDown!.text).not.toContain('Needs the user now')
      await leadDown!.markTold()
      await updateSessionRecord(leadOwnSid, { process_status: 'stopped', status_reason: 'user_stopped' })

      // The window passes: the folded counts come, without the alerts already told. The counts
      // are the stored user status, so the server's sync is back on and derives the prompt and the failure.
      startUserStatusSync()
      await syncUserStatuses(new Set([asking.id, broken.id]))
      await waitUserState(asking.id, 'needs')
      // A failed session is its VP's to retry, never the user's (2026-11-09, session-error-owner.ts).
      await waitUserState(broken.id, 'waiting')
      const later = await pendingOrgDigest(sid, told + FOLD + 500)
      expect(later!.text).toMatch(/- Walnut: [^\n]*waiting on the user/)
      expect(later!.text).not.toContain('Needs the user now')
      await later!.markTold()

      // A new prompt on the same task is a new alert.
      await updateSessionRecord(askSid, { pendingPermission: { requestId: 'rq-q2', toolName: 'Bash', receivedAt: new Date().toISOString() } })
      const again = await pendingOrgDigest(sid, told + FOLD + 600)
      expect(again!.text).toContain(`- Walnut: "asks a question" (${asking.id}) waits for the user to approve Bash`)
      await again!.markTold()
    } finally {
      _setDigestFoldMsForTesting(null)
      startUserStatusSync()
    }
  })

  describe('one VP for several projects', () => {
    type VpAnswer = { project: string; vp: string; lead?: { id: string; title: string }; closed: string[]; handover: string[]; moved: string[]; unchanged?: boolean }
    type Tree = { tree: { projects: { project: string; vp?: string; contactId?: string; lead?: { id: string } }[] } }
    const node = async (name: string) => (await api<Tree>('GET', '/org')).json.tree.projects.find((p) => p.project === name)

    // Its own id: a session belongs to one task, and the digest tests above use 4444… for theirs.
    const leadSid = '66666666-7777-4888-8999-aaaaaaaaaaaa'
    const handoverRows = async () => (await getQueue(leadSid)).filter((m) => m.message.includes('outcome="handover"'))

    it('puts a project under another VP: no task moves, the workers follow, the old lead is asked to hand over', async () => {
      const g1 = (await addTask({ title: 'Plant the beds', project: 'Garden' })).task
      const g2 = (await addTask({ title: 'Fix the fence', project: 'Garden' })).task
      const s1 = (await addTask({ title: 'Collect seeds', project: 'Seeds' })).task
      const s2 = (await addTask({ title: 'Label the jars', project: 'Seeds' })).task
      const seedsLead = (await api<{ task: { id: string } }>('POST', '/org/contact', { to: 'Seeds' })).json.task.id
      // A worker the Seeds lead filed, and a session the lead talks in (it waits on a prompt,
      // so the handover is queued behind it and nothing is spawned).
      const worker = (await addTask({ title: 'Sort the packets', project: 'Seeds', parent_task_id: seedsLead })).task
      await createSessionRecord(leadSid, seedsLead, 'Seeds', WALNUT_HOME)
      await updateTaskRaw(seedsLead, { session_id: leadSid })
      await updateSessionRecord(leadSid, { pendingPermission: { requestId: 'rq-vp1', toolName: 'Bash', receivedAt: new Date().toISOString() } })

      const res = await api<VpAnswer>('POST', '/org/vp', { project: 'seeds', vp: 'Garden' })
      expect(res.status).toBe(200)
      const gardenLead = await getTask(res.json.lead!.id)
      expect(gardenLead).toMatchObject({ title: 'Garden VP', project: 'Garden', org_role: 'lead', org_leads: ['Seeds'] })
      expect(gardenLead.description).toBe('Leads the work in projects "Garden" and "Seeds" and reports it to the main agent. Made by Walnut.')
      expect(res.json).toMatchObject({ project: 'Seeds', vp: 'Garden', moved: [worker.id], handover: [seedsLead], closed: [] })
      // Nothing changed project; the worker reports to the Garden lead now.
      for (const t of [g1, g2, s1, s2]) expect((await getTask(t.id)).project).toBe(t.project)
      expect((await getTask(worker.id)).parent_task_id).toBe(gardenLead.id)
      // Both projects still stand; Seeds is talked to through the Garden lead.
      expect(await node('Seeds')).toMatchObject({ vp: 'Garden', contactId: gardenLead.id, lead: { id: gardenLead.id } })
      expect((await node('Garden'))?.vp).toBeUndefined()
      const contact = await api<{ task: { id: string } }>('POST', '/org/contact', { to: 'Seeds' })
      expect(contact.json.task.id).toBe(gardenLead.id)
      // The Seeds lead is asked to sum up its work for the Garden lead; Walnut closes it later.
      const queued = (await handoverRows()).map((m) => m.message).join('\n')
      expect(queued).toContain(`under "Garden VP" (${gardenLead.id})`)
      expect(queued).toContain(`walnut tools call org_send '{"to":"${gardenLead.id}","title":"Handover: Seeds"`)
      expect(queued).not.toContain('task_complete')
      expect((await getTask(seedsLead)).phase).not.toBe('COMPLETE')
      expect(__pendingHandovers().map((p) => p.taskId)).toEqual([seedsLead])
      // The lead's reports list both projects' teams; its prompt names both.
      const reports = await api<{ rows: { id: string }[] }>('GET', `/org/reports?of=${gardenLead.id}`)
      expect(reports.json.rows.map((r) => r.id)).toEqual(expect.arrayContaining([g1.id, g2.id, s1.id, s2.id]))
      expect((await buildSessionContext(gardenLead.id)).systemPrompt).toContain('lead of projects "Garden" and "Seeds" (each stays its own project)')
      // The same drop again changes nothing.
      expect((await api<VpAnswer>('POST', '/org/vp', { project: 'Seeds', vp: 'Garden' })).json.unchanged).toBe(true)
    })

    it('giving it back before the handover was read withdraws it and keeps the lead', async () => {
      const seedsLead = (await listTasks()).find((t) => t.org_role === 'lead' && t.project === 'Seeds')!
      const gardenLead = (await listTasks()).find((t) => t.org_role === 'lead' && t.project === 'Garden')!
      const worker = (await listTasks()).find((t) => t.title === 'Sort the packets')!
      const back = await api<VpAnswer>('POST', '/org/vp', { project: 'Seeds', vp: '' })
      expect(back.json).toMatchObject({ project: 'Seeds', vp: '', lead: { id: seedsLead.id }, moved: [worker.id] })
      expect(await handoverRows()).toHaveLength(0)
      expect(__pendingHandovers()).toHaveLength(0)
      expect((await getTask(seedsLead.id)).phase).not.toBe('COMPLETE')
      expect((await getTask(worker.id)).parent_task_id).toBe(seedsLead.id)
      expect((await getTask(gardenLead.id)).org_leads).toBeUndefined()
      expect((await getTask(gardenLead.id)).description).toBe('Leads the work in project "Garden" and reports it to the main agent. Made by Walnut.')
      expect(await node('Seeds')).toMatchObject({ contactId: seedsLead.id })
      expect((await node('Seeds'))?.vp).toBeUndefined()
    })

    it('a lead that read its handover is closed by Walnut when that turn ends', async () => {
      const seedsLead = (await listTasks()).find((t) => t.org_role === 'lead' && t.project === 'Seeds')!
      __setHandoverSettleMs(0)
      try {
        const res = await api<VpAnswer>('POST', '/org/vp', { project: 'Seeds', vp: 'Garden' })
        expect(res.json.handover).toEqual([seedsLead.id])
        const [row] = await handoverRows()
        expect(row).toBeDefined()
        // A turn that ends with the notice still queued (unread) closes nothing. As the session
        // runtime does at a turn end: the record, then the status event.
        await updateSessionRecord(leadSid, { process_status: 'idle' })
        bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: leadSid, process_status: 'idle' }, ['*'])
        await new Promise((r) => setTimeout(r, 300))
        expect((await getTask(seedsLead.id)).phase).not.toBe('COMPLETE')
        // Read (the row leaves the queue), then the turn ends: Walnut closes the lead.
        await deleteMessage(leadSid, row!.id)
        bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: leadSid, process_status: 'idle' }, ['*'])
        await expect.poll(async () => (await getTask(seedsLead.id)).phase, { timeout: 5_000 }).toBe('COMPLETE')
        expect(__pendingHandovers()).toHaveLength(0)
      } finally {
        __setHandoverSettleMs()
      }
    })

    it('a lead that handed over: an agent\'s org_send by its id reaches the VP, a send or start points on, and what still reaches it says so', async () => {
      // 2026-10-26: Main sent the user's go for six deletions to the old lead after its handover, and
      // a message its host delivered while the Mac was away had reopened it: both leads followed it.
      const seedsLead = (await listTasks()).find((t) => t.org_role === 'lead' && t.project === 'Seeds')!
      const gardenLead = (await listTasks()).find((t) => t.org_role === 'lead' && t.project === 'Garden')!
      expect(seedsLead.phase).toBe('COMPLETE')
      const peerSid = '77777777-8888-4999-8aaa-bbbbbbbbbbbb'
      const vpSid = '88888888-9999-4aaa-8bbb-cccccccccccc'
      const peer = (await addTask({ title: 'Count the seed packets', project: 'Garden' })).task
      await createSessionRecord(peerSid, peer.id, 'Garden', WALNUT_HOME)
      await createSessionRecord(vpSid, gardenLead.id, 'Garden', WALNUT_HOME)
      const as = async (sid: string | undefined, method: string, p: string, body: unknown) => {
        const res = await fetch(`http://localhost:${port}/api/v1${p}`, {
          method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body),
        })
        return { status: res.status, body: JSON.stringify(await res.json().catch(() => ({}))) }
      }
      try {
        // An agent's org_send by the old id reaches the lead that took over.
        const contact = await as(peerSid, 'POST', '/org/contact', { to: seedsLead.id })
        expect(contact.body).toContain(`"task":{"id":"${gardenLead.id}"`)
        expect(contact.body).toContain(`"handedOverBy":{"id":"${seedsLead.id}"`)
        // The human, and the lead that took over, reach the old lead as it is.
        expect((await as(undefined, 'POST', '/org/contact', { to: seedsLead.id })).body).toContain(`"task":{"id":"${seedsLead.id}"`)
        expect((await as(vpSid, 'POST', '/org/contact', { to: seedsLead.id })).body).toContain(`"task":{"id":"${seedsLead.id}"`)

        // A peer's send, and its start, point on; nothing reaches the old lead.
        const sent = await as(peerSid, 'POST', '/messages', { to: seedsLead.id, text: 'Delete the six stacks', expect_reply: false })
        expect(sent.status).toBe(409)
        expect(sent.body).toContain('lead_handed_over')
        expect(sent.body).toContain(gardenLead.id)
        const started = await as(peerSid, 'POST', `/tasks/${seedsLead.id}/start`, { message: 'Delete the six stacks' })
        expect(started.status).toBe(409)
        expect(started.body).toContain('"code":"lead_handed_over"')
        expect(started.body).toContain(`"currentLeadTaskId":"${gardenLead.id}"`)
        expect((await getTask(seedsLead.id)).phase).toBe('COMPLETE')
        expect((await getQueue(leadSid)).some((m) => m.message.includes('six stacks'))).toBe(false)

        // Whatever still reaches it (the user's own message, a forced send) carries the note, once.
        const note = await pendingRetiredLeadNote(leadSid, 'Delete the six stacks')
        expect(note).toContain('outcome="handed-over"')
        expect(note).toContain(`You no longer lead Seeds: the user put it under "${gardenLead.title}" (${gardenLead.id})`)
        expect(note).toContain('task_complete')
        expect(await pendingRetiredLeadNote(leadSid, note!)).toBeNull()
        // Never on the handover notice, nor while Walnut closes it after that turn (a give-back keeps it open).
        expect(await pendingRetiredLeadNote(leadSid, '<walnut-message kind="notification" outcome="handover">\nhand over\n</walnut-message>')).toBeNull()
        closeAfterHandover({ taskId: seedsLead.id, project: 'Seeds', sessionId: leadSid })
        expect(await pendingRetiredLeadNote(leadSid, 'hello')).toBeNull()
        await cancelHandovers('Seeds')
        expect(__pendingHandovers()).toHaveLength(0)
        // The lead that leads now hears nothing of the kind.
        expect(await pendingRetiredLeadNote(peerSid, 'hello')).toBeNull()
      } finally {
        await deleteTask(peer.id).catch(() => undefined)
      }
    })

    it('gives a closed lead back its project, and a lead with no session is closed rather than asked', async () => {
      const gardenLead = (await listTasks()).find((t) => t.org_role === 'lead' && t.project === 'Garden')!
      const seedsLead = (await listTasks()).find((t) => t.org_role === 'lead' && t.project === 'Seeds')!
      const worker = (await listTasks()).find((t) => t.title === 'Sort the packets')!
      const back = await api<VpAnswer>('POST', '/org/vp', { project: 'Seeds', vp: '' })
      expect(back.status).toBe(200)
      expect(back.json).toMatchObject({ project: 'Seeds', vp: '', lead: { id: seedsLead.id }, moved: [worker.id] })
      expect((await getTask(seedsLead.id)).phase).toBe('TODO')
      expect((await getTask(worker.id)).parent_task_id).toBe(seedsLead.id)
      expect((await node('Seeds'))?.contactId).toBe(seedsLead.id)

      // A take-over whose own lead never talked: nothing to hand over, so it is closed at once.
      const res = await api<VpAnswer>('POST', '/org/vp', { project: 'Garden', vp: 'Seeds' })
      expect(res.json).toMatchObject({ vp: 'Seeds', lead: { id: seedsLead.id }, closed: [gardenLead.id], handover: [] })
      expect((await getTask(gardenLead.id)).phase).toBe('COMPLETE')
      expect((await getTask(seedsLead.id)).org_leads).toEqual(['Garden'])
    })

    it('a lead may file work in every project it leads, and in another whose tasks stay on this computer', async () => {
      const seedsLead = (await listTasks()).find((t) => t.org_role === 'lead' && t.project === 'Seeds')!
      // The Seeds lead talks in its own session (a task has exactly one).
      const sid = leadSid
      const create = (project: string) => fetch(`http://localhost:${port}/api/v1/tasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': sid },
        body: JSON.stringify({ title: `Filed in ${project}`, project }),
      })
      expect((await create('Garden')).status).toBe(201)
      // Since 2026-12-23 only a project that sends its tasks to an outside service needs the user's
      // words (caller-placement.ts projectElsewhereRefusal; outside-project-consent.test.ts holds that part).
      expect((await create('Health')).status).toBe(201)
    })

    it('a project name with a quote still makes a command the shell can run', () => {
      const text = buildHandoverText({ project: "Bob's garden", led: ["Bob's garden"], ends: true, from: { id: 'a' }, to: { id: 'b', title: 'Garden lead' } })
      const arg = /walnut tools call org_send '(.*)'$/m.exec(text)![1]!
      // The shell joins 'a'\''b' into a'b.
      expect(arg.split("'\\''").join("'")).toBe(JSON.stringify({ to: 'b', title: "Handover: Bob's garden", text: '<your summary>', expect_reply: false }))
    })

    it('the Inbox goes under another VP and back like any project; a missing project, an unknown one and a bad body are refused', async () => {
      // '' (the wire's Inbox) or Inbox as `project`; as `vp` the Inbox is Inbox, since '' means its own.
      const under = await api<VpAnswer>('POST', '/org/vp', { project: '', vp: 'Seeds' })
      expect(under.status).toBe(200)
      expect(under.json).toMatchObject({ project: '', vp: 'Seeds' })
      expect(await node('')).toMatchObject({ vp: 'Seeds' })
      const back = await api<VpAnswer>('POST', '/org/vp', { project: 'Inbox', vp: '' })
      expect(back.json).toMatchObject({ project: '', vp: '' })
      expect((await node(''))?.vp).toBeUndefined()
      expect((await api<{ code?: string }>('POST', '/org/vp', { vp: 'Seeds' })).json.code).toBe('missing_project')
      expect((await api('POST', '/org/vp', { project: 'No such project', vp: 'Seeds' })).status).toBe(404)
      expect((await api('POST', '/org/vp', { project: 'Seeds', vp: 'No such project' })).status).toBe(404)
      expect((await api('POST', '/org/vp', { project: 'Seeds', vp: 7 })).status).toBe(400)
    })
  })

  describe('made on the Org page', () => {
    it('a new VP and a new project with its own VP; a person or an agent writes instructions, and the write says who', async () => {
      const vp = await api<{ task: { id: string; project: string; org_vp_only?: boolean } }>('POST', '/org/vps', { name: 'Harvest VP', instructions: 'Own the harvest.' })
      expect(vp.status).toBe(201)
      expect(vp.json.task).toMatchObject({ project: 'Harvest', org_role: 'lead', org_vp_only: true })
      const made = await api<{ task: { id: string; org_name?: string } }>('POST', '/org/projects', { name: 'Barn', vpName: 'Hay' })
      expect([made.status, made.json.task.org_name]).toEqual([201, 'Hay'])
      expect((await api('POST', '/org/projects', { name: 'barn' })).json).toMatchObject({ code: 'project_exists' })
      expect((await api('PUT', `/org/nodes/${made.json.task.id}`, { name: 'Harvest' })).status).toBe(409)
      expect((await getTask(vp.json.task.id)).org_instructions).toMatchObject({ text: 'Own the harvest.', by: 'human' })
      // 2026-10-27, the user: "all human action can be done by agent also". A session makes, names
      // and instructs a VP like the user does, and the write records who it was.
      const sid = '99999999-aaaa-4bbb-8ccc-dddddddddddd'
      const caller = (await addTask({ title: 'Sort the barn', project: 'Barn' })).task
      await createSessionRecord(sid, caller.id, 'Barn', WALNUT_HOME)
      const as = async (method: string, p: string, body: unknown) => {
        const res = await fetch(`http://localhost:${port}/api/v1${p}`, {
          method, headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': sid }, body: JSON.stringify(body),
        })
        return { status: res.status, json: await res.json().catch(() => ({})) as { code?: string } }
      }
      // The user's own words are replaced only when the agent says the user asked for it.
      const refused = await as('PUT', `/org/nodes/${vp.json.task.id}`, { instructions: 'Reap on dry days.' })
      expect([refused.status, refused.json.code]).toEqual([409, 'user_wrote'])
      expect((await getTask(vp.json.task.id)).org_instructions).toMatchObject({ text: 'Own the harvest.', by: 'human' })
      expect((await as('PUT', `/org/nodes/${vp.json.task.id}`, { instructions: 'Reap on dry days.', override_user: true })).status).toBe(200)
      expect((await getTask(vp.json.task.id)).org_instructions).toMatchObject({ text: 'Reap on dry days.', by: `task:${caller.id}`, by_name: 'the task "Sort the barn"', for_user: true })
      const silo = await as('POST', '/org/vps', { name: 'Silo', instructions: 'Keep the grain dry.' })
      expect(silo.status).toBe(201)
      const siloId = (silo.json as { task: { id: string } }).task.id
      expect((await getTask(siloId)).org_instructions).toMatchObject({ text: 'Keep the grain dry.', by: `task:${caller.id}` })
      expect((await getTask(siloId)).org_instructions?.for_user).toBeUndefined()
      expect((await as('PUT', `/org/nodes/${vp.json.task.id}`, { name: 'Reaping' })).status).toBe(200)
      // The VP's prompt names the writer. Words written at the user's request are the user's: they replace the default.
      const { defaultInstructions } = await import('../../src/core/sessions/session-context.js')
      const { DEFAULT_ORG_INSTRUCTIONS } = await import('../../src/core/org/core-instructions.js')
      // The default's own words (its first line, the 3-command rule, is still said under the user's own words).
      const firstLead = DEFAULT_ORG_INSTRUCTIONS.lead.split('\n')[1]!
      expect(defaultInstructions(await getTask(vp.json.task.id))).toContain('the instructions the task "Sort the barn" wrote for your role at your user\'s request (v')
      expect(defaultInstructions(await getTask(vp.json.task.id))).not.toContain(firstLead)
      // An agent's own words follow Walnut's default and never outrank it, the charter or the user.
      const siloPrompt = defaultInstructions(await getTask(siloId))
      expect(siloPrompt).toContain('then the instructions the task "Sort the barn" wrote for your role (v')
      expect(siloPrompt).toMatch(/UTC; your user may change them\)/)
      expect(siloPrompt).toContain(firstLead)
      expect(siloPrompt).toContain('where they disagree, the default wins')
      expect(siloPrompt).toContain('rank below Walnut\'s rules, the team charter and anything your user tells you')
      // The CEO writes its own too, and its prompt says it wrote them.
      const main = (await api<{ task: { id: string } }>('POST', '/org/main', {})).json.task
      // Main's own session (an earlier test gave it one; a task has exactly one).
      let mainSid = (await getSessionsForTask(main.id))[0]?.claudeSessionId
      if (!mainSid) { mainSid = '99999999-aaaa-4bbb-8ccc-eeeeeeeeeeee'; await createSessionRecord(mainSid, main.id, 'Ask Walnut', WALNUT_HOME) }
      const res = await fetch(`http://localhost:${port}/api/v1/org/nodes/${main.id}`, {
        method: 'PUT', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': mainSid }, body: JSON.stringify({ instructions: 'Ask the Harvest VP first.' }),
      })
      expect(res.status).toBe(200)
      expect(((await res.json()) as { task: { org_instructions?: unknown } }).task.org_instructions).toMatchObject({ by: `task:${main.id}`, by_name: 'the CEO' })
      expect(defaultInstructions(await getTask(main.id))).toContain('then the instructions you wrote for your role (v')
      // The user writes again: back to the user's words.
      expect((await api('PUT', `/org/nodes/${main.id}`, { instructions: null })).status).toBe(200)
      expect((await getTask(main.id)).org_instructions).toMatchObject({ text: '', by: 'human' })
      expect(defaultInstructions(await getTask(main.id))).toContain('Your user cleared the instructions for your role')
      expect((await api('PUT', '/org/nodes/nope', { name: 'x' })).status).toBe(404)
    })
  })

  describe('the org\'s own names', () => {
    it('reads the defaults, saves a name and a role to config.yaml, and a blank goes back to the default', async () => {
      expect((await api('GET', '/org/settings')).json).toMatchObject({ name: 'Org', founderTitle: 'Founder', defaultInstructions: { main: expect.stringMatching(/^You orchestrate, your team does the work/), lead: expect.any(String) } })
      const saved = await api('PUT', '/org/settings', { name: '  Walnut  Labs ', founderTitle: 'Chair' })
      expect(saved).toMatchObject({ status: 200, json: { name: 'Walnut Labs', founderTitle: 'Chair' } })
      const { getConfig } = await import('../../src/core/config-manager.js')
      expect((await getConfig()).org).toEqual({ name: 'Walnut Labs', founder_title: 'Chair' })
      // One field at a time keeps the other.
      expect((await api('PUT', '/org/settings', { founderTitle: '' })).json).toMatchObject({ name: 'Walnut Labs', founderTitle: 'Founder' })
      expect((await getConfig()).org).toEqual({ name: 'Walnut Labs' })
      expect((await api('GET', '/org/settings')).json).toMatchObject({ name: 'Walnut Labs', founderTitle: 'Founder' })
      expect((await api('PUT', '/org/settings', { name: 7 })).status).toBe(400)
      await api('PUT', '/org/settings', { name: '' })
      expect((await api('GET', '/org/settings')).json).toMatchObject({ name: 'Org', founderTitle: 'Founder', defaultInstructions: { main: expect.stringMatching(/^You orchestrate, your team does the work/), lead: expect.any(String) } })
      // Two windows renaming at once: each change lands, neither undoes the other.
      await Promise.all([api('PUT', '/org/settings', { name: 'Seaside Labs' }), api('PUT', '/org/settings', { founderTitle: 'Chair' })])
      expect((await api('GET', '/org/settings')).json).toMatchObject({ name: 'Seaside Labs', founderTitle: 'Chair' })
      await api('PUT', '/org/settings', { name: '', founderTitle: '' })
      expect((await getConfig()).org).toBeUndefined()
    })

    it('keeps how the Directors are listed in config.yaml, only the values that are not the default, and refuses another value', async () => {
      const { getConfig } = await import('../../src/core/config-manager.js')
      expect((await api('GET', '/org/settings')).json).toMatchObject({ directorsLayout: 'fold', directorsShowProjects: true, directorsEnabled: expect.any(Boolean) })
      const saved = await api('PUT', '/org/settings', { directorsLayout: 'sections', directorsShowProjects: false, directorsEnabled: true })
      expect(saved).toMatchObject({ status: 200, json: { directorsLayout: 'sections', directorsShowProjects: false } })
      expect((await getConfig()).org).toEqual({ directors_layout: 'sections', directors_projects: false })
      expect((await api('PUT', '/org/settings', { directorsLayout: 'grid' })).status).toBe(400)
      expect((await api('PUT', '/org/settings', { directorsShowProjects: 'no' })).status).toBe(400)
      // Back to the defaults: nothing stored.
      await api('PUT', '/org/settings', { directorsLayout: 'fold', directorsShowProjects: true })
      expect((await getConfig()).org).toBeUndefined()
    })

    it('there is no switch that refuses Main\'s or a VP\'s own commands; an older Walnut\'s value is ignored and dropped', async () => {
      // 2026-11-04, the user, of a "Refuse their 4th command" switch: "remove this shodln;'t do this at all".
      const { sessionSettingsHooks } = await import('../../src/providers/session-settings-hooks.js')
      const { getConfig } = await import('../../src/core/config-manager.js')
      const { modifyConfigDoc } = await import('../../src/core/config-store.js')
      // An older Walnut wrote the switch on.
      await modifyConfigDoc((doc) => { doc.org = { block_own_commands: true }; return { write: true, result: null } })
      expect((await api('GET', '/org/settings')).json).not.toHaveProperty('blockOwnCommands')
      expect(JSON.stringify(sessionSettingsHooks({}, { orgRole: 'lead' }))).not.toContain('Walnut refused this call')
      // An older client still sending it: answered as before, nothing stored.
      expect((await api('PUT', '/org/settings', { blockOwnCommands: true })).status).toBe(200)
      expect((await getConfig()).org).toBeUndefined()
    })
  })
})
