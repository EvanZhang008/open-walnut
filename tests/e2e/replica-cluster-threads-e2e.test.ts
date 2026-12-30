/**
 * A host's sessions read and write their Threads while the Mac sleeps, every piece a real process
 * (tests/helpers/replica-cluster.ts): the Mac server with its daemon, the host's daemon twin and the
 * follower (`web --replica`) it supervises. The calls go by the daemon's gateway, as a session's do.
 *
 *   awake   a session on devbox opens a thread; the host's copy holds it, and none of a task that runs
 *           nowhere here.
 *   away    it lists its threads and reads one (a copy, as of when), writes on it, opens another, writes on
 *           that one by the id it was given, and reads all of it back, marked pending; a close is listed as
 *           pending; another task's threads still need the leader.
 *   wake    the Mac holds each once, under the same id, in order; asleep again, the host's copy says it all
 *           with nothing pending; awake again, nothing changed.
 *
 * Twins: as tests/e2e/replica-cluster-e2e.test.ts (REPLICA_CLUSTER_TWINS picks).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { BUN, sleep, startReplicaCluster, waitFor, WINDOWS, type ReplicaCluster, type Twin } from '../helpers/replica-cluster.js'
import { gatewayCall, hostJournal, keepLogsOnFailure, turnsWith } from '../helpers/replica-cluster-reads.js'

const TWINS = (process.env.REPLICA_CLUSTER_TWINS ?? (BUN ? 'source,standalone' : 'source')).split(',').map((t) => t.trim()).filter((t): t is Twin => t === 'source' || t === 'standalone')
type Row = Record<string, any>
const okOf = (r: Row): Row => { expect(r.ok, JSON.stringify(r).slice(0, 2000)).toBe(true); return r.result as Row }
const show = (label: string, v: unknown) => process.stdout.write(`replica-cluster-threads-e2e: ${label} ${JSON.stringify(v).slice(0, 1500)}\n`)

describe.each(TWINS)('a host\'s sessions keep reading and writing their Threads while the Mac sleeps (%s twin)', (twin) => {
  let c: ReplicaCluster
  let token = ''
  let task = '', sid = '', elsewhere = ''
  let first = '', closing = '', made = ''
  const call = (op: string, args: Row) => gatewayCall(c, sid, op, args) as Promise<Row>
  /** The Mac's own threads of the task, whole. */
  const onMac = async (id = task): Promise<Row[]> => ((await c.mac('GET', `/api/v1/tasks/${id}/threads`)).json.threads ?? []) as Row[]
  const copied = (id: string): string => { try { return fs.readFileSync(path.join(c.replicaData, 'cache', 'replica', 'threads', id, 'node.json'), 'utf8') } catch { return '' } }
  const heldThreads = (): Row[] => (hostJournal(c) as Row[]).filter((r) => r.kind === 'op' && String(r.op).startsWith('thread_'))
  async function asleep(): Promise<void> {
    const slept = c.sleepMac()
    await c.waitAway(token)
    const quietAt = slept.after + WINDOWS.quietMs + 1_000
    if (Date.now() < quietAt) await sleep(quietAt - Date.now())
  }

  beforeAll(async () => {
    c = await startReplicaCluster({ twin, macConfigExtra: ['experimental:', '  threads: true', '  task_threads: true'] })
    process.stdout.write(`replica-cluster-threads-e2e: ${twin} cluster at ${c.base}\n`)
    const cwd = fs.realpathSync(path.join(c.base, 'hh', 'work'))
    token = await c.pairDevice('marina-phone')
    const make = async (title: string): Promise<string> => {
      const r = await c.mac('POST', '/api/tasks', { title, project: 'Acme' })
      expect(r.status, JSON.stringify(r.json)).toBe(201)
      return String(r.json.task.id)
    }
    task = await make('Book the venue')
    elsewhere = await make('Price the caterer')
    const st = await c.mac('POST', `/api/v1/tasks/${task}/start`, { host: 'devbox', cwd, mode: 'default', message: 'hello venue' })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    sid = st.json.sessionId as string
    await waitFor(() => turnsWith(c, sid, 'hello venue') > 0, 120_000, 'the session to answer')
    const open = async (title: string, on: Row = {}): Promise<string> => String(okOf(await call('thread_create', { request: { title: 'Say where this stands' }, title, text: `${title}, said first`, from: 'node', state: 'wip', ...on })).thread?.id)
    first = await open('Which hall')
    closing = await open('Old list')
    await open('Which caterer', { task: elsewhere })
    await waitFor(() => (copied(task).includes(first) && copied(task).includes(closing) ? true : null), 180_000, 'the host\'s copy to hold the threads')
  }, 900_000)
  afterAll(async () => { await c?.stop() }, 120_000)

  it('the Mac asleep: reads its threads, writes on one, opens one, writes on that, and reads all of it back', async () => {
    keepLogsOnFailure(() => c, `threads-${twin}`)
    expect(copied(elsewhere), 'a task that runs nowhere on this host is not copied').toBe('')
    await asleep()
    const list = okOf(await call('thread_list', {}))
    show('away list', list)
    expect(list.threads.map((t: Row) => t.id).sort()).toEqual([first, closing].sort())
    expect(Date.parse(list.copy.as_of)).toBeGreaterThan(Date.now() - 600_000)
    expect(JSON.stringify(okOf(await call('thread_get', { id: first })))).toContain('Which hall, said first')

    const wrote = okOf(await call('thread_update', { id: first, reply: 'The north hall is free.', tldr: 'North hall', state: 'done' }))
    expect(wrote.held, JSON.stringify(wrote)).toBe(true)
    const opened = okOf(await call('thread_create', { request: { title: 'Say where this stands' }, title: 'Where guests park', text: 'The lot behind the hall?', from: 'node', state: 'wip' }))
    show('away create', opened)
    made = String(opened.threadId)
    expect(made).toMatch(/^th-[a-f0-9]{12}$/)
    okOf(await call('thread_update', { id: made, reply: 'The lot has 40 places.' }))
    okOf(await call('thread_update', { id: made, reply: 'The lot has 40 places, 5 for vans.', state: 'done' }))
    okOf(await call('thread_update', { id: closing, close: 'dropped', close_why: 'The new list replaced it' }))

    const one = okOf(await call('thread_get', { id: first }))
    expect(one.thread, JSON.stringify(one).slice(0, 1500)).toMatchObject({ id: first, pending: true })
    expect(JSON.stringify(one.thread)).toContain('The north hall is free.')
    const two = okOf(await call('thread_get', { id: made }))
    show('away read of the thread made away', two)
    expect(two.thread).toMatchObject({ id: made, title: 'Where guests park', pending: true })
    expect(JSON.stringify(two.thread)).toContain('5 for vans')
    const all = okOf(await call('thread_list', {}))
    expect(all.threads.map((t: Row) => t.id).sort()).toEqual([first, closing, made].sort())
    // The first words on the new thread are under the later ones: said, as the close is.
    expect(all.copy.pending_writes).toMatchObject([{ op: 'thread_update', thread: made, words: 'The lot has 40 places.', fields: ['reply'] }, { op: 'thread_update', thread: closing, words: 'The new list replaced it' }])
    expect(all.copy.on_top).toBe(5)

    const other = await call('thread_list', { task: elsewhere })
    // A route's own why stops at the op's executor (local-calls.ts finalAway): its code and words come through.
    expect(other.error, JSON.stringify(other).slice(0, 800)).toMatchObject({ code: 'needs_leader', detail: { final: true } })
    expect(String(other.error.message)).toContain('this is not among them')
    // Each write is in the journal once, as before; the new thread's id beside its call, never in it.
    expect(heldThreads().map((r) => r.op)).toEqual(['thread_update', 'thread_create', 'thread_update', 'thread_update', 'thread_update'])
    expect(heldThreads()[1]).toMatchObject({ held: true, newThread: made, forTask: task })
    expect(JSON.stringify(heldThreads()[1]!.args)).not.toContain(made)
  }, 600_000)

  it('the Mac wakes: each is there once under its id; asleep and awake again, nothing is pending and nothing changes', async () => {
    keepLogsOnFailure(() => c, `threads-${twin}`)
    c.wakeMac()
    await c.waitBack(token)
    await waitFor(async () => ((await onMac()).find((t) => t.id === made)?.state === 'answered' && (await onMac()).find((t) => t.id === closing)?.closed ? true : null), 180_000, 'the Mac to run the held writes')
    const after = await onMac()
    expect(after.map((t) => t.id).sort()).toEqual([first, closing, made].sort())
    expect(after.find((t) => t.id === made)).toMatchObject({ title: 'Where guests park', reply: 'The lot has 40 places, 5 for vans.' })
    expect(after.find((t) => t.id === first)).toMatchObject({ reply: 'The north hall is free.', latest: 'North hall', state: 'answered' })
    await waitFor(() => (copied(task).includes(made) ? true : null), 180_000, 'the host\'s copy to hold the thread made away')
    await sleep(10_000)

    await asleep()
    const again = okOf(await call('thread_list', { closed: true }))
    show('second absence', again)
    expect(JSON.stringify(again)).not.toContain('"pending"')
    expect(again.copy.pending_writes).toBeUndefined()
    expect(JSON.stringify(okOf(await call('thread_get', { id: made })))).toContain('5 for vans')
    c.wakeMac()
    await c.waitBack(token)
    await sleep(5_000)
    const stands = (rows: Row[]) => rows.map((t) => ({ id: t.id, state: t.state, reply: t.reply, messages: t.messages?.length })).sort((a, b) => String(a.id).localeCompare(String(b.id)))
    expect(stands(await onMac())).toEqual(stands(after))
  }, 600_000)
})
