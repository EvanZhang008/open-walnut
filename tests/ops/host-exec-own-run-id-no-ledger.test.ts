/**
 * A host_exec under its own job_id sends its write with no op id: the applied-ops ledger keeps no
 * body over 64 KB (src/web/middleware/op-id.ts) while a run's output is up to 256 KB, so a resend
 * under the same call id would be answered {ok, duplicate} with no job id, exit code or output.
 * The route answers a repeated job_id with the run itself. Any other write keeps its op id.
 *
 * MACHINE SAFETY: a stand-in HTTP server on loopback; nothing runs anywhere.
 */
import { afterEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import type net from 'node:net'
import '../../src/ops/index.js'
import { executeOp } from '../../src/ops/executor.js'
import { newCallId } from '../../src/lib/op-call-id.js'
import { opCallOf } from '../../src/ops/op-calls.js'

let server: http.Server | null = null
afterEach(() => { server?.close(); server = null })

/** The op ids the stand-in saw, and what the server kept of the call (op_result's record). */
async function runOf(name: string, args: Record<string, unknown>): Promise<{ seen: Array<string | undefined>; record: ReturnType<typeof opCallOf> }> {
  const seen: Array<string | undefined> = []
  server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      seen.push(req.headers['x-walnut-op-id'] as string | undefined)
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ host: 'h', jobId: 'hx-abcd', running: false, exitCode: 0, output: '' }))
    })
  })
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
  process.env.OPEN_WALNUT_API_URL = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
  delete process.env.WALNUT_AGENT_SOCKET
  delete process.env.WALNUT_SESSION_ID
  const callId = newCallId()
  const out = await executeOp(name, args, { origin: 'local', callId } as never)
  // The stand-in answered, so the call reached it: one request.
  expect(seen, JSON.stringify(out)).toHaveLength(1)
  return { seen, record: opCallOf(callId) }
}
const opIdsOf = async (name: string, args: Record<string, unknown>) => (await runOf(name, args)).seen

describe('the op id of a host_exec write', () => {
  it('none when the caller chose the run\'s id: the route answers a repeated id with the run', async () => {
    expect(await opIdsOf('host_exec', { host: 'h', command: 'true', job_id: 'hx-abcd' })).toEqual([undefined])
  })
  it('one when the id is the server\'s to pick, so the ledger still answers a retry', async () => {
    const [id] = await opIdsOf('host_exec', { host: 'h', command: 'true' })
    expect(id).toMatch(/^oc-[A-Za-z0-9]+-/)
  })
  it('one for a host_copy, whatever its copy_id', async () => {
    const [id] = await opIdsOf('host_copy', { from: '/x', to: '/y', from_host: 'a', to_host: 'b', copy_id: 'hc-abcd' })
    expect(id).toMatch(/^oc-[A-Za-z0-9]+-/)
  })
})

describe('what the server keeps of a host_exec call under its own job_id (op_result)', () => {
  it('no op id is recorded for a write that sent none, and the job id is named', async () => {
    const { record } = await runOf('host_exec', { host: 'h', command: 'true', job_id: 'hx-abcd' })
    expect(record?.sentWrites).toEqual([])
    expect(record?.runId).toBe('hx-abcd')
  })
  it('any other write records its op id and no run id', async () => {
    const { record } = await runOf('host_exec', { host: 'h', command: 'true' })
    expect(record?.sentWrites).toHaveLength(1)
    expect(record?.runId).toBeUndefined()
  })
})
