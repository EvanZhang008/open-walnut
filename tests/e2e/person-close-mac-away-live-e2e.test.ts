/**
 * The person writes to a plugin's program run and closes it from the phone while the Mac sleeps, on
 * the real cloud companion (the world: tests/helpers/live-twin-mac.ts; only the Claude CLI is a mock):
 *
 *   phone ──► companion ──► the dev box's session S answers him   (a `session-send-direct` record)
 *   phone ──► companion     PATCH /api/v1/tasks/:id {status:'done'}, the app's own call (a `task-fields` record)
 *   the Mac wakes: it hears the end of S's turn on its link to the dev box, and drains the
 *   companion's journal on another, in no promised order.
 *
 * The run is his and stays closed, by him. 2026-12-25: the end of the turn, heard first, was the newer
 * write, and what he had closed was his to read again (core/offline-merge/apply-fields.ts phaseOver).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { liveWallsAvailable } from '../helpers/live-isolation.js'
import { gatewayCall, inboxOf } from '../helpers/live-daemon.js'
import { KEEPER, S, T, api, companionHearsMac, linkBothAliases, macGoes, macHoldsDevboxAgain, macIsUp, macReturns, phone, setupTwinMac, sleep, teardownTwinMac, waitFor, world } from '../helpers/live-twin-mac.js'

/** Another task's session, on the same dev box. */
const PEER = 'eeeeeeee-5555-4555-8555-555555555555'

/** The task S runs becomes a plugin's program run, at work since before the Mac goes. */
const FIRST_BOOT = `
  await tm.updateTaskRaw(task.id, { phase: 'IN_PROGRESS', tags: ['walnut:plugin-run'] }, { pluginRunMarker: true })
  const peer = (await tm.addTask({ title: 'Paint the harbour gate', project: 'Acme' })).task
  await st.createSessionRecord('PEER_SID', peer.id, 'Acme', '/work', { host: 'KEEPER', title: 'Gate paint', initialProcessStatus: 'idle' })
  await tm.linkSession(peer.id, 'PEER_SID')
`.replaceAll('PEER_SID', PEER).replaceAll('KEEPER', KEEPER)
const WORDS = 'Also check the harbour gate'

type Row = { phase: string; status: string; tags?: string[]; completed_by_person?: boolean; wait_until?: string }
const onMac = async (): Promise<Row> => (await api(world.primary, `/api/tasks/${world.primary.out.taskId}`)).json.task
const onCompanion = async (): Promise<Row | undefined> => (await phone(`/api/tasks/${world.primary.out.taskId}`)).json.task

/** The companion's journal records of `kind` the Mac has not taken yet (core/companion-journal.ts). */
function waiting(kind: string): Array<Record<string, any>> {
  const dir = path.join(world.companion.data, 'cache', 'journal')
  const lines: Array<Record<string, any>> = []
  for (const f of (() => { try { return fs.readdirSync(dir) } catch { return [] } })().filter((n) => /^journal-.*\.ndjson$/.test(n))) {
    for (const l of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) { try { lines.push(JSON.parse(l)) } catch { /* header, torn tail */ } }
  }
  const acked = new Set(lines.flatMap((l) => (Array.isArray(l.ack) ? l.ack : [])))
  return lines.filter((l) => l.kind === kind && typeof l.seq === 'number' && !acked.has(l.seq))
}

/** The lines of the Mac's own log files (in its daemon dir). */
function macLog(): string[] {
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : /^open-walnut-.*\.log$/.test(e.name) ? [path.join(dir, e.name)] : [])
  return walk(world.primary.daemonDir).flatMap((f) => fs.readFileSync(f, 'utf8').split('\n'))
}

