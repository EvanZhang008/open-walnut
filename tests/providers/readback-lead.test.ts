/**
 * The readback check for a session that leads others (2026-12-22): it asks a lead to have the source read, never to
 * read it itself, and what a lead's subagent read counts for the turn its answer starts.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { READBACK_LEAD_WORDS, forLead } from '../../src/lib/readback-lead-words.js'
import { READBACK_GUARD_COMMAND, readbackGuardHooks } from '../../src/providers/readback-guard-hook.js'
import { SHELLS, removeReadbackRoot, session } from './readback-session.js'

afterAll(removeReadbackRoot)

const CAUSE = 'The pump stopped because the fuse blew.'
const ended = (id: string, result = CAUSE) => `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<result>${result}</result>\n</task-notification>`
const LOG = { command: 'cat pump.log' }

describe('the words a lead reads', () => {
  it.each(READBACK_LEAD_WORDS.map(([from, to]) => ({ from, to })))('"$from" stands in the program and is a lead\'s to have done', ({ from, to }) => {
    expect(READBACK_GUARD_COMMAND).toContain(from)
    expect(forLead(READBACK_GUARD_COMMAND)).not.toContain(from)
    expect(to).toContain('read-only subagent')
  })

  it.each(SHELLS)('a cause nothing read is held for both; only the lead is told to have it read (%s)', (shell) => {
    const lead = session(shell, { leads: true }), worker = session(shell)
    for (const s of [lead, worker]) s.ask('why did the pump stop?')
    const l = lead.stop(CAUSE)?.reason, w = worker.stop(CAUSE)?.reason
    expect(l).toContain('Have the task that owns it (task_send) or one read-only subagent read the source (log')
    expect(l).not.toContain('Read the source now')
    expect(w).toContain('Read the source now (log')
    expect(w).not.toContain('subagent')
  })

  it('the two roles keep their program in two files, so neither runs the other\'s words', () => {
    const files = [false, true].map((leads) => JSON.stringify(readbackGuardHooks({}, null, leads)).match(/rb-[0-9a-f]{16}\.awk/g)!)
    for (const f of files) expect(new Set(f).size).toBe(1)
    expect(files[0]![0]).not.toBe(files[1]![0])
  })
})

describe('what a subagent read', () => {
  it('counts for the turn its answer starts, though the reads came before that message', () => {
    const s = session(undefined, { leads: true })
    s.ask('why did the pump stop?')
    s.post('Agent', { description: 'read the log', run_in_background: true })
    expect(s.stop('One subagent reads the log; the cause is not known yet.')).toBeNull()
    s.agentPost('a1b2c3', 'Bash', LOG)
    s.ask(ended('a1b2c3'))
    expect(s.stop(CAUSE)).toBeNull()
  })

  it('counts after more turns ended in between', () => {
    const s = session(undefined, { leads: true })
    s.ask('why did the pump stop?')
    s.agentPost('a1b2c3', 'Bash', LOG)
    expect(s.stop('It is not known yet.')).toBeNull()
    s.ask('and the other pump?')
    expect(s.stop('It runs in another task.')).toBeNull()
    s.ask(ended('a1b2c3'))
    expect(s.stop(CAUSE)).toBeNull()
  })

  it('counts only for its own answer: another agent\'s, one that read nothing, a day later, or a person\'s next message are held', () => {
    const start = (id = 'a1b2c3') => {
      const s = session(undefined, { leads: true })
      s.at(1_800_000_000)
      s.ask('why did the pump stop?')
      s.agentPost(id, 'Bash', LOG)
      s.stop('It is not known yet.')
      return s
    }
    const other = start(); other.ask(ended('ffffff'))
    expect(other.stop(CAUSE)?.decision).toBe('block')
    const none = session(undefined, { leads: true }); none.ask('why did the pump stop?'); none.stop('It is not known yet.'); none.ask(ended('a1b2c3'))
    expect(none.stop(CAUSE)?.decision).toBe('block')
    const late = start(); late.at(1_800_000_000 + 3 * 86_400); late.ask(ended('a1b2c3'))
    expect(late.stop(CAUSE)?.decision).toBe('block')
    const next = start(); next.ask('so why?')
    expect(next.stop(CAUSE)?.decision).toBe('block')
  })

  it('an id inside a call\'s own input or answer names no subagent', () => {
    const s = session()
    s.ask('why did the pump stop?')
    s.post('Bash', { command: 'cat log', agent_id: 'a1b2c3' }, { agent_id: 'a1b2c3' })
    expect(s.state()).not.toMatch(/^z\t/m)
  })

  it('a session that read with many subagents keeps the newest 20', () => {
    const s = session()
    s.ask('look at all of them')
    for (let i = 0; i < 25; i++) s.agentPost(`agent${i}`, 'Bash', LOG)
    s.agentPost('agent24', 'Bash', LOG)
    s.stop('Done looking.')
    const kept = [...s.state().matchAll(/^z\t\d+\t(\S+)$/gm)].map((m) => m[1])
    expect(kept).toEqual(Array.from({ length: 20 }, (_, i) => `agent${i + 5}`))
  })
})
