/**
 * A session's task_create and task_complete while the Mac sleeps, on the real cloud companion that
 * leads its host (the world: tests/helpers/live-twin-mac.ts; only the Claude CLI is a mock):
 *
 *   dev box session S ──► companion   task_create with a first message: made there, its start kept for the Mac
 *   dev box session S ──► companion   task_complete with a result and what is not done
 *   the Mac wakes and drains the companion's journal.
 *
 * On the Mac the closed task stays closed, its kept start never runs, and the report its close gave is
 * there (so it reads Partial). 2026-12-16: four tasks made and closed this way were started again when the
 * Mac came back. The records here are the companion's own: tests/core/companion-close-of-away-task.test.ts
 * pins the same with records built by hand. A task left open is the control: the Mac does
 * try its kept start (in a folder that is not there, so no CLI is run).
 *
 * A second one is made and closed the same way by a test run (`WALNUT_TEST_RUN=production:<label>`): it is a
 * test object on both, so it never shows on the user's board. A label that does not name this Walnut makes nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { liveWallsAvailable } from '../helpers/live-isolation.js'
import { gatewayCall } from '../helpers/live-daemon.js'
import { KEEPER, S, T, api, companionHearsMac, companionLeads, linkBothAliases, macGoes, macHoldsDevboxAgain, macIsUp, macReturns, phone, setupTwinMac, sleep, teardownTwinMac, waitFor, world } from '../helpers/live-twin-mac.js'

type Row = { phase: string; plugin_only?: string; completed_at?: string; result_report?: { via?: string; at?: string; result?: string; not_done?: string[]; by?: string } }

const onMac = async (id: string): Promise<Row | undefined> => (await api(world.primary, `/api/tasks/${id}`)).json.task
const onCompanion = async (id: string): Promise<Row | undefined> => (await phone(`/api/tasks/${id}`)).json.task

/** The lines of a server's own log files that name one of `ids`. */
function logOf(dir: string, ids: string[]): string[] {
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : /^open-walnut-.*\.log$/.test(e.name) ? [path.join(d, e.name)] : [])
  return walk(dir).flatMap((f) => fs.readFileSync(f, 'utf8').split('\n')).filter((l) => ids.some((id) => l.includes(id)))
}
const macSaid = (id: string, words: RegExp): string[] => logOf(world.primary.daemonDir, [id]).filter((l) => words.test(l))
const RAN = /asked starts: a start asked while away (ran|did not run)/

const devboxLogs = (): string[] => fs.readdirSync(world.devbox.dir).filter((f) => f.endsWith('.log')).map((f) => path.join(world.devbox.dir, f))

/** S's own call through its dev box, answered by whoever leads it. */
async function asS(name: string, args: Record<string, unknown>, testRun?: string): Promise<Record<string, any>> {
  let last: any
  await waitFor(async () => { last = await gatewayCall(world.devbox, S, name, args, testRun); return last.ok }, 60_000, `${name} to be taken`)
    .catch(() => {
      // Who refused it, and why: the companion's and the dev box's own lines about calls.
      const lines = [String(world.companion.log), ...devboxLogs().map((f) => fs.readFileSync(f, 'utf8'))].flatMap((text) => text.split('\n').filter((l) => /gateway|backup leader|took nothing|task_complete/.test(l)).slice(-15))
      throw new Error(`${name} was not taken: ${JSON.stringify(last)}\n${lines.join('\n')}`)
    })
  return last.result
}

