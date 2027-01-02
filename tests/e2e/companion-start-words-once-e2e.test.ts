/**
 * The words of a start go into its session once, whoever gives them, on real processes with the companion and the Mac both
 * coming and going (src/core/leader/start-settle.ts settleInSession, src/core/offline-merge/asked-starts.ts):
 *
 *   - a session is up, and its start is in the companion's book still: words typed then are in the book before the answer;
 *   - the Mac made a start of the companion's and gave the words after it, and left before it said so: the companion gives
 *     none of them again, whether that session runs or was stopped since;
 *   - the companion made it and gave the words, and the Mac, which holds a copy, first reads that machine's journal alone:
 *     it gives none of them again to the session, which was stopped since.
 *
 * The two servers and the links between them: tests/helpers/mac-and-companion.ts.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('walnut-companion-start-words-once'))
import { WALNUT_HOME } from '../../src/constants.js'
import { getTask } from '../../src/core/task-manager.js'
import { COMPANION_HANDOVER_HOST } from '../../src/core/companion-journal-drain.js'
import { journalWholeAt } from '../../src/core/offline-merge/journals-read.js'
import { startSessionId } from '../../src/replica/start-core.js'
import { COMPANION_DOOR, MACHINE_DOOR, macAndCompanion, sleep, type MacAndCompanion } from '../helpers/mac-and-companion.js'

let w: MacAndCompanion
beforeAll(async () => { w = await macAndCompanion() }, 420_000)
afterAll(async () => { await w?.stop() }, 60_000)

const press = (id: string, words: string) => w.phone('POST', `/api/v1/tasks/${id}/start`, { message: `snapshot-clean-turn:${words}` })
const end = (sid: string) => w.phone('POST', `/api/v1/sessions/${sid}/terminate`, {})
/** What the Mac still holds of what it was asked while away. */
const macHolds = (id: string): boolean => { try { return fs.readFileSync(path.join(WALNUT_HOME, 'cache', 'asked-starts.json'), 'utf8').includes(`"taskId": "${id}"`) } catch { return false } }
/**
 * For the Mac to send the companion its copy of a task it took, and to say with its next heartbeat (each 15 s) that it
 * changed nothing since: gone before that, the companion starts that task only with the Mac (leader/primary-task.ts).
 */
const COPIED_MS = 25_000
/** A start that is owed, and other words typed after it, which wait for its session. */
async function two(title: string, older: string, newer: string): Promise<string> {
  const id = await w.lost(title, older)
  const r = await press(id, newer)
  expect(JSON.stringify(r.body)).toContain('what you typed now goes in after it')
  expect(w.owed(id)?.then).toHaveLength(1)
  return id
}
/** Both are in one session of the task, each once, the older first. */
function eachOnce(older: string, newer: string, sid: string): void {
  expect([w.ranWith(older), w.ranWith(newer)]).toEqual([[[sid, 1]], [[sid, 1]]])
  expect(w.stream(sid).indexOf(`"result":"${older}"`)).toBeLessThan(w.stream(sid).indexOf(`"result":"${newer}"`))
}

