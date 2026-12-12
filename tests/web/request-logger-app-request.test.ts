/**
 * Which requests hold a background job's turn after a wake (core/background-turns.ts): the ones someone
 * waits on. A host's own call, an agent's call (a session's CLI or MCP tool: an agent working through a
 * wake would hold every job's turn the whole window), an event stream, a long poll or a liveness ping does not.
 */
import { describe, expect, it } from 'vitest'
import { isAppRequest } from '../../src/web/middleware/request-logger.js'
import { CALLER_KIND_HEADER } from '../../src/lib/cli-sender.js'
import { MCP_TOOL_HEADER } from '../../src/core/sessions/loaded-tools.js'

const req = (originalUrl: string, headers: Record<string, string> = {}) => ({ originalUrl, headers })

describe('isAppRequest', () => {
  it('counts what the app, a page or a CLI asks', () => {
    expect(isAppRequest(req('/api/commands'))).toBe(true)
    expect(isAppRequest(req('/api/v1/tasks/abc/threads'))).toBe(true)
    expect(isAppRequest(req('/api/v1/health-monitor?alarm=disk.free'))).toBe(true)
    expect(isAppRequest(req('/api/drafts', { 'x-walnut-origin': '__local__' }))).toBe(true)
  })

  it('leaves out a host\'s call, a stream, a long poll, a liveness ping and the page\'s files', () => {
    expect(isAppRequest(req('/api/v1/health-monitor', { 'x-walnut-origin': 'host:devbox-a' }))).toBe(false)
    expect(isAppRequest(req('/api/v1/events', { accept: 'text/event-stream' }))).toBe(false)
    expect(isAppRequest(req('/api/v1/sessions/s1/wait?timeout_ms=25000'))).toBe(false)
    expect(isAppRequest(req('/api/v1/health'))).toBe(false)
    expect(isAppRequest(req('/api/health?x=1'))).toBe(false)
    expect(isAppRequest(req('/assets/index.js'))).toBe(false)
  })

  it('leaves out an agent\'s call: a session\'s CLI, its caller kind, or an MCP tool', () => {
    expect(isAppRequest(req('/api/v1/tasks', { 'x-walnut-caller-sid': 'sess-1' }))).toBe(false)
    expect(isAppRequest(req('/api/v1/tasks', { [CALLER_KIND_HEADER]: 'agent' }))).toBe(false)
    expect(isAppRequest(req('/api/v1/tasks/abc', { [MCP_TOOL_HEADER]: 'task_get' }))).toBe(false)
  })
})
