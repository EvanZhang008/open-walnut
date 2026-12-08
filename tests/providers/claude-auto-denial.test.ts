import { describe, it, expect, vi, afterEach } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants())
import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { bus } from '../../src/core/event-bus.js'

describe('Auto permission refusals survive a reload', () => {
  afterEach(() => bus.clear())
  it('shows an actual classifier refusal immediately, without treating ordinary tool errors as refusals', async () => {
    const sid = 'auto-live-denial-session'
    await createSessionRecord(sid, 'auto-task', 'Test', '/work/repo', { mode: 'auto' })
    const session = new ClaudeCodeSession('auto-task', 'Test')
    const internal = session as unknown as { claudeSessionId: string; _mode: string; handleStreamLine: (line: string) => void }
    internal.claudeSessionId = sid; internal._mode = 'auto'
    const feed = (content: string) => internal.handleStreamLine(JSON.stringify({ type: 'user', session_id: sid,
      message: { content: [{ type: 'tool_result', tool_use_id: 'call-1', content, is_error: true }] } }))
    feed('Command exited with code 1')
    feed('User denied permission')
    expect((await getSessionByClaudeId(sid))?.autoPermissionDenial).toBeUndefined()
    feed('Permission for this action was denied by the dangerous action safety classifier.')
    await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.autoPermissionDenial?.tools).toEqual(['a tool call']))
    session.detach()
  })
  it('does not blame generic denials on Auto, persists classifier evidence, then clears on a clean turn', async () => {
    const sid = 'auto-denial-session'
    await createSessionRecord(sid, 'auto-clear-task', 'Test', '/work/repo', { mode: 'auto' })
    const session = new ClaudeCodeSession('auto-clear-task', 'Test')
    const internal = session as unknown as { claudeSessionId: string; _mode: string; _isReplayedByOffset: () => boolean; handleStreamLine: (line: string) => void }
    internal.claudeSessionId = sid
    internal._mode = 'auto'
    internal._isReplayedByOffset = () => false
    const result = (denials: string[]) => internal.handleStreamLine(JSON.stringify({
      type: 'result', session_id: sid, subtype: 'success', result: 'Done', is_error: false,
      permission_denials: denials.map(tool_name => ({ tool_name, tool_use_id: tool_name, tool_input: {} })),
    }))
    result(['Bash'])
    expect((await getSessionByClaudeId(sid))?.autoPermissionDenial).toBeUndefined()
    internal.handleStreamLine(JSON.stringify({ type: 'user', session_id: sid, message: { content: [{ type: 'tool_result', tool_use_id: 'd1', content: 'This action was blocked by the dangerous action safety classifier.', is_error: true }] } }))
    await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.autoPermissionDenial?.tools).toEqual(['a tool call']))
    result([])
    await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.autoPermissionDenial).toBeNull())
    session.detach()
  })
})

