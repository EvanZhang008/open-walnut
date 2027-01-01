/**
 * Exercise the daemon's bridge permission entry point (daemon-standalone.ts) without booting it.
 * Only named functions are evaluated in a VM with no process, filesystem or network
 * access. FIFO writes, registry persistence and snapshot pushes are stubs.
 */
import { describe, it, expect, vi } from 'vitest'
import { quotedStrings } from '../helpers/source-literals.js'
import vm from 'node:vm'
import ts from 'typescript'
import { createLiveSettings } from '../../src/providers/live-settings-core.js'
import { missingNames } from '../helpers/extracted-free-names.js'
import { fail } from '../../src/providers/daemon-module-deps.js'
import { daemonRuntimeText } from '../helpers/daemon-runtime-text.js'

const SID = '11111111-2222-4333-8444-555555555555'
const OTHER_SID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const REQUEST = 'permission-1'
// The whole runtime: daemon-standalone.ts and its area modules (the bridge's own checks are daemon-cloud-bridge.ts).
const SRC = daemonRuntimeText()
type Command = Record<string, unknown>
type Reply = { id: number; ok: boolean; error?: string; errorKind?: string; [key: string]: unknown }
type Pending = { reqId: string; request: Record<string, unknown> }

function functionText(src: string, name: string): string {
  // A generic function (`admitCommand<T>(`) too.
  const start = src.search(new RegExp('(?:async )?function ' + name + '(?:<[^(]*>)?\\('))
  expect(start, name).toBeGreaterThan(-1)
  const end = src.indexOf('\n}', start)
  expect(end, name).toBeGreaterThan(start)
  return src.slice(start, end + 2)
}

function literals(src: string, name: string): string[] {
  const match = src.match(new RegExp(name + ' = (?:new Set\\()?\\[([\\s\\S]*?)\\]'))
  expect(match, name).not.toBeNull()
  return quotedStrings(match![1]!)
}

function pending(input: Record<string, unknown> = { command: 'read fixture.txt' }, tool = 'Bash', reqId = REQUEST): Pending {
  return { reqId, request: { subtype: 'can_use_tool', tool_name: tool, input } }
}