describe('the words of a start are in its session once', () => {
  it('the companion has its own copies, and the Mac read its journal', () => w.ready(), 400_000)

  it('its session is up and the start is still in the book: words typed then are taken, and go in', async () => {
    await w.away()
    const id = await w.task('Row to be thinned')
    // That machine makes it, and the companion never hears; the Mac takes the start, and goes away again.
    w.links.ownMute = 'its answers from a start on'
    const cut = press(id, 'thinned').catch(() => null)
    await w.waitFor(() => w.ranWith('thinned').length > 0, 60_000, 'that machine to have made it')
    w.links.ownLate = true
    await w.replica.restart()
    w.links.ownMute = ''
    await cut
    w.macReturns(MACHINE_DOOR)
    await w.waitFor(() => w.owed(id)?.handed && macHolds(id), 120_000, 'the Mac to have taken it')
    await sleep(COPIED_MS)
    w.macLeaves(); w.links.ownLate = false
    await w.waitFor(async () => { const b = (await w.phone('GET', `/api/v1/tasks/${id}`)).body, t = b.task ?? b; return t.session_id || t.session_ids?.length }, 120_000, 'its session to show')
    const r = await press(id, 'thinned-more')
    // Taken, or said not to be: never `started` of the older words alone.
    const took = JSON.stringify(r.body).match(/goes in after|goes in there/) !== null
    expect(took || r.body.error?.code === 'session_exists', JSON.stringify(r)).toBe(true)
    const sid = w.ranWith('thinned')[0]![0]
    if (took) await w.waitFor(() => w.ranWith('thinned-more').length > 0, 60_000, 'the new words to be answered')
    w.macReturns()
    await w.waitFor(() => !w.owed(id) && !macHolds(id), 120_000, 'nothing to be owed')
    await w.noSecond(id)
    if (took) eachOnce('thinned', 'thinned-more', sid)
    await end(sid)
  }, 900_000)

  it.each(['runs', 'was stopped'])('the Mac made it, gave both, and left before it said so; its session %s', async (how) => {
    const [older, newer] = how === 'runs' ? ['hoed', 'hoed-again'] : ['dug', 'dug-again']
    await w.away()
    const id = await two(`Row to be ${older}`, older, newer)
    const op = String(w.owed(id).opId)
    const back = Date.now()
    w.macReturns()
    await w.waitFor(() => w.owed(id)?.handed?.ops.length === 2 && macHolds(id), 120_000, 'the Mac to have taken both')
    // And to have read that journal to its end since it is back: shut before that, it waits for the rest of it and gives nothing.
    await w.waitFor(() => journalWholeAt(COMPANION_HANDOVER_HOST) > back, 120_000, 'the Mac to have read the companion\'s journal to its end')
    w.links.shut = COMPANION_DOOR
    await w.waitFor(() => w.ranWith(newer).length > 0, 180_000, 'the Mac to have given both')
    const sid = w.ranWith(newer)[0]![0]
    // The one the start's op id names, as if the companion had made it.
    expect(sid).toBe(startSessionId(op, id))
    expect(w.owed(id), 'the companion never heard').toBeDefined()
    if (how !== 'runs') {
      expect((await fetch(`http://127.0.0.1:${w.macPort}/api/v1/sessions/${sid}/terminate`, { method: 'POST' })).ok).toBe(true)
      await sleep(3_000)
    }
    w.macLeaves(); w.links.ownLate = false
    await w.waitFor(w.leads, 120_000, 'the companion to lead')
    await w.waitFor(() => !w.owed(id), 90_000, 'it to find that both are there')
    await sleep(15_000)
    eachOnce(older, newer, sid)
    w.macReturns()
    await w.waitFor(() => !macHolds(id), 120_000, 'the Mac to hold nothing of it')
    await w.noSecond(id)
    await sleep(10_000)
    eachOnce(older, newer, sid)
    await end(sid)
  }, 900_000)

  it('the companion made it and gave both, its session was stopped, and the Mac reads that machine first', async () => {
    await w.away()
    const id = await two('Row to be staked', 'staked', 'staked-again')
    w.macReturns(MACHINE_DOOR)
    await w.waitFor(() => w.owed(id)?.handed?.ops.length === 2 && macHolds(id), 120_000, 'the Mac to have taken both')
    await sleep(COPIED_MS)
    w.macLeaves(); w.links.ownLate = false
    await w.waitFor(() => w.ranWith('staked-again').length > 0, 180_000, 'the companion to have given both')
    await w.waitFor(() => !w.owed(id), 60_000, 'nothing to be owed')
    const sid = w.ranWith('staked-again')[0]![0]
    expect((await end(sid)).status).toBeLessThan(300)
    await sleep(3_000)
    expect(macHolds(id), 'the Mac still has its copy').toBe(true)
    w.macReturns(COMPANION_DOOR)
    await w.waitFor(async () => (await getTask(id)).session_id, 180_000, 'the Mac to take its session over')
    await sleep(30_000)
    eachOnce('staked', 'staked-again', sid)
    w.links.shut = ''
    await w.waitFor(() => !macHolds(id), 180_000, 'the Mac to hear that they were given')
    await sleep(10_000)
    await w.noSecond(id)
    eachOnce('staked', 'staked-again', sid)
  }, 900_000)
})
