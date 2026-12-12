/**
 * E2E: a write with an op id that a restart by handover cuts in the middle is never run twice. Two
 * real Walnut server processes on one free port and one temp home (tests/helpers/handover-servers.ts),
 * the new one started beside the old one as the service launcher starts it (WALNUT_HANDOVER_FROM).
 *
 * The old server takes `POST /api/tasks` with an op id and makes the task, but its answer is held
 * (a test server's WALNUT_TEST_HOLD_ANSWERS, op-id.ts holdAnswerForTest) past the stop's 1 s settle:
 * the write is still running when the handover stops it, so the old server sends no `released`, exits
 * and cuts the client's connection. On its way out it marks the op id cut (ledger.ts markOpsCutOnExit).
 * Pass: the client's resend with the same op id, to the new server, is refused 409 op_cut_by_restart
 * (and again on a second resend), exactly one task with that title exists, and a write that finished
 * before the handover is answered its first answer, also once.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { makeMachine } from '../../scripts/leader-switch/world.js'
import { freePort, ready, request, startSrv, stopSrv, type Srv } from '../helpers/handover-servers.js'

const roots: string[] = []
const servers: Srv[] = []
afterAll(async () => {
  await Promise.all(servers.map((s) => stopSrv(s)))
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true })
})

/** A short root: the door is a unix socket under the home (104 bytes on macOS). */
function world(port: number) {
  const root = fs.mkdtempSync(path.join('/tmp', 'ho-cut-'))
  roots.push(root)
  const m = makeMachine(root, 'm', port)
  fs.mkdirSync(m.home, { recursive: true })
  fs.writeFileSync(path.join(m.home, 'config.yaml'), 'experimental:\n  restart_handover: true\n')
  return m
}

function run(m: ReturnType<typeof world>, label: string, env: Record<string, string> = {}): Srv {
  const s = startSrv(m, label, env)
  servers.push(s)
  return s
}

/** How many tasks in the list carry this exact title. */
async function tasksTitled(port: number, title: string): Promise<number> {
  const list = await request(port, { path: '/api/tasks' })
  expect(list.status).toBe(200)
  const body = JSON.parse(list.body) as { tasks?: Array<{ title?: string }> } | Array<{ title?: string }>
  const tasks = Array.isArray(body) ? body : body.tasks ?? []
  return tasks.filter((t) => t.title === title).length
}

describe('a write a restart cut in the middle, real servers', () => {
  it('held past the old server\'s settle, resent with the same op id to the new server: refused 409 op_cut_by_restart, exactly one task', async () => {
    const port = await freePort()
    const m = world(port)
    const a = run(m, 'a', { WALNUT_TEST_HOLD_ANSWERS: '1' })
    expect(await ready(a), a.text().slice(-3000)).toBe(true)

    // A write that finishes before the handover.
    const doneTitle = `finished before the handover ${Date.now()}`
    const done = await request(port, { method: 'POST', path: '/api/tasks', body: { title: doneTitle }, opId: 'op-e2e-finished' })
    expect(done.status, done.body).toBeLessThan(300)

    // The write the handover cuts: the task is made, its answer held for 25 s.
    const title = `cut by the handover ${Date.now()}`
    const send = () => request(port, { method: 'POST', path: '/api/tasks', body: { title }, opId: 'op-e2e-cut' })
    const held = request(port, { method: 'POST', path: '/api/tasks', body: { title }, opId: 'op-e2e-cut', headers: { 'x-walnut-test-hold-answer-ms': '25000' } })
      .then((r) => ({ status: r.status, error: undefined as string | undefined }), (e: NodeJS.ErrnoException) => ({ status: undefined as number | undefined, error: e.code ?? e.message }))
    let made = false
    const until = Date.now() + 30_000
    while (!made && Date.now() < until) {
      made = (await tasksTitled(port, title)) === 1
      if (!made) await new Promise((r) => setTimeout(r, 100))
    }
    expect(made, a.text().slice(-3000)).toBe(true)

    // The restart by handover, while that write still runs.
    const b = run(m, 'b', { WALNUT_HANDOVER_FROM: String(a.pid) })
    expect(await ready(b), `${b.text().slice(-2000)}\n--- old ---\n${a.text().slice(-2000)}`).toBe(true)
    const aExit = await Promise.race([a.exit, new Promise<null>((r) => setTimeout(() => r(null), 15_000))])
    expect(aExit).not.toBeNull()
    // The old one said no released: a write with an op id still ran past its settle.
    expect(a.text()).toMatch(/a write with an op id still runs; no released/)
    // Its client never got the answer: the connection was cut.
    const first = await held
    expect(first.status, JSON.stringify(first)).toBeUndefined()

    // The client's resend with the same op id (web/src/api/client.ts asks once more after a reset).
    for (let i = 0; i < 2; i++) {
      const again = await send()
      expect(again.status, again.body).toBe(409)
      expect(again.replayed).toBe(true)
      expect((JSON.parse(again.body) as { error: { code: string } }).error.code).toBe('op_cut_by_restart')
    }
    expect(await tasksTitled(port, title)).toBe(1)

    // The write that finished before: answered its first answer, never run again.
    const doneAgain = await request(port, { method: 'POST', path: '/api/tasks', body: { title: doneTitle }, opId: 'op-e2e-finished' })
    expect(doneAgain.status).toBe(done.status)
    expect(doneAgain.replayed).toBe(true)
    expect(doneAgain.body).toBe(done.body)
    expect(await tasksTitled(port, doneTitle)).toBe(1)
    await stopSrv(b)
  }, 300_000)
})