function buildDaemon(initial: Pending | null = pending(), owner = '') {
  const replies: Reply[] = []
  const sessions = new Map<string, { pendingCtrl: Pending | null }>([[SID, { pendingCtrl: initial }]])
  let available = true
  const writes = vi.fn(async (_sid: string, _line: string) => available ? 'ok' as const : 'failed' as const)
  const persistRegistry = vi.fn()
  const pushSnapshot = vi.fn()
  const unrelatedWrite = vi.fn(async () => { throw new Error('unexpected settings write') })
  const liveSettings = createLiveSettings({
    writeLine: unrelatedWrite,
    randomHex: () => 'abcd',
    now: () => 1,
    log: vi.fn(),
  })
  const work: Promise<unknown>[] = []
  const run = vi.fn((fn: () => unknown) => {
    const result = fn()
    work.push(Promise.resolve(result))
    return result
  })
  // The session of another engine this host runs (engine-direct.ts), when the test has one.
  const engines = { engineOf: vi.fn((_sid: string): { home: string; sid: string; runtimeId: string } | null => null), answer: vi.fn(async (_row: unknown, _cmd: Command) => ({ ok: true, status: 'resolved', requestId: REQUEST, allow: true })) }
  const injected = {
    engines,
    ENGINE_COMMANDS: new Set(literals(SRC, 'ENGINE_COMMANDS')),
    sessions,
    liveSettings,
    core: { handleSendRawCommand: async (sid: string, line: string) => ({ ok: (await writes(sid, line)) === 'ok' }) },
    writeSessionLine: writes,
    persistRegistry,
    pushSnapshot,
    logMsg: vi.fn(),
    safeSend: (ws: { send: (line: string) => void }, line: string) => ws.send(line),
    daemonCommands: { admit: (fn: () => unknown) => fn(), run },
    // demo.quiesce on a daemon that is no Demo's: it never fences.
    demoQuiesce: { fenced: false, allows: () => true, quiesce: async () => ({ ok: false, error: 'not a Demo', errorKind: 'demo_quiesce_refused' }) },
    BRIDGE_ALLOWED_COMMANDS: new Set(literals(SRC, 'BRIDGE_ALLOWED_COMMANDS')),
    BRIDGE_SESSION_COMMANDS: new Set(literals(SRC, 'BRIDGE_SESSION_COMMANDS')),
    BRIDGE_READ_COMMANDS: new Set(literals(SRC, 'BRIDGE_READ_COMMANDS')),
    FOLLOWER_ALLOWED_COMMANDS: new Set(literals(SRC, 'FOLLOWER_ALLOWED_COMMANDS')),
    LANE_ALLOWED_COMMANDS: new Set(literals(SRC, 'LANE_ALLOWED_COMMANDS')),
    // The per-Walnut pushes handleCommand notes (served-walnuts-core.ts); session.permission is none.
    SERVED_PUSHES: new Set(literals(SRC, 'SERVED_PUSHES')),
    followerReads: { settle: vi.fn(() => null) },
    followerScope: vi.fn(() => false),
    // The Walnut the session belongs to ('' = none recorded). The bridge gate reads the Walnut that
    // spawned it here last (sessionStartHomeOf, the served-dir owner rule of the restart fix), the
    // same owner in this run; a history read, the Walnut of that spawn (sessionReaderOf).
    sessionHomeOf: () => owner,
    sessionReaderOf: () => owner,
    sessionStartHomeOf: () => owner,
    // bridgeHearsSession re-reads the spawn journal on a miss; no journal here.
    journaledIds: () => new Set<string>(),
    forgetJournaledSids: () => {},
    // The served-Walnuts note handleCommand takes for a server socket's per-Walnut push.
    servedWalnuts: { note: vi.fn() },
    walnutScope: { askedHome: () => '' },
    // Every command names its Walnut by its first home here (walnut-scope-core.ts): a
    // session.permission names no home, so none is aliased in this run.
    adoptCommandHome: (_ws: unknown, cmd: unknown) => cmd,
    gatewayClientHomes: new WeakMap(),
    // host_exec runs: handleCommand asks whether an exec.read is a resumable run's; none here.
    hostExec: { resumableJob: () => false }, waitsForNews: () => false,
    // A shutdown's cut reads (cutReply, wasCut): none is cut in this run, so a cut here is a failure.
    wasCut: () => false,
    cutReply: () => { throw new Error('no read is cut in this run') },
    // The commands answered by function (commandAnswers): session.permission is a case of the dispatcher.
    commandAnswers: Object.create(null) as Record<string, unknown>,
    fail,
  }
  // The daemon parses a socket line in handleCommand and handles the frame in handleCommandFrame
  // (a client in this process hands the frame itself) after its gates (passCommandGates,
  // admitCommand); its replies are built by okFrame / errorFrame and go through sendFrame.
  const names = ['handleCommand', 'handleCommandFrame', 'passCommandGates', 'admitCommand', 'handlerThrew', 'answerFnOf', 'sendFrame', 'dispatchCommand', 'cmdSessionPermission', 'answerPermission', 'isJournalSid', 'sendOk', 'sendError', 'sendAnswer', 'answerFrame', 'okFrame', 'errorFrame', 'bridgeSpeaksFor', 'bridgeHomeOf', 'bridgeHearsSession', 'bridgeReadsSession', 'linkOwns', 'isServerClient']
  const code = names.map((name) => functionText(SRC, name)).join('\n')
  // Every module-level name the extracted functions read is handed in, whichever branch
  // reads it, judged against the vm context's own globals (no process, timers or Buffer).
  // dispatchCommand is the table of every command; this run drives only session.permission.
  const vmGlobals = vm.runInContext('globalThis', vm.createContext({})) as object
  const checked = names.filter((name) => name !== 'dispatchCommand').map((name) => functionText(SRC, name)).join('\n')
  expect(missingNames(checked, [...Object.keys(injected), ...names], vmGlobals), 'names the extracted functions read that this run lacks').toEqual([])
  const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const context = vm.createContext(injected, { codeGeneration: { strings: false, wasm: false } })
  const handle = vm.runInContext(js + '\nhandleCommand', context) as (ws: unknown, line: string) => void
  let nextId = 1
  const call = async (body: Command, origin: string | null = 'bridge', bridgeHome = ''): Promise<Reply> => {
    const id = nextId++
    const tag = origin ? { origin, ...(bridgeHome ? { bridgeHome } : {}) } : {}
    const socket = { send: (line: string) => replies.push(JSON.parse(line) as Reply), ...tag }
    const ws = { ...socket, data: tag }
    const at = work.length
    handle(ws, JSON.stringify({ id, cmd: 'session.permission', sid: SID, requestId: REQUEST, allow: true, ...body }))
    await Promise.all(work.slice(at))
    const reply = replies.find((r) => r.id === id)
    expect(reply, 'one command must reply').toBeDefined()
    expect(replies.filter((r) => r.id === id)).toHaveLength(1)
    expect(unrelatedWrite).not.toHaveBeenCalled()
    return reply!
  }
  return { call, engines, sessions, writes, persistRegistry, pushSnapshot, liveSettings, run, unavailable: () => { available = false }, available: () => { available = true } }
}

