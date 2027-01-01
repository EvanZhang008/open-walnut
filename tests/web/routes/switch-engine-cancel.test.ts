/**
 * DELETE /api/v1/tasks/:id/switch-engine: what a page, an agent and anyone else may ask of a cancel
 * (src/web/routes/engine-switch-v1.ts). What the cancel then does: tests/core/sessions/engine-switch.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const asked: Array<Record<string, unknown>> = []
const sent: unknown[] = []
let onAsk: () => void = () => {}
let asker = 'human'
const BACK = { messageIds: ['qm-1'], messages: ['Water the ferns.'], asSent: [null] }
vi.mock('../../../src/core/sessions/engine-switch.js', () => ({
  cancelPendingSwitch: async (taskId: string, opts: Record<string, unknown>) => { asked.push({ taskId, ...opts }); onAsk(); return { cancelled: true, ...(opts.toBox ? { back: BACK } : {}) } },
  sendInstead: async (taskId: string, back: unknown) => { sent.push([taskId, back]) },
}))
vi.mock('../../../src/web/routes/session-extras-v1.js', () => ({ rowCallerOf: async () => ({ by: asker, door: 'api' }) }))

const { engineSwitchV1Router } = await import('../../../src/web/routes/engine-switch-v1.js')

/** The route as Express calls it, with a response that can be gone. */
async function del(query: Record<string, string>, headers: Record<string, string> = {}): Promise<{ status: number; body: unknown; destroyed: boolean }> {
  const layer = (engineSwitchV1Router as never as { stack: Array<{ route?: { methods: Record<string, boolean>; stack: Array<{ handle: (...a: unknown[]) => Promise<void> }> } }> }).stack.find((l) => l.route?.methods.delete)!
  const req = { params: { id: 't-1' }, query, headers, body: {}, get: (n: string) => headers[n.toLowerCase()], header: (n: string) => headers[n.toLowerCase()] }
  const res = { statusCode: 200, body: undefined as unknown, destroyed: false, headersSent: false, locals: {}, status(n: number) { this.statusCode = n; return this }, json(b: unknown) { this.body = b; return this }, end() { return this }, setHeader() { return this } }
  onAsk = () => { if (query.gone) res.destroyed = true }
  await layer.route!.stack[0].handle(req, res, (err: unknown) => { throw err })
  return { status: res.statusCode, body: res.body, destroyed: res.destroyed }
}

beforeEach(() => { asked.length = 0; sent.length = 0; asker = 'human' })

describe('calling off a switch', () => {
  it('a page with its box open gets what waited, for the one it names', async () => {
    expect((await del({ to_box: '1', only: 'ep-1' })).body).toEqual({ cancelled: true, back: BACK })
    expect(asked).toEqual([{ taskId: 't-1', deliver: false, callerSid: undefined, only: 'ep-1', toBox: { by: 'human', door: 'api' } }])
    expect(sent).toEqual([])
  })

  it('a page that went away before it had them: they go to the session', async () => {
    await del({ to_box: '1', gone: '1' })
    expect(sent).toEqual([['t-1', BACK]])
  })

  it('a session or a script that asks for it is handed nothing: the words stay with the task', async () => {
    asker = 'agent (a local process)'
    expect((await del({ to_box: '1' })).body).toEqual({ cancelled: true })
    expect(asked[0]).not.toHaveProperty('toBox')
  })

  it('without it, as from the phone, nothing is asked back', async () => {
    await del({})
    await del({ deliver: '1' })
    expect(asked).toEqual([{ taskId: 't-1', deliver: false, callerSid: undefined }, { taskId: 't-1', deliver: true, callerSid: undefined }])
  })
})