describe.skipIf(!liveWallsAvailable())('a task a session made and closed on the companion while the Mac slept', () => {
  // Both take the test-run label as the user's own install does (core/test-run.ts).
  const asInstalled = { WALNUT_TEST_RUN_MARK: '1', WALNUT_TEST_RUN_GUARD: '1' }
  beforeAll(() => setupTwinMac('wcc-', '', { macEnv: asInstalled, companionEnv: asInstalled }), 400_000)
  afterAll(() => teardownTwinMac(), 600_000)

  it('stays closed on the Mac with its report, and its kept start never runs; the start of one left open is tried', async () => {
    await macIsUp()
    await linkBothAliases()
    await macGoes('asleep')
    await waitFor(async () => !(await companionHearsMac()), 120_000, 'the companion to know the Mac does not answer')
    await waitFor(async () => (await companionLeads()).some((l) => l.host === KEEPER), 120_000, 'the companion to lead the dev box')

    // In no folder: the Mac asks a model to name the folder it would make for them.
    const make = async (title: string, testRun?: string): Promise<string> => {
      const made = await asS('task_create', { title, project: 'Acme', group_id: '', message: `Look at: ${title}`, cwd: '/no-such-folder/harbour', expect_reply: false }, testRun)
      const id = String(made.id ?? made.task?.id ?? '')
      expect(id, JSON.stringify(made)).not.toBe('')
      expect(JSON.stringify(made)).toContain('kept_for_mac')
      return id
    }
    const closed = await make('Check the harbour lights')
    const open = await make('Paint the harbour gate')
    await asS('task_complete', { id: closed, result: 'The lights are fine', not_done: ['The north lamp was not reached'] })
    const RUN = 'production:harbour walk'
    const tried = await make('Count the harbour gulls', RUN)
    await asS('task_complete', { id: tried, result: 'Nine gulls' }, RUN)
    expect(await onCompanion(tried)).toMatchObject({ phase: 'COMPLETE', plugin_only: '@test-run' })
    const refused = await gatewayCall(world.devbox, S, 'task_create', { title: 'Nobody made this', project: 'Acme', record_only: true }, 'harbour walk')
    expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false })
    expect(JSON.stringify(refused)).toContain('it is a test run')
    expect((await phone('/api/tasks')).text).not.toContain('Nobody made this')
    // The host refused it itself first and asked the companion then (its process manager's own away answer).
    const said = devboxLogs().map((f) => fs.readFileSync(f, 'utf8')).join('\n')
    const refusedAt = said.search(/gateway: answered offline.*task_complete/)
    expect(refusedAt).toBeGreaterThan(-1)
    expect(said.slice(refusedAt)).toContain('gateway: relaying to the backup leader')
    expect(await onCompanion(closed)).toMatchObject({ phase: 'COMPLETE', result_report: { via: 'complete', not_done: ['The north lamp was not reached'] } })
    const closedAt = (await onCompanion(closed))!.completed_at!

    await macReturns('asleep')
    await macHoldsDevboxAgain()
    // The control's start was tried: the run of the kept starts is over for both.
    await waitFor(() => macSaid(open, RAN).length > 0, 180_000, 'the Mac to run the start of the task left open')
    await waitFor(async () => (await onMac(closed))?.phase === 'COMPLETE', 60_000, 'the close on the Mac')
    await waitFor(async () => (await onMac(tried))?.phase === 'COMPLETE', 60_000, 'the test run\'s close on the Mac')
    await sleep(2 * T)

    const order = logOf(world.primary.daemonDir, [closed, tried, open]).filter((l) => /offline handover|asked starts|task-op|phase transition/.test(l)).join('\n')
    process.stdout.write(`companion-close-mac-away: the Mac's order\n${order}\n`)
    const row = await onMac(closed)
    expect(row, order).toMatchObject({
      phase: 'COMPLETE',
      result_report: { via: 'complete', result: 'The lights are fine', not_done: ['The north lamp was not reached'] },
    })
    // The close keeps the time it had on the companion, give or take the measured clock offset.
    expect(Math.abs(Date.parse(row!.completed_at!) - Date.parse(closedAt)), order).toBeLessThan(3_000)
    expect(await onMac(tried), order).toMatchObject({ phase: 'COMPLETE', plugin_only: '@test-run', result_report: { result: 'Nine gulls' } })
    for (const id of [closed, tried]) {
      expect(macSaid(id, RAN), order).toEqual([])
      expect((await api(world.primary, `/api/sessions/task/${id}`)).json.sessions ?? [], order).toEqual([])
    }
  }, 900_000)
})