// Claude Code 2.1.339+ says on the refusal itself when auto mode's check could not run, and reports
// each call it refused without asking as a permission_denied system line naming who decided.
describe('Auto refusals Claude Code reports with their reason (2.1.339+)', () => {
  afterEach(() => bus.clear())
  const open = async (sid: string, mode = 'auto') => {
    await createSessionRecord(sid, `${sid}-task`, 'Test', '/work/repo', { mode: mode as 'auto' })
    const session = new ClaudeCodeSession(`${sid}-task`, 'Test')
    const internal = session as unknown as { claudeSessionId: string; _mode: string; _turnSeq: number; _isReplayedByOffset: () => boolean; handleStreamLine: (line: string) => void }
    internal.claudeSessionId = sid; internal._mode = mode; internal._isReplayedByOffset = () => false
    const denied = (tool_name: string, decision_reason_type: string) => internal.handleStreamLine(JSON.stringify({
      type: 'system', subtype: 'permission_denied', session_id: sid, tool_name, tool_use_id: `${tool_name}-1`, decision_reason_type, message: 'refused', uuid: 'u1' }))
    const result = (denials: Array<{ tool_name: string; auto_mode_unchecked?: string }>) => internal.handleStreamLine(JSON.stringify({
      type: 'result', session_id: sid, subtype: 'success', result: 'Done', is_error: false,
      permission_denials: denials.map(d => ({ tool_use_id: d.tool_name, tool_input: {}, ...d })),
    }))
    const nextTurn = () => { internal._turnSeq++ }
    return { session, denied, result, nextTurn }
  }
  const read = async (sid: string) => (await getSessionByClaudeId(sid))?.autoPermissionDenial

  it('a refusal by the check names the tool, and refusals of one turn add up', async () => {
    const { session, denied } = await open('auto-sys-denied')
    denied('Bash', 'rule')
    denied('Write', 'hook')
    denied('Edit', 'mode')
    expect(await read('auto-sys-denied')).toBeUndefined()
    denied('Bash', 'classifier')
    await vi.waitFor(async () => expect((await read('auto-sys-denied'))?.tools).toEqual(['Bash']))
    denied('WebFetch', 'classifier')
    await vi.waitFor(async () => expect((await read('auto-sys-denied'))?.tools).toEqual(['Bash', 'WebFetch']))
    expect((await read('auto-sys-denied'))?.unchecked).toBeUndefined()
    session.detach()
  })

  it('a call refused because the check could not run reads as unchecked, the named tool replacing the placeholder', async () => {
    const { session, result } = await open('auto-unchecked')
    const internal = session as unknown as { handleStreamLine: (line: string) => void }
    internal.handleStreamLine(JSON.stringify({ type: 'user', session_id: 'auto-unchecked', message: { content: [{ type: 'tool_result', tool_use_id: 'd1', content: 'This action was blocked by the dangerous action safety classifier.', is_error: true }] } }))
    await vi.waitFor(async () => expect((await read('auto-unchecked'))?.tools).toEqual(['a tool call']))
    result([{ tool_name: 'Bash' }, { tool_name: 'mcp__github__create_issue', auto_mode_unchecked: 'no_check_in_session' }])
    await vi.waitFor(async () => expect(await read('auto-unchecked')).toMatchObject({ tools: ['mcp__github__create_issue'], unchecked: { tools: ['mcp__github__create_issue'], reason: 'no_check_in_session' } }))
    session.detach()
  })

  it('denials with no unchecked reason, and every report outside Auto, leave the notice alone', async () => {
    const auto = await open('auto-plain-denials')
    auto.result([{ tool_name: 'Bash' }])
    const other = await open('default-mode-denials', 'default')
    other.denied('Bash', 'classifier')
    other.result([{ tool_name: 'Bash', auto_mode_unchecked: 'no_verdict' }])
    // Neither queues a write (plain denials save nothing; outside Auto it returns at once): no wait.
    expect(await read('auto-plain-denials')).toBeUndefined()
    expect(await read('default-mode-denials')).toBeUndefined()
    auto.session.detach(); other.session.detach()
  })

  it('judged and unchecked calls of one turn stay apart, and a refusal that changes nothing is not written again', async () => {
    const sid = 'auto-mixed'
    const { session, denied, result } = await open(sid)
    denied('Bash', 'classifier')
    await vi.waitFor(async () => expect((await read(sid))?.tools).toEqual(['Bash']))
    result([{ tool_name: 'Bash' }, { tool_name: 'Write', auto_mode_unchecked: 'no_verdict' }])
    await vi.waitFor(async () => expect(await read(sid)).toMatchObject({ tools: ['Bash', 'Write'], unchecked: { tools: ['Write'], reason: 'no_verdict' } }))
    const at = (await read(sid))?.at
    // A refusal that changes nothing returns before it queues a write, so there is nothing to wait for.
    denied('Bash', 'classifier')
    expect((await read(sid))?.at).toBe(at)
    session.detach()
  })

  it('a new turn starts a new notice; a session with no check keeps saying so until a turn refuses nothing', async () => {
    const sid = 'auto-turns'
    const { session, denied, result, nextTurn } = await open(sid)
    result([{ tool_name: 'Bash', auto_mode_unchecked: 'no_check_in_session' }])
    await vi.waitFor(async () => expect((await read(sid))?.unchecked?.reason).toBe('no_check_in_session'))
    nextTurn()
    denied('Write', 'classifier')
    await vi.waitFor(async () => expect(await read(sid)).toMatchObject({ tools: ['Write'], unchecked: { tools: ['Write'], reason: 'no_check_in_session' } }))
    nextTurn()
    result([])
    await vi.waitFor(async () => expect(await read(sid)).toBeNull())
    nextTurn()
    denied('Edit', 'classifier')
    await vi.waitFor(async () => expect((await read(sid))?.tools).toEqual(['Edit']))
    expect((await read(sid))?.unchecked).toBeUndefined()
    session.detach()
  })
})
