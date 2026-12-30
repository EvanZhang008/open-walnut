/**
 * How a Walnut program names itself to the server's request log (src/lib/caller-name.ts) and how the
 * log reads a request's caller (src/web/middleware/caller-log-fields.ts).
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  CALLER_HEADER, CALLER_KINDS, CALLER_OP_HEADER, CALLER_TASK_HEADER, _resetProcessCallerForTest,
  callerHeaders, callerValue, cliCallerFromEnv, parseCallerValue, setProcessCaller,
} from '../../src/lib/caller-name.js'
import { callerLogFields } from '../../src/web/middleware/caller-log-fields.js'
import { forwardRequestHeaders } from '../../src/web/v1-forward/policy.js'
import { opCallerHeaders } from '../../src/ops/op-caller-name.js'

afterEach(() => { _resetProcessCallerForTest() })

describe('caller name: the value', () => {
  it('reads back what it writes, detail made a short plain word', () => {
    expect(callerValue('hook', 'stop')).toBe('hook:stop')
    expect(callerValue('cli', 'mac load watchdog')).toBe('cli:mac-load-watchdog')
    expect(callerValue('plugin', '  ')).toBe('plugin')
    expect(parseCallerValue('hook:stop')).toEqual({ kind: 'hook', detail: 'stop' })
    expect(parseCallerValue(['mcp'])).toEqual({ kind: 'mcp' })
  })

  it('a kind it does not know is no name', () => {
    expect(parseCallerValue('person')).toBeUndefined()
    expect(parseCallerValue('')).toBeUndefined()
    expect(parseCallerValue(undefined)).toBeUndefined()
    // A detail that is not a plain word is dropped, the kind kept.
    expect(parseCallerValue('cli:a b c')).toEqual({ kind: 'cli' })
  })

  it('every kind is described', () => {
    for (const [kind, words] of Object.entries(CALLER_KINDS)) expect(words.length, kind).toBeGreaterThan(10)
  })
})

describe('caller name: the CLI from its environment', () => {
  it('a session\'s CLI names its task (its task directory\'s last segment)', () => {
    expect(cliCallerFromEnv({ WALNUT_SESSION_ID: 's1', WALNUT_TASK_DIR: '/x/tasks/mabcdefg-1234/' })).toEqual({ kind: 'cli', task: 'mabcdefg-1234' })
  })

  it('a check names itself by its token', () => {
    expect(cliCallerFromEnv({ WALNUT_CHECK_TOKEN: 'tok' })).toEqual({ kind: 'trigger-check' })
  })
})

describe('caller name: the headers', () => {
  it('a process that never named itself sends nothing, so the log reads it unnamed', () => {
    expect(callerHeaders()).toEqual({})
    expect(callerHeaders({ op: 'task_get' })).toEqual({})
  })

  it('the process name, its task and the op', () => {
    setProcessCaller('cli', { task: 'mabcdefg-1234' })
    expect(callerHeaders({ op: 'task_history' })).toEqual({ [CALLER_HEADER]: 'cli', [CALLER_OP_HEADER]: 'task_history', [CALLER_TASK_HEADER]: 'mabcdefg-1234' })
    expect(callerHeaders({ kind: 'hook', detail: 'compact' })[CALLER_HEADER]).toBe('hook:compact')
  })

  it('an op call: plugin, then hook, then the call\'s own name, then the surface, then the process', () => {
    setProcessCaller('server')
    expect(opCallerHeaders('task_get', {}, {}, 'mail')[CALLER_HEADER]).toBe('plugin:mail')
    expect(opCallerHeaders('open_items', { hook: 'stop' }, { forAgent: 'cli' })[CALLER_HEADER]).toBe('hook:stop')
    expect(opCallerHeaders('link_check', { hook_input: {} }, { forAgent: 'cli' })[CALLER_HEADER]).toBe('hook')
    expect(opCallerHeaders('task_get', {}, { callerName: 'trigger-check' })[CALLER_HEADER]).toBe('trigger-check')
    expect(opCallerHeaders('task_get', {}, { forAgent: 'mcp' })[CALLER_HEADER]).toBe('mcp')
    expect(opCallerHeaders('task_get', {}, {})).toEqual({ [CALLER_HEADER]: 'server', [CALLER_OP_HEADER]: 'task_get' })
    expect(opCallerHeaders('task_get', {}, { sender: 'load watchdog' })[CALLER_HEADER]).toBe('server:load-watchdog')
  })
})

describe('request log: who sent it', () => {
  const req = (headers: Record<string, string>, remoteAddress = '127.0.0.1') => ({ headers, socket: { remoteAddress } })

  it('a program\'s own word, with its op, session and task', () => {
    expect(callerLogFields(req({ [CALLER_HEADER]: 'cli', [CALLER_OP_HEADER]: 'task_history', 'x-walnut-caller-sid': 'sess-0001', [CALLER_TASK_HEADER]: 'mabcdefg-1234' })))
      .toEqual({ caller: 'cli', op: 'task_history', sid: 'sess-0001', task: 'mabcdefg-1234' })
    expect(callerLogFields(req({ [CALLER_HEADER]: 'hook:stop' })).caller).toBe('hook:stop')
  })

  it('an app by its own word or its agent string', () => {
    expect(callerLogFields(req({ 'x-walnut-client': 'web', 'sec-fetch-site': 'same-origin' }))).toEqual({ caller: 'web' })
    expect(callerLogFields(req({ 'user-agent': 'Walnut/41 CFNetwork/1568 Darwin/24' }, '192.0.2.4'))).toEqual({ caller: 'iphone', callerBy: 'agent' })
  })

  it("the phone app's extensions, which carry their own name", () => {
    expect(callerLogFields(req({ 'user-agent': 'WalnutShare/41 CFNetwork/1568 Darwin/24' }, '192.0.2.4'))).toEqual({ caller: 'iphone:Share', callerBy: 'agent' })
  })

  it('a browser page that named nothing', () => {
    expect(callerLogFields(req({ 'sec-fetch-site': 'same-origin', 'user-agent': 'Mozilla/5.0' }))).toEqual({ caller: 'browser' })
  })

  // 2026-12-27: about 24,300 reads a day from one task's script said their task and were logged unnamed.
  it('a script that says only its task, by its header or its agent string, reads as that task\'s', () => {
    const TASK = 'ab0031cd-1111-5111-a111-000000000031'
    expect(callerLogFields(req({ [CALLER_TASK_HEADER]: TASK, 'user-agent': 'Python-urllib/3.14' }))).toEqual({ caller: 'task-script', ua: 'Python-urllib/3.14', task: TASK })
    expect(callerLogFields(req({ 'user-agent': `walnut-task/${TASK} (thread count, read only)` }))).toEqual({ caller: 'task-script', ua: `walnut-task/${TASK} (thread count, read only)`, task: TASK })
    expect(callerLogFields(req({ 'user-agent': 'walnut-task/ab0031cd' })).task).toBe('ab0031cd')
    // Through the companion too, which drops the agent string.
    const crossed = { [CALLER_HEADER]: 'task-script', [CALLER_TASK_HEADER]: TASK }
    expect(forwardRequestHeaders({ [CALLER_TASK_HEADER]: TASK })).toEqual(crossed)
    expect(forwardRequestHeaders({ 'user-agent': `walnut-task/${TASK}` })).toEqual(crossed)
    expect(callerLogFields(req(crossed))).toEqual({ caller: 'task-script', task: TASK })
    // A name this version does not know (a newer Walnut elsewhere) is a program, not a script.
    expect(callerLogFields(req({ [CALLER_HEADER]: 'future-kind', [CALLER_TASK_HEADER]: TASK }))).toMatchObject({ caller: 'unnamed', task: TASK })
    // An empty task (curl drops the header, a script outside a session has no id) or a made-up one is no name.
    for (const ua of ['walnut-task/', 'walnut-task/a b', 'my-walnut-task/abcd']) expect(callerLogFields(req({ 'user-agent': ua, [CALLER_TASK_HEADER]: '' })).caller, ua).toBe('unnamed')
    // A program that names itself keeps its own name.
    expect(callerLogFields(req({ [CALLER_HEADER]: 'cli', [CALLER_TASK_HEADER]: TASK }))).toEqual({ caller: 'cli', task: TASK })
  })

  it('nothing named it: unnamed, with what traces it and never a header\'s value', () => {
    const f = callerLogFields(req({ 'user-agent': 'curl/8.7.1', 'x-walnut-op-call': '1', 'x-walnut-sender-key': 'secret-value-never-logged', authorization: 'Bearer nope' }))
    expect(f).toEqual({ caller: 'unnamed', ua: 'curl/8.7.1', from: '127.0.0.1', walnutHeaders: 'x-walnut-op-call,x-walnut-sender-key' })
    expect(JSON.stringify(f)).not.toContain('secret-value')
    expect(JSON.stringify(f)).not.toContain('nope')
    expect(callerLogFields({ headers: {} })).toEqual({ caller: 'unnamed', ua: '(none)', from: '(in process)' })
  })

  it('an MCP server or plugin call from before callers named themselves, by the header it sends', () => {
    expect(callerLogFields(req({ 'x-walnut-mcp-tool': 'task_get', 'x-walnut-caller-sid': 's-1' }))).toEqual({ caller: 'mcp', callerBy: 'header', op: 'task_get', sid: 's-1' })
    expect(callerLogFields(req({ 'x-walnut-plugin-id': 'mail' }))).toEqual({ caller: 'plugin:mail', callerBy: 'header' })
  })

  it("the companion's forward carries the name the request gave, whatever gave it", () => {
    expect(forwardRequestHeaders({ 'user-agent': 'WalnutShare/41 CFNetwork/1568 Darwin/24' })).toEqual({ [CALLER_HEADER]: 'iphone:Share' })
    expect(forwardRequestHeaders({ 'sec-fetch-site': 'same-origin' })).toEqual({ [CALLER_HEADER]: 'browser' })
    expect(forwardRequestHeaders({ 'x-walnut-client': 'web' })).toEqual({ 'x-walnut-client': 'web' })
    expect(forwardRequestHeaders({ [CALLER_HEADER]: 'browser-extension' })).toEqual({ [CALLER_HEADER]: 'browser-extension' })
    expect(forwardRequestHeaders({ 'user-agent': 'curl/8.7.1' })).toEqual({})
  })

  it('a forged or broken name reads as no name', () => {
    expect(callerLogFields(req({ [CALLER_HEADER]: 'person', 'user-agent': 'x' })).caller).toBe('unnamed')
    expect(callerLogFields(req({ [CALLER_HEADER]: 'cli', 'x-walnut-caller-sid': 'a b', [CALLER_OP_HEADER]: '../../etc' }))).toEqual({ caller: 'cli' })
  })

  it('a host\'s Walnut server that forwarded it', () => {
    expect(callerLogFields(req({ 'x-walnut-client': 'web', 'x-walnut-via': 'host-server' }))).toEqual({ caller: 'web', via: 'host-server' })
  })
})
