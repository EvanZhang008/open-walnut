/**
 * The words of a start, on real processes, with the companion and the primary both coming and going
 * (src/core/leader/starts-owed.ts, src/core/offline-merge/asked-starts.ts):
 *
 *   - the Mac took a start, could not make it yet, and went away again: a press with new words starts it on the
 *     companion's machine, the older words first, and the Mac, back once more, takes that one session over;
 *   - a start that went out and is older than two hours when the Mac is back: that machine is asked first. It made it: its
 *     session is the task's, and nothing says otherwise. It did not: the task says so, and keeps the words;
 *   - a list of the Mac from before it took the task takes the row away for a moment: the start is still made, once.
 *
 * This process is the Mac's server, the companion is a child with the Mac's session runtime in it, the sessions are mock
 * CLIs there (as in tests/e2e/companion-starts-handover-e2e.test.ts). In one process, with every order of events:
 * tests/e2e/companion-start-words-e2e.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('walnut-companion-start-words-handover'))
import { getTask } from '../../src/core/task-manager.js'
import { MACHINE_DOOR, macAndCompanion, sleep, type MacAndCompanion } from '../helpers/mac-and-companion.js'

let w: MacAndCompanion
beforeAll(async () => { w = await macAndCompanion() }, 420_000)
afterAll(async () => { await w?.stop() }, 60_000)

describe('the words of a start, the companion and the Mac both coming and going', () => {
  it('the companion has its own copies, and the Mac read its journal', () => w.ready(), 400_000)

  it('the Mac took it, could not make it, and went away again: a new press starts it, older words first, one session', async () => {
    await w.away()
    const id = await w.lost('Row to be raked', 'raked')
    // The Mac reads the companion's journal, and not that machine's: it waits for its word.
    w.macReturns(MACHINE_DOOR)
    await w.waitFor(() => w.owed(id)?.handed, 120_000, 'the Mac to have taken it')
    await w.waitFor(() => getTask(id).catch(() => null), 60_000, 'the task to come')
    // Long enough for the companion to have the task as the Mac holds it: a start of a copy that is behind waits for the Mac.
    await sleep(20_000)
    expect([(await getTask(id)).session_id ?? null, (await getTask(id)).last_start ?? null]).toEqual([null, null])
    expect(w.owed(id), 'still owed').toMatchObject({ body: { message: 'snapshot-clean-turn:raked' } })
    w.macLeaves()
    // Nothing of it runs before the press: that machine is not linked yet.
    await sleep(2_000)
    const press = w.phone('POST', `/api/v1/tasks/${id}/start`, { message: 'snapshot-clean-turn:raked-again' })
    w.links.ownLate = false
    const r = await press
    expect([200, 503, 504], JSON.stringify(r)).toContain(r.status)
    expect(JSON.stringify(r.body)).not.toContain('kept for your Mac already')
    await w.waitFor(() => w.ranWith('raked-again').length > 0, 120_000, 'the new words to be answered')
    w.macReturns()
    const sid = await w.waitFor(async () => (await getTask(id)).session_id, 180_000, 'the Mac to take it over')
    await w.waitFor(() => !w.owed(id), 120_000, 'nothing to be owed')
    await w.noSecond(id)
    expect([w.ranWith('raked'), w.ranWith('raked-again')]).toEqual([[[sid, 1]], [[sid, 1]]])
    expect(w.stream(sid).indexOf('"result":"raked"')).toBeLessThan(w.stream(sid).indexOf('"result":"raked-again"'))
    await w.phone('POST', `/api/v1/sessions/${sid}/terminate`, {})
  }, 900_000)

  it('older than two hours, and that machine made it: the Mac asks it first, and takes its session', async () => {
    await w.away()
    const id = await w.task('Row to be mulched')
    // That machine makes it, and the companion never hears.
    w.links.ownMute = 'its answers from a start on'
    const cut = w.phone('POST', `/api/v1/tasks/${id}/start`, { message: 'snapshot-clean-turn:mulched' }).catch(() => null)
    await w.waitFor(() => w.ranWith('mulched').length > 0, 60_000, 'that machine to have made it')
    expect(w.owed(id)?.sentAt).toBeGreaterThan(0)
    w.links.ownLate = true
    w.hoursAgo()
    await w.replica.restart()
    w.links.ownMute = ''
    await cut
    w.macReturns(MACHINE_DOOR)
    await w.waitFor(() => w.owed(id)?.handed && getTask(id).catch(() => null), 120_000, 'the Mac to have taken it')
    await sleep(8_000)
    expect(JSON.stringify((await getTask(id)).last_start ?? null), 'the Mac says nothing of it before that machine was asked').not.toContain('never started')
    w.macReturns()
    const sid = await w.waitFor(async () => (await getTask(id)).session_id, 180_000, 'the Mac to take its session')
    await w.waitFor(() => !w.owed(id), 120_000, 'nothing to be owed')
    await w.noSecond(id)
    expect(w.ranWith('mulched')).toEqual([[sid, 1]])
    expect((await getTask(id)).last_start?.state ?? 'none').not.toBe('failed')
    w.links.ownLate = false
    await w.phone('POST', `/api/v1/sessions/${sid}/terminate`, {})
  }, 900_000)

  it('older than two hours, and that machine has nothing of it: the task says that it never started, and keeps the words', async () => {
    await w.away()
    const id = await w.lost('Row to be edged', 'edged', { old: true })
    w.macReturns()
    await w.waitFor(async () => (await getTask(id).catch(() => null))?.last_start?.state === 'failed', 180_000, 'the task to say so')
    const t = await getTask(id)
    expect(t.last_start!.error).toMatch(/^Did not start: .*never started.*Its words are the description of the task\.$/)
    expect(t.description).toBe('snapshot-clean-turn:edged')
    await w.waitFor(() => !w.owed(id), 120_000, 'the companion to hear of it')
    expect(w.ranWith('edged')).toEqual([])
    // And pressed again, the Mac away once more: started there, with the new words.
    await w.away()
    await w.waitFor(() => w.boxHolds('snapshot-clean-turn:edged'), 60_000, 'its copy')
    const r = await w.phone('POST', `/api/v1/tasks/${id}/start`, { message: 'snapshot-clean-turn:edged-today' })
    expect(JSON.stringify(r.body)).not.toContain('kept for your Mac already')
    // Made there, or kept where the companion's copy of the task is not the newest yet: either way once, with its words.
    expect(r.status === 200 || /Your start is kept/.test(String(r.body.error?.message)), JSON.stringify(r)).toBe(true)
    w.macReturns()
    const sid = await w.waitFor(async () => (await getTask(id)).session_id, 180_000, 'the Mac to take it over')
    await w.waitFor(() => !w.owed(id) && w.ranWith('edged-today').length > 0, 120_000, 'its words to be answered, and nothing to be owed')
    await w.noSecond(id)
    expect([w.ranWith('edged-today'), w.ranWith('edged')]).toEqual([[[sid, 1]], []])
    await w.phone('POST', `/api/v1/sessions/${sid}/terminate`, {})
  }, 900_000)

  it('a list from before the Mac took the task takes its row away for a moment: still owed, and made once', async () => {
    await w.away()
    const id = await w.lost('Row to be sown', 'sown')
    w.macReturns(MACHINE_DOOR)
    await w.waitFor(() => getTask(id).catch(() => null), 120_000, 'the task to come')
    await w.waitFor(() => w.owed(id)?.handed, 60_000, 'the Mac to have taken the start')
    const list = async (entries: unknown[], asOf: number) => (await fetch(`http://127.0.0.1:${w.replica.port}/bridge/replica`, { method: 'POST', headers: { authorization: `Bearer ${w.replica.tokens.primaryMachine}`, 'content-type': 'application/json' }, body: JSON.stringify({ op: 'sync', kind: 'tasks', entries, asOf }) })).json() as Promise<Record<string, any>>
    const before = JSON.parse(fs.readFileSync(path.join(w.replica.box.data, 'cache', 'task-replica.json'), 'utf8')) as { hashes: Record<string, string>; asOf: number }
    // The rows it holds: its `order` is as the last whole list had it, and a second row missing from this one is removed too.
    const entries = Object.entries(before.hashes).filter(([k]) => k !== id).map(([k, h]) => ({ k, h }))
    let said: unknown
    await w.waitFor(async () => { const r = await list(entries, before.asOf).catch((e: unknown) => ({ error: String(e) }) as Record<string, unknown>); said = r; return r.removed === 1 }, 60_000, 'the row to go').catch((e: unknown) => { throw new Error(`${JSON.stringify(said)} ${String(e)}`) })
    await sleep(3_000)
    expect(w.owed(id), 'still owed').toMatchObject({ body: { message: 'snapshot-clean-turn:sown' } })
    w.macReturns()
    const sid = await w.waitFor(async () => (await getTask(id)).session_id, 180_000, 'it to be made')
    await w.waitFor(() => w.ranWith('sown').length > 0, 90_000, 'its answer')
    await w.waitFor(() => !w.owed(id), 120_000, 'nothing to be owed')
    w.links.ownLate = false
    await w.noSecond(id)
    expect(w.ranWith('sown')).toEqual([[sid, 1]])
  }, 900_000)
})
