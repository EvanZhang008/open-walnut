/**
 * The class guard for "no agent acts on a screen its person is using" (docs/reference/agent-guards.md),
 * at the level of the operations an agent can call.
 *
 * 2026-12-02: three tasks drove a Mac and its iPhone Mirroring window while its person used it. The
 * fix judges every command line an agent hands a machine. This file fails when a new operation
 * takes a command, a script or a tool call and nobody has said how the screen rule reaches it:
 * `judged` (the server judges the line; the test checks the call is there), `open` (nothing judges
 * it, and the doc names it in these words), or `no command` (the input is not something a machine
 * runs). The daemon's own shell sites have the same guard in own-walnut-first.test.ts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { listOps, opInputJsonSchema } from '../../src/ops/index.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8')

/** Input names under which an operation takes something a machine runs. */
const RUNS = /^(command|commands|argv|run|script|shell|code|cmd|line|exec|tool|arguments|program)$/

type Rule = { rule: 'judged'; file: string; has: string } | { rule: 'open'; doc: string } | { rule: 'no command'; why: string }
const HOST_EXEC: Rule = { rule: 'judged', file: 'src/core/hosts/host-exec.ts', has: 'const gated = refuseSound(line)' }
const TRIGGER_SAVE: Rule = { rule: 'judged', file: 'src/core/routines/routines-core.ts', has: 'assertCheckLeavesScreenAlone(check.run)' }
const MCP: Rule = { rule: 'open', doc: 'a tool of an MCP server' }

const PATHS: Record<string, Rule> = {
  host_exec: HOST_EXEC,
  host_exec_pinned: HOST_EXEC,
  trigger_create: TRIGGER_SAVE,
  trigger_update: TRIGGER_SAVE,
  trigger_test: { rule: 'judged', file: 'src/core/routines/trigger-api.ts', has: 'assertCheckLeavesScreenAlone(run)' },
  host_mcp_call: MCP,
  mcp_call: MCP,
  mcp_read: MCP,
  approval_request: { rule: 'no command', why: 'the command is text the person reads; nothing runs it' },
  password_use: { rule: 'no command', why: 'the command is text the person reads; nothing runs it' },
  thread_audit: { rule: 'no command', why: '`run` names an audit run, not a command' },
  thread_benchmark: { rule: 'no command', why: '`run` names a count of one node, not a command' },
  usage_watch: { rule: 'no command', why: '`code` is a status code to watch for' },
}

describe('every operation that hands a machine something to run says how the screen rule reaches it', () => {
  const taking = listOps({ includeDeprecated: true })
    .map((op) => ({ name: op.name, keys: Object.keys((opInputJsonSchema(op) as { properties?: Record<string, unknown> }).properties ?? {}).filter((k) => RUNS.test(k)) }))
    .filter((o) => o.keys.length > 0)

  it('finds the operations that run commands today', () => {
    expect(taking.map((o) => o.name)).toEqual(expect.arrayContaining(['host_exec', 'host_exec_pinned', 'trigger_create', 'trigger_test', 'trigger_update', 'host_mcp_call']))
  })

  it('no such operation is missing from the list, and the list names no operation that is gone', () => {
    const missing = taking.filter((o) => !Object.hasOwn(PATHS, o.name)).map((o) => `${o.name} (${o.keys.join(', ')})`)
    expect(missing, 'a new operation takes something a machine runs: judge its line as host_exec does (core/hosts/host-exec.ts refuseSound), or list it here with why').toEqual([])
    const names = new Set(taking.map((o) => o.name))
    expect(Object.keys(PATHS).filter((n) => !names.has(n))).toEqual([])
  })

  it.each(Object.entries(PATHS))('%s', (_name, r) => {
    if (r.rule === 'judged') expect(read(r.file)).toContain(r.has)
    if (r.rule === 'open') expect(read('docs/reference/agent-guards.md')).toContain(r.doc)
    if (r.rule === 'no command') expect(r.why.length).toBeGreaterThan(10)
  })

  it('the judge of a check and of a host_exec line is the one judge of the guard', () => {
    expect(read('src/core/routines/check-host-policy.ts')).toContain('const { hit, gated } = judgeLine(run)')
    expect(read('src/core/hosts/host-exec.ts')).toContain('const { hit: what, gated } = judgeLine(line)')
  })
})