describe.skipIf(!liveWallsAvailable())('a program run he wrote to and closed, or parked, on the companion while the Mac slept', () => {
  beforeAll(() => setupTwinMac('wpc-', FIRST_BOOT, { devboxSessions: [{ sid: PEER }] }), 400_000)
  afterAll(() => teardownTwinMac(), 600_000)

  /** `away` happens with the Mac asleep, on the companion and the dev box; then the Mac returns and hears it all. */
  async function whileTheMacSleeps(away: () => Promise<void>): Promise<{ row: Row; heard: string }> {
    await waitFor(async () => (await onCompanion())?.phase === 'IN_PROGRESS' || (await onCompanion())?.phase === 'NEED_ACTION', 120_000, 'the run on the companion')
    await macGoes('asleep')
    await waitFor(async () => !(await companionHearsMac()), 120_000, 'the companion to know the Mac does not answer')
    await away()
    await macReturns('asleep')
    await macHoldsDevboxAgain()
    await waitFor(() => waiting('task-fields').length + waiting('session-send-direct').length === 0, 180_000, 'the Mac to take the companion\'s records')
    // Long enough for the end of S's turn to be heard late too.
    await sleep(2 * T)
    const heard = macLog().filter((l) => (l.includes(world.primary.out.taskId) || l.includes(S)) && /phase transition|queued fields|does not stand|companion fields|session-send|person|delivered/.test(l)).join('\n')
    process.stdout.write(`person-close-mac-away: the Mac's order\n${heard}\n`)
    return { row: await onMac(), heard }
  }

  /** His edit of the task on the phone: the companion takes it, and journals it for the Mac. */
  async function edits(edit: Record<string, unknown>, there: Record<string, unknown>): Promise<void> {
    await sleep(1_000)
    const edited = await phone(`/api/v1/tasks/${world.primary.out.taskId}`, { method: 'PATCH', body: JSON.stringify(edit) })
    expect(edited.status, edited.text).toBe(200)
    expect(await onCompanion()).toMatchObject(there)
    await waitFor(() => waiting('task-fields').length > 0, 40_000, 'the edit in the companion\'s journal')
  }

  /** He writes to S and then edits the task, both on the companion. */
  const writesThenEdits = (words: string, edit: Record<string, unknown>, there: Record<string, unknown>) => whileTheMacSleeps(async () => {
    await waitFor(async () => { const r = await phone(`/api/v1/sessions/${S}/messages`, { method: 'POST', body: JSON.stringify({ text: words }) }); return r.status === 202 ? r : null }, 120_000, 'his message to be taken')
    await waitFor(() => inboxOf(world.devbox, S).some((m) => m.includes(words)), 60_000, 'S to have his message')
    await edits(edit, there)
    expect(waiting('session-send-direct')).toMatchObject([{ sessionId: S, person: true }])
  })

  /** Another task's session on the dev box writes to this task; its host delivers it, no Mac asked. */
  async function peerWrites(text: string): Promise<void> {
    let last: unknown
    await waitFor(async () => { last = await gatewayCall(world.devbox, PEER, 'task_send', { to: world.primary.out.taskId, text, expect_reply: false }); return (last as { ok: boolean }).ok }, 60_000, 'the other task\'s message to be taken').catch((e) => { throw new Error(`${e}: ${JSON.stringify(last)}`) })
    await waitFor(() => inboxOf(world.devbox, S).some((m) => m.includes(text)), 60_000, 'S to have the other task\'s message')
  }
  /** His message with the Mac up opens it again; its answer hands it back to him. */
  async function opensAgain(text: string): Promise<void> {
    const again = await phone(`/api/v1/sessions/${S}/messages`, { method: 'POST', body: JSON.stringify({ text }) })
    expect(again.status, again.text).toBe(202)
    await waitFor(async () => (await onMac()).phase === 'NEED_ACTION', 120_000, 'the answer to hand it back')
  }

  it('is his, and stays closed by him once the Mac is back', async () => {
    await macIsUp()
    await linkBothAliases()
    const { row, heard } = await writesThenEdits(WORDS, { status: 'done' }, { phase: 'COMPLETE' })
    expect(row, heard).toMatchObject({ phase: 'COMPLETE', status: 'done', completed_by_person: true })
    expect(row.tags ?? []).toEqual([])
    expect(inboxOf(world.devbox, S).filter((m) => m.includes(WORDS))).toHaveLength(1)
  }, 900_000)

  it('and one he parked instead stays parked until his time', async () => {
    await opensAgain('And the harbour lights')
    const until = new Date(Date.now() + 24 * 3_600_000).toISOString()
    const { row, heard } = await writesThenEdits('Leave the lights for tomorrow', { phase: 'WAITING', wait_until: until }, { phase: 'WAITING' })
    expect(row, heard).toMatchObject({ phase: 'WAITING', wait_until: until })
  }, 900_000)

  it('another task\'s message its host delivered counts from when it was sent: before his close, it stays closed; after his park, the wait ends', async () => {
    await opensAgain('The lights are fine now')
    const closed = await whileTheMacSleeps(async () => {
      await peerWrites('Which red for the gate?')
      await edits({ status: 'done' }, { phase: 'COMPLETE' })
    })
    expect(closed.row, closed.heard).toMatchObject({ phase: 'COMPLETE', completed_by_person: true })

    await opensAgain('One more look at the gate')
    const parked = await whileTheMacSleeps(async () => {
      await edits({ phase: 'WAITING', wait_until: new Date(Date.now() + 24 * 3_600_000).toISOString() }, { phase: 'WAITING' })
      await sleep(1_000)
      await peerWrites('The paint is here, may I start?')
    })
    // The wait is over; S's turn on it may still be running when the Mac is back, and its end hands the task back.
    expect(parked.row.phase, parked.heard).not.toBe('WAITING')
    await waitFor(async () => (await onMac()).phase === 'NEED_ACTION', 120_000, 'the end of that turn to hand it back')
  }, 900_000)
})
