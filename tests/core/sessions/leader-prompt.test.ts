/**
 * A host's own service asks the leader for the current prompt of a session it runs (src/core/sessions/leader-prompt.ts;
 * 2026-12-22: a task on a dev host that became a Pure leader while it ran kept the worker's prompt and hooks for life).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionRecord, Task } from '../../../src/core/types.js'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-leader-prompt'))

import { _resetPureLeaderForTesting, setPureLeaderSwitch } from '../../../src/core/org/pure-leader-switch.js'
import fs from 'node:fs'
import path from 'node:path'
import { setHostLeaderClient } from '../../../src/replica/backend-leader-client.js'
import { NO_PROMPT_MOVE, askLeaderPrompt, askOverLink, hooksOfOtherRole, LEADER_PROMPT_WAIT_MS } from '../../../src/core/sessions/leader-prompt.js'
import { log } from '../../../src/logging/index.js'
import { defaultInstructions } from '../../../src/core/sessions/session-context.js'
import { promptDebtBytes, MIN_REFRESH_DEBT_BYTES } from '../../../src/core/sessions/prompt-refresh.js'

const LEADER = { id: 'pl-1', title: 'Fleet cost review', project: 'Orchard', phase: 'IN_PROGRESS', pure_leader: true } as unknown as Task
const WORKER = { ...LEADER, pure_leader: undefined } as unknown as Task
const rec = (prompt: string) => ({ claudeSessionId: 'sid-1', taskId: 'pl-1', appliedAppendSystemPrompt: prompt } as SessionRecord)

beforeEach(() => setPureLeaderSwitch(true))
afterEach(() => { _resetPureLeaderForTesting(); vi.useRealTimers() })

describe('a process of another role', () => {
  it('is one started as a worker whose task leads now, and the other way round', () => {
    const asWorker = rec(defaultInstructions(WORKER as never)), asLeader = rec(defaultInstructions(LEADER as never))
    expect(hooksOfOtherRole(asWorker, LEADER)).toBe(true)
    expect(hooksOfOtherRole(asLeader, WORKER)).toBe(true)
    expect(hooksOfOtherRole(asLeader, LEADER)).toBe(false)
    expect(hooksOfOtherRole(asWorker, WORKER)).toBe(false)
    expect(hooksOfOtherRole({ ...asWorker, profile: { slim: true } } as never, LEADER)).toBe(false)
  })

  it('is behind by more than the size that moves a session on its own', () => {
    expect(promptDebtBytes(rec(defaultInstructions(WORKER as never)), LEADER as never)).toBeGreaterThan(MIN_REFRESH_DEBT_BYTES)
  })
})

describe('asking the leader', () => {
  const api = (status: number, body: unknown) => async () => ({ status, body })
  const ask = (a: Parameters<typeof askLeaderPrompt>[0], answers = true) => askLeaderPrompt(a, rec('stored'), undefined, { answers: () => answers })

  it('takes its answer', async () => {
    expect(await ask(api(200, { fresh: 'new', debtBytes: 10, otherRole: true }))).toEqual({ fresh: 'new', debtBytes: 10, otherRole: true })
    expect(await ask(api(200, { fresh: null, debtBytes: 0, otherRole: false }))).toEqual(NO_PROMPT_MOVE)
  })

  it('reads a leader older than the route as nothing to move to, and a refusal or an odd answer as not known yet', async () => {
    expect(await ask(api(404, { error: 'not found' }))).toEqual(NO_PROMPT_MOVE)
    expect(await ask(api(503, { error: { code: 'needs_leader' } }))).toBeNull()
    expect(await ask(api(200, 'x'))).toBeNull()
  })

  it('says it in the log each time the leader gave none, and nothing when it is only older or away', async () => {
    const said = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    await ask(api(500, null)); await ask(api(400, {}))
    expect(said.mock.calls.map((c) => (c[1] as { why: unknown }).why)).toEqual([500, 400])
    await ask(api(404, {})); await ask(api(200, {}), false)
    expect(said).toHaveBeenCalledTimes(2)
    said.mockRestore()
  })

  it('never asks while the leader is away, and never holds a resume on a slow one', async () => {
    const request = vi.fn()
    expect(await ask(request, false)).toBeNull()
    expect(request).not.toHaveBeenCalled()
    vi.useFakeTimers()
    const slow = ask(() => new Promise<never>(() => {}))
    await vi.advanceTimersByTimeAsync(LEADER_PROMPT_WAIT_MS)
    expect(await slow).toBeNull()
  })

  it('goes over the link to the leader, never to this server\'s own API, which forwards nothing (2026-12-23: 101 asks, 101 times 503)', async () => {
    setHostLeaderClient(null)
    expect(await askOverLink({ sessionId: 'sid-1', prompt: 'p' })).toBeNull()
    const sent: unknown[] = []
    setHostLeaderClient({ call: async (route, body) => { sent.push([route, body]); return { status: 200, json: { fresh: null } } } })
    expect(await askOverLink({ sessionId: 'sid-1', prompt: 'p' })).toEqual({ status: 200, body: { fresh: null } })
    expect(sent).toEqual([['host/current-prompt', { sessionId: 'sid-1', prompt: 'p' }]])
    setHostLeaderClient(null)
    // The write port alone may call this server's own API: its rows are kept there while the leader is away.
    const dir = path.resolve(__dirname, '../../../src')
    const users = (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && /\bselfOwnApi\b/.test(fs.readFileSync(path.join(dir, f), 'utf8')))
    expect(users.sort()).toEqual(['core/session-channel/host-boot.ts', 'core/session-channel/host-port.ts'])
  })

  it('the server wires the link\'s client on every host, with the door\'s own purpose, and opens the door before it dials a host', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../../src/web/server.ts'), 'utf8')
    expect(src).toMatch(/setHostLeaderClient\(createBackendLeaderClient\(\{\s*open: \(\) => front\.link\.openStream\('primary', PLUGIN_BACKEND_PURPOSE\)/)
    expect(src.indexOf('setHostLeaderClient(')).toBeLessThan(src.indexOf("if (hasCapability('host-local-calls')) {"))
    expect(src.indexOf('installHostPromptAsk()')).toBeGreaterThan(0)
    expect(src.indexOf('installHostPromptAsk()')).toBeLessThan(src.indexOf('hostWarmup.start()'))
  })

  it('has nothing to ask for a session with no prompt, no task, or a lane', async () => {
    for (const r of [rec(''), { ...rec('p'), taskId: undefined }, { ...rec('p'), lane: 'x' }]) {
      expect(await askLeaderPrompt(async () => null, r as never, undefined, { answers: () => true })).toEqual({ ...NO_PROMPT_MOVE, open: true })
    }
  })
})