describe('bridge permission answer', () => {
  it('a named bridge link answers only its own Walnut\'s sessions', async () => {
    const mine = buildDaemon(pending(), '/fixture/walnut-a')
    expect(await mine.call({}, 'bridge', '/fixture/walnut-b')).toMatchObject({ ok: false, errorKind: 'not_owner' })
    expect(mine.writes).not.toHaveBeenCalled()
    expect(await mine.call({}, 'bridge', '/fixture/walnut-a')).toMatchObject({ ok: true, status: 'resolved' })
    // An older server's unnamed link keeps answering as before.
    const old = buildDaemon(pending(), '/fixture/walnut-a')
    expect(await old.call({})).toMatchObject({ ok: true, status: 'resolved' })
  })

  it('of a session of another engine goes to its worker, never as a line of Claude Code\'s', async () => {
    const h = buildDaemon()
    const row = { home: '/fixture/walnut-a', sid: SID, runtimeId: 'acp-fixture' }
    h.engines.engineOf.mockReturnValue(row)
    expect(await h.call({ optionId: 'allow-once' })).toMatchObject({ ok: true, status: 'resolved', allow: true })
    expect(h.engines.answer).toHaveBeenCalledExactlyOnceWith(row, expect.objectContaining({ requestId: REQUEST, allow: true, optionId: 'allow-once' }))
    expect(h.writes).not.toHaveBeenCalled()
    expect(await h.call({}, 'bridge', '/fixture/walnut-b')).toMatchObject({ ok: false, errorKind: 'refused' })
  })

  it('allows exactly the current daemon-owned tool input and clears the prompt', async () => {
    const input = { command: 'read fixture.txt', timeout: 2500 }
    const h = buildDaemon(pending(input))
    expect(await h.call({})).toMatchObject({ ok: true, status: 'resolved', requestId: REQUEST, allow: true })
    expect(h.run).toHaveBeenCalledOnce()
    expect(h.writes).toHaveBeenCalledOnce()
    expect(h.writes.mock.calls[0]![0]).toBe(SID)
    expect(JSON.parse(h.writes.mock.calls[0]![1])).toEqual({
      type: 'control_response',
      response: { subtype: 'success', request_id: REQUEST, response: { behavior: 'allow', updatedInput: input } },
    })
    expect(h.sessions.get(SID)!.pendingCtrl).toBeNull()
    expect(h.persistRegistry).toHaveBeenCalledOnce()
    expect(h.pushSnapshot).toHaveBeenCalledExactlyOnceWith(SID, false)
  })

  it.each([undefined, 'Please use a different file.'])('denies with the normal message (%s)', async (message) => {
    const h = buildDaemon()
    expect(await h.call({ allow: false, ...(message === undefined ? {} : { message }) }))
      .toMatchObject({ ok: true, status: 'resolved', requestId: REQUEST, allow: false })
    expect(JSON.parse(h.writes.mock.calls[0]![1]).response.response)
      .toEqual({ behavior: 'deny', message: message ?? 'User denied permission' })
    expect(h.sessions.get(SID)!.pendingCtrl).toBeNull()
  })

  it('uses AskUserQuestion answers without replacing questions or other tool input', async () => {
    const question = 'Choose a region\nSecond line'
    const input = { questions: [{ question, options: [{ label: 'North' }, { label: 'South' }] }], metadata: { fixture: true } }
    const unicode = String.fromCodePoint(0x43, 0x61, 0x66, 0xe9, 0x20, 0x6e2c, 0x8a66)
    const answers = { [question]: 'North', 'Extra note': unicode + ' ' + 'a'.repeat(8192) }
    const h = buildDaemon(pending(input, 'AskUserQuestion'))
    expect(await h.call({ answers })).toMatchObject({ ok: true, allow: true })
    expect(JSON.parse(h.writes.mock.calls[0]![1]).response.response)
      .toEqual({ behavior: 'allow', updatedInput: { ...input, answers } })
    expect(input).not.toHaveProperty('answers')
  })

  it('ignores raw lines, control requests and general updatedInput fields', async () => {
    const input = { command: 'read fixture.txt' }
    const h = buildDaemon(pending(input))
    expect(await h.call({
      line: '{"type":"control_request"}', raw: 'untrusted input',
      control_request: { subtype: 'interrupt' }, updatedInput: { command: 'replace fixture.txt' },
    })).toMatchObject({ ok: true, allow: true })
    expect(h.writes).toHaveBeenCalledOnce()
    expect(JSON.parse(h.writes.mock.calls[0]![1]).response.response.updatedInput).toEqual(input)
  })

  it.each([
    ['another request', pending(), { requestId: 'permission-other' }],
    ['no pending request', null, {}],
    ['another control subtype', { reqId: REQUEST, request: { subtype: 'set_permission_mode' } }, {}],
    ['missing session', pending(), { sid: OTHER_SID }],
  ] as const)('refuses %s without any write or prompt change', async (_label, prompt, body) => {
    const h = buildDaemon(prompt)
    expect(await h.call(body)).toMatchObject({ ok: false, errorKind: 'not_found' })
    expect(h.writes).not.toHaveBeenCalled()
    expect(h.persistRegistry).not.toHaveBeenCalled()
    expect(h.pushSnapshot).not.toHaveBeenCalled()
    expect(h.sessions.get(SID)!.pendingCtrl).toBe(prompt)
  })

  it.each([true, false])('retries a resolved answer idempotently and keeps its original decision (%s)', async (allow) => {
    const h = buildDaemon()
    expect(await h.call({ allow })).toMatchObject({ ok: true, allow })
    expect(await h.call({ allow })).toMatchObject({ ok: true, status: 'resolved', requestId: REQUEST, allow })
    expect(await h.call({ allow: !allow })).toMatchObject({ ok: true, allow })
    expect(h.writes).toHaveBeenCalledOnce()
    expect(h.persistRegistry).toHaveBeenCalledOnce()
    expect(h.pushSnapshot).toHaveBeenCalledOnce()
    h.sessions.set(OTHER_SID, { pendingCtrl: null })
    expect(await h.call({ sid: OTHER_SID, allow })).toMatchObject({ ok: false, errorKind: 'not_found' })
    expect(h.writes).toHaveBeenCalledOnce()
  })

  it('does not clear a newer prompt when an old answered request is retried', async () => {
    const h = buildDaemon()
    await h.call({})
    const next = pending({ command: 'read next.txt' }, 'Bash', 'permission-2')
    h.sessions.get(SID)!.pendingCtrl = next
    expect(await h.call({})).toMatchObject({ ok: true, allow: true })
    expect(h.sessions.get(SID)!.pendingCtrl).toBe(next)
    expect(h.writes).toHaveBeenCalledOnce()
    expect(await h.call({ requestId: next.reqId, allow: false })).toMatchObject({ ok: true, allow: false })
    expect(h.writes).toHaveBeenCalledTimes(2)
    expect(h.sessions.get(SID)!.pendingCtrl).toBeNull()
  })

  it('does not clear a prompt that arrives while the previous answer is being written', async () => {
    const h = buildDaemon()
    let release!: (value: 'ok') => void
    const waiting = new Promise<'ok'>((resolve) => { release = resolve })
    h.writes.mockImplementationOnce(() => waiting)
    const reply = h.call({})
    const next = pending({ command: 'read next.txt' }, 'Bash', 'permission-2')
    h.sessions.get(SID)!.pendingCtrl = next
    release('ok')
    expect(await reply).toMatchObject({ ok: true, status: 'resolved', requestId: REQUEST })
    expect(h.sessions.get(SID)!.pendingCtrl).toBe(next)
    expect(h.persistRegistry).not.toHaveBeenCalled()
    expect(h.pushSnapshot).not.toHaveBeenCalled()
    expect(await h.call({})).toMatchObject({ ok: true, allow: true })
    expect(h.writes).toHaveBeenCalledOnce()
  })

  it('rejects malformed retries even when the request was answered before', async () => {
    const h = buildDaemon()
    await h.call({})
    expect(await h.call({ allow: 'true' })).toMatchObject({ ok: false, errorKind: 'bad_request' })
    expect(await h.call({ answers: { question: 1 } })).toMatchObject({ ok: false, errorKind: 'bad_request' })
    expect(h.writes).toHaveBeenCalledOnce()
  })

  it('keeps a prompt after a failed FIFO write and resolves it when retried', async () => {
    const prompt = pending()
    const h = buildDaemon(prompt)
    h.unavailable()
    expect(await h.call({})).toMatchObject({ ok: false, errorKind: 'not_live' })
    expect(h.sessions.get(SID)!.pendingCtrl).toBe(prompt)
    expect(h.persistRegistry).not.toHaveBeenCalled()
    expect(h.pushSnapshot).not.toHaveBeenCalled()
    h.available()
    expect(await h.call({})).toMatchObject({ ok: true, status: 'resolved' })
    expect(h.writes).toHaveBeenCalledTimes(2)
    expect(h.persistRegistry).toHaveBeenCalledOnce()
    expect(h.sessions.get(SID)!.pendingCtrl).toBeNull()
    expect(await h.call({})).toMatchObject({ ok: true })
    expect(h.writes).toHaveBeenCalledTimes(2)
  })

  it.each(['trusted', 'follower', 'lane'])('refuses a non-bridge %s socket', async (origin) => {
    const prompt = pending()
    const h = buildDaemon(prompt)
    const reply = await h.call({}, origin === 'trusted' ? null : origin)
    expect(reply).toMatchObject({ ok: false, errorKind: origin === 'trusted' ? 'refused' : `${origin}_refused` })
    expect(h.writes).not.toHaveBeenCalled()
    expect(h.sessions.get(SID)!.pendingCtrl).toBe(prompt)
  })

  it.each([
    ['empty sid', { sid: '' }], ['traversal sid', { sid: '../session' }],
    ['absolute sid', { sid: '/session' }], ['backslash sid', { sid: 'session\\other' }],
    ['oversized sid', { sid: 'a'.repeat(129) }], ['non-string sid', { sid: 1 }],
    ['null sid', { sid: null }], ['newline sid', { sid: 'session\nother' }],
    ['empty request', { requestId: '' }], ['non-string request', { requestId: 1 }],
    ['missing request', { requestId: undefined }], ['non-boolean allow', { allow: 'true' }],
    ['missing allow', { allow: undefined }], ['null message', { message: null }],
    ['object message', { message: {} }], ['null answers', { answers: null }],
    ['array answers', { answers: [] }], ['numeric answer', { answers: { question: 1 } }],
  ] as const)('rejects malformed %s without writing', async (_label, body) => {
    const prompt = pending()
    const h = buildDaemon(prompt)
    expect(await h.call(body)).toMatchObject({ ok: false, errorKind: 'bad_request' })
    expect(h.writes).not.toHaveBeenCalled()
    expect(h.persistRegistry).not.toHaveBeenCalled()
    expect(h.pushSnapshot).not.toHaveBeenCalled()
    expect(h.sessions.get(SID)!.pendingCtrl).toBe(prompt)
  })

  it('does not let an arbitrary raw command reach dispatch over the bridge', async () => {
    const h = buildDaemon()
    for (const cmd of ['sendRaw', 'start', 'stop']) {
      expect(await h.call({ cmd, line: 'untrusted input' })).toMatchObject({ ok: false })
    }
    expect(h.run).not.toHaveBeenCalled()
    expect(h.writes).not.toHaveBeenCalled()
  })
})

