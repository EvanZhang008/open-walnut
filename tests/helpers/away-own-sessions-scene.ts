/**
 * The scene of tests/e2e/away-own-sessions*-e2e.test.ts: the primary is away, and the machine its sessions run
 * on is asked about them and told to stop them, by a plugin's job there and by a person on its console.
 *
 *   What a machine knows of its own sessions it says itself, and what touches only its own process it does
 *   itself, whoever leads: a session the primary started, one this host started alone, the same answers.
 *
 * Real processes, the CLI mocked. The plugin (garden), its rows and beds are made up.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { waitFor, WINDOWS, type ReplicaCluster } from './replica-cluster.js'
import { gatewayCall, hostJournal, hostStream, keepLogsOnFailure, replicaKnowsDefaultHost, sessionCliPid, turnsWith } from './replica-cluster-reads.js'
import { jobCaller, jobDir, jobPlugin, macConflicts } from './plugin-job-rig.js'

type Answer = Record<string, any>
type Person = (method: string, p: string, body?: unknown) => Promise<{ status: number; json: any; text?: string }>
const PROJECT = 'Garden beds'
export const OWN_SESSIONS_PLUGIN = jobPlugin({ id: 'garden', name: 'Garden' })

export function awayOwnSessionsScene(o: {
  label: string
  /** The host's own server judges the sessions the primary started there. */
  judged: boolean
  /** `person`: a request of the person's own, where the host's console is not who answers them (the companion leads). */
  start(): Promise<{ c: ReplicaCluster; stop(): Promise<void>; ready?(): Promise<unknown>; person?: Person }>
}): void {
  describe(`what a host says and does of its own sessions with the primary away (${o.label})`, () => {
    let c: ReplicaCluster
    let stop: (() => Promise<void>) | undefined
    let token = ''
    let cwd = ''
    let job: ReturnType<typeof jobCaller>
    /** row: started by the primary. long: the same, in a turn that outlives the primary's leaving. bed: made and started here. */
    const row = { id: '', sid: '' }, long = { id: '', sid: '' }, bed = { id: '', sid: '' }
    const both = [['a session the primary started', row], ['a session this host started alone', bed]] as const
    const good = (a: Answer): Answer => { expect(a.ok, JSON.stringify(a).slice(0, 1500)).toBe(true); return a.result }
    const gate = (n: string) => path.join(c.base, `gate-${n}`)
    const turnStates = (sid: string) => hostStream(c, sid).filter((l) => l.subtype === 'session_state_changed').map((l) => l.state)
    /** A turn of its own runs: more began than before `act` (a turn a stop cut left `running` as its last word). */
    const midTurn = async (sid: string, act: () => Promise<unknown>) => {
      const began = () => turnStates(sid).filter((s) => s === 'running').length
      const before = began()
      await act()
      await waitFor(() => (began() > before && turnStates(sid).at(-1) === 'running') || null, 60_000, 'a turn to run')
    }
    // A job's reads through `api` are counted with its writes, 60 a minute: looked at every 3 s.
    /** The host's server looks at its sessions once a second: what someone else's stop did is in every read after one. */
    const looked = () => new Promise((r) => setTimeout(r, 1_500))
    const rowIs = (sid: string, is: (row: Answer) => boolean, what: string) => waitFor(async () => is(await rowOf(sid)) || null, 30_000, what, 3_000)
    let person: Person = (method, p, body = {}) => c.replica(method, p, { token, body })
    const say = (t: { sid: string }, text: string) => person('POST', `/api/v1/sessions/${t.sid}/messages`, { text, messageId: `qm-mobile-${crypto.randomBytes(6).toString('hex')}` })
    const rowOf = async (sid: string): Promise<Answer> => { const a = good(await job('api', { method: 'GET', path: `/api/sessions/${sid}` })); return a.session ?? a }
    /** What every read says the session does, by the name of the read. */
    const states = async (t: { id: string; sid: string }): Promise<Record<string, unknown>> => {
      const listed = good(await job('session_list', { scope: 'all' })).sessions as Answer[]
      const ofTask = good(await job('api', { method: 'GET', path: `/api/sessions/task/${t.id}` })).sessions as Answer[]
      const v1 = good(await job('api', { method: 'GET', path: `/api/v1/sessions/${t.sid}` }))
      return {
        task_get: good(await job('task_get', { id: t.id })).task?.execution?.state,
        task_get_bulk: good(await job('task_get_bulk', { ids: [t.id], fields: ['phase', 'execution'] })).tasks[0]?.execution?.state,
        session: (await rowOf(t.sid)).process_status,
        session_v1: (v1.session ?? v1).process_status,
        task_sessions: (good(await job('task_sessions', { id: t.id })).sessions as Answer[]).find((s) => s.session_id === t.sid)?.process_status,
        sessions_of_task: ofTask.find((s) => s.claudeSessionId === t.sid)?.process_status,
        session_list: listed.find((s) => [s.id, s.claudeSessionId, s.sessionId].includes(t.sid))?.process_status,
      }
    }
    /**
     * The turn a job sent at `sentAt` has ended, by the one field it reads of the task's session: `status_history`,
     * newest first, its move out of `running` and before it the move to `running`, both since the send.
     */
    const lastTurn = async (t: { id: string; sid: string }, sentAt: number): Promise<Answer> => {
      const s = (good(await job('api', { method: 'GET', path: `/api/sessions/task/${t.id}` })).sessions as Answer[]).find((x) => x.claudeSessionId === t.sid)!
      const [end, start] = (s.status_history ?? []) as Answer[]
      return { now: s.process_status, end: end?.process_status, why: end?.reason, start: start?.process_status, since: [start, end].map((m) => Date.parse(m?.timestamp ?? '') >= sentAt), inOrder: String(start?.timestamp) <= String(end?.timestamp), active: Date.parse(s.lastActiveAt) >= sentAt }
    }
    // (A row its own host writes says why in its runner's words.)
    const endedTurn = { now: 'idle', end: 'idle', why: o.judged ? expect.any(String) : 'turn_completed', start: 'running', since: [true, true], inOrder: true, active: true }
    const all = (state: string) => ({ task_get: state, task_get_bulk: state, session: state, session_v1: state, task_sessions: state, sessions_of_task: state, session_list: state })
    const hold = async (t: { id: string; sid: string }, name: string) => {
      await midTurn(t.sid, async () => good(await job('task_send', { to: t.id, title: 'Keep raking', text: `please hold until ${gate(name)}`, expect_reply: false, wake: true })))
    }

    beforeAll(async () => {
      const cluster = await o.start()
      ;({ c, stop } = cluster)
      if (cluster.person) person = cluster.person
      cwd = fs.realpathSync(path.join(c.base, 'hh', 'work'))
      token = await c.pairDevice('garden-phone')
      await c.mac('PUT', `/api/v1/projects/${encodeURIComponent(PROJECT)}/metadata`, { default_host: 'devbox', default_cwd: cwd })
      await waitFor(() => (replicaKnowsDefaultHost(c, PROJECT, 'devbox') ? true : null), 120_000, 'the host\'s copy to hold the project')
      await cluster.ready?.()
      job = jobCaller(await waitFor(() => jobDir(c), 180_000, 'the plugin job to run on the host'))
      for (const [t, title, words] of [[row, 'Rake row A', 'rake row A'], [long, 'Rake row H', `please hold until ${gate('H')}`]] as const) {
        t.id = String((await c.mac('POST', '/api/tasks', { title, project: PROJECT })).json.task.id)
        const s = await c.mac('POST', `/api/v1/tasks/${t.id}/start`, { host: 'devbox', cwd, mode: 'bypass', message: words })
        expect(s.status, JSON.stringify(s.json)).toBe(202)
        t.sid = String(s.json.sessionId)
      }
      await waitFor(() => turnsWith(c, row.sid, 'rake row A') > 0 || null, 120_000, 'the first session to answer')
      await waitFor(() => turnStates(long.sid).at(-1) === 'running' || null, 60_000, 'the long turn to run')
      await waitFor(() => { const s = (c.stores().sessions as { hashes?: Record<string, string> } | null)?.hashes ?? {}; return s[row.sid] && s[long.sid] ? true : null }, 120_000, 'the copy to hold both sessions')
      // The copy has the long one running: it says so until the primary is back.
      await new Promise((r) => setTimeout(r, 5_000))
      c.sleepMac()
      await new Promise((r) => setTimeout(r, WINDOWS.takeoverMs + 10_000))
      const made = good(await job('task_create', {
        title: 'Water bed B', project: PROJECT, description: 'Bed B is dry', tags: ['source:garden'], local: true, pinned: false, idempotency_key: 'garden:bed-b',
        message: 'water bed B', cwd, host: 'devbox', mode: 'bypass', expect_reply: false, workspace: false,
      }))
      bed.id = String(made.id ?? made.task?.id)
      bed.sid = String(made.sessionId ?? made.execution?.sessionId)
      await waitFor(() => turnsWith(c, bed.sid, 'water bed B') > 0 || null, 120_000, 'the session made here to answer')
    }, 900_000)
    afterAll(async () => { await stop?.() }, 180_000)

    it('every read says what a session does now, not what the copy said when the primary left', async () => {
      keepLogsOnFailure(() => c, `away-own-sessions-${o.label}-live`)
      expect(await states(long)).toEqual(all('running'))
      // The turn the copy saw begin goes on: its start is the newest move. (A row its own host writes was made running.)
      if (!o.judged) expect((await rowOf(long.sid)).status_history?.[0]).toMatchObject({ process_status: 'running' })
      const releasedAt = Date.now()
      fs.writeFileSync(gate('H'), '')
      await waitFor(() => turnsWith(c, long.sid, 'released') > 0 || null, 90_000, 'its turn to end')
      await new Promise((r) => setTimeout(r, 2_000))
      expect(await states(long)).toEqual(all('idle'))
      expect(await lastTurn(long, releasedAt)).toMatchObject({ now: 'idle', end: 'idle', since: [false, true], active: true })
      // A message a job sends into a running process: that turn's start and its end too, in a session of either side.
      for (const t of [row, bed]) {
        const sentAt = Date.now()
        good(await job('task_send', { to: t.id, title: 'And weed', text: `weed it ${t.id}`, expect_reply: false, wake: true }))
        await waitFor(() => turnsWith(c, t.sid, `weed it ${t.id}`) > 0 || null, 90_000, 'the message to be answered')
        await looked()
        expect(await lastTurn(t, sentAt)).toEqual(endedTurn)
      }
      expect(await states(bed)).toEqual(all('idle'))
      expect((await rowOf(bed.sid)).status_reason).toBe('turn_completed')
    }, 300_000)

    it('a task this host holds no copy of may exist: every read of it says so in one code', async () => {
      keepLogsOnFailure(() => c, `away-own-sessions-${o.label}-missing`)
      const none = { id: 'zzgarden-none' }
      for (const [name, args] of [['task_get', none], ['task_history', none], ['task_sessions', none], ['task_get_bulk', { ids: [none.id] }]] as const) {
        const a = await job(name, args)
        expect({ name, ok: a.ok, code: a.code, final: a.detail?.final }, JSON.stringify(a)).toEqual({ name, ok: false, code: 'needs_leader', final: true })
        expect(a.message).toMatch(/not in this host's copy.*may exist/)
      }
      const mixed = good(await job('task_get_bulk', { ids: [row.id, none.id] })).tasks as Answer[]
      expect(mixed.map((t) => [t.id, t.code])).toEqual([[row.id, undefined], [none.id, 'needs_leader']])
    }, 300_000)

    it.each(both)('task_stop ends %s here, and the row says who asked', async (_what, t) => {
      keepLogsOnFailure(() => c, `away-own-sessions-${o.label}-stop`)
      await hold(t, `stop-${t.id}`)
      // The rule of who may stop whose is the primary's: never its own session.
      expect(await gatewayCall(c, t.sid, 'task_stop', { id: t.id })).toMatchObject({ ok: false, error: { message: expect.stringContaining('(own_session)') } })
      expect(sessionCliPid(c, t.sid)).toBeGreaterThan(0)
      const stopped = good(await job('task_stop', { id: t.id }))
      expect(stopped).toMatchObject({ status: 'terminated', sessionId: t.sid })
      await waitFor(() => sessionCliPid(c, t.sid) <= 0 || null, 30_000, 'its process to be gone')
      expect(await states(t)).toEqual(all('stopped'))
      expect(await rowOf(t.sid)).toMatchObject({ stopRequest: { id: stopped.stopRequest.id, state: 'confirmed', by: 'agent' }, endCause: { by: 'agent', why: 'asked' } })
      expect((await rowOf(t.sid)).personStop).toBeUndefined()
      // Noted for the primary under its own id, where the primary judges the session.
      if (!(o.judged && t === row)) expect(hostJournal(c).filter((r) => r.kind === 'stop' && r.sid === t.sid)).toMatchObject([{ stopRequestId: stopped.stopRequest.id, by: 'agent' }])
      // It was nobody's wish that it waits: the next message starts it again.
      const sentAt = Date.now()
      good(await job('task_send', { to: t.id, title: 'Again', text: `rake it again ${t.id}`, expect_reply: false, wake: true }))
      await waitFor(() => turnsWith(c, t.sid, `rake it again ${t.id}`) > 0 || null, 120_000, 'the session to go on')
      await looked()
      expect(await lastTurn(t, sentAt)).toEqual(endedTurn)
    }, 300_000)

    it.each(both)('a person\'s Stop ends the turn of %s, then the session, and the row says it was theirs', async (_what, t) => {
      keepLogsOnFailure(() => c, `away-own-sessions-${o.label}-person`)
      // Their own words, whose turn they end: the CLI's end of a turn cut off.
      await midTurn(t.sid, async () => { const said = await say(t, `please hold until ${gate(`never-${t.id}`)} aborted when stopped`); expect(said.status, JSON.stringify(said.json)).toBe(202) })
      const ended = await person('POST', `/api/v1/sessions/${t.sid}/interrupt`)
      expect({ status: ended.status, json: ended.json }, ended.text).toMatchObject({ status: 200, json: { status: 'interrupted', sessionId: t.sid } })
      await rowIs(t.sid, (r) => r.process_status !== 'running', 'the turn to be over')
      await looked()
      // A session this host judges stops by its own runner's rule (claude-code-session.ts interrupt): it ends the
      // process where it cannot be sure of ending the turn alone, as it does for a resume it has not read yet.
      const over = o.judged && t === row ? String((await rowOf(t.sid)).process_status) : 'idle'
      expect(await states(t)).toEqual(all(over))
      // How the turn ended, and whose stop that was. (A session this host judges keeps its own row's words of it.)
      expect(await rowOf(t.sid)).toMatchObject({ ...(o.judged && t === row ? {} : { status_reason: 'turn_interrupted' }), personStop: { by: 'person', how: 'turn' } })
      // Their next words: it waits for them no longer.
      const wrote = await say(t, `now row ${t.id}`)
      expect(wrote.status, wrote.text).toBe(202)
      await waitFor(() => turnsWith(c, t.sid, `now row ${t.id}`) > 0 || null, 120_000, 'their words to be answered')
      await rowIs(t.sid, (r) => r.personStop === undefined, 'the stop to be over')
      const closed = await person('POST', `/api/v1/sessions/${t.sid}/terminate`)
      expect({ status: closed.status, json: closed.json }, closed.text).toMatchObject({ status: 200, json: { status: 'terminated', sessionId: t.sid } })
      await waitFor(() => sessionCliPid(c, t.sid) <= 0 || null, 30_000, 'its process to be gone')
      await looked()
      expect(await states(t)).toEqual(all('stopped'))
      expect(await rowOf(t.sid)).toMatchObject({ status_reason: 'user_terminated', personStop: { by: 'person', how: 'session' }, stopRequest: { by: 'human', state: 'confirmed' } })
    }, 300_000)

    it('the primary back: it holds the same stops, and starts nothing again', async () => {
      keepLogsOnFailure(() => c, `away-own-sessions-${o.label}-back`)
      const shown = [await rowOf(row.sid), await rowOf(bed.sid)]
      c.wakeMac()
      await c.waitBack(token)
      for (const was of shown) {
        const now = await waitFor(async () => {
          const s = (await c.mac('GET', `/api/sessions/${was.claudeSessionId}`)).json?.session
          return s?.personStop && s.process_status === 'stopped' ? s : null
        }, 120_000, 'the primary to hold the stop')
        expect(now).toMatchObject({ personStop: { id: was.personStop.id, by: 'person', how: 'session' }, stopRequest: { id: was.stopRequest.id, by: 'human' } })
      }
      await new Promise((r) => setTimeout(r, 8_000))
      expect([row, bed].map((t) => sessionCliPid(c, t.sid) > 0)).toEqual([false, false])
      expect(macConflicts(c)).toEqual([])
    }, 300_000)
  })
}