describe('bridge permission command list', () => {
  it('adds one narrow bridge command and capability', () => {
    const allowed = literals(SRC, 'BRIDGE_ALLOWED_COMMANDS')
    expect(allowed.filter((c) => c === 'session.permission')).toHaveLength(1)
    expect(allowed.filter((c) => c === 'bridgeResume')).toHaveLength(1)
    for (const cmd of ['sendRaw', 'start', 'stop']) expect(allowed).not.toContain(cmd)
    expect(literals(SRC, 'BRIDGE_CAPABILITIES')).toEqual([
      'bridge-stream-v1', 'send-dedupe-v1', 'send-lost-line-v1', 'session-permission-v1', 'feature-relay-v1', 'stt-preview-v1', 'thread-box-v1', 'leader-control-v2', 'leader-waiting-v1',
    ])
    const permission = functionText(SRC, 'cmdSessionPermission')
    expect(permission).toContain("'session.permission: the cloud bridge only'")
    expect(permission).toContain('if (!isJournalSid(cmd.sid))')
    expect(permission).toContain(
      "answerPermission(cmd.sid, { requestId: cmd.requestId, allow: cmd.allow, message: cmd.message, answers: cmd.answers, optionId: cmd.optionId }, 'session.permission')",
    )
    expect(permission).not.toMatch(/cmd\.(line|raw|updatedInput|control_request)/)
    expect(functionText(SRC, 'dispatchCommand')).toMatch(/case 'session\.permission': return daemonCommands\.run\(/)
    expect(literals(SRC, 'FOLLOWER_ALLOWED_COMMANDS')).not.toContain('session.permission')
    expect(literals(SRC, 'LANE_ALLOWED_COMMANDS')).not.toContain('session.permission')
  })

  it('keeps the capability hide gate in the bridge advertisement', () => {
    expect(SRC).toMatch(/BRIDGE_CAPABILITIES = \[[^\n]+\]\.filter\(\(c\) => !BRIDGE_HIDDEN_CAPS\.includes\(c\)\)/)
  })
})
