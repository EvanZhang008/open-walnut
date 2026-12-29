/**
 * Every call real use saw refused for its arguments, replayed (src/ops/arg-hints.ts, parseOpArgs).
 *
 * 2026-11-29, the audit of 11-27 to 29 (usage_watch errors, code bad_args: 15 calls of 9 tools, on
 * the Mac and clouddev; the keys and values below are the calls' own, their texts left out). Each
 * one is either read as it was meant, or refused with a line naming what to send instead, so the
 * next call is right. Most came from a tool whose schema was not loaded yet (Claude Code's deferred
 * tools): the caller guessed keys from other tools. A new case seen in real use joins the table.
 */
import { describe, expect, it } from 'vitest'
import { getOp, listOps, parseOpArgs } from '../../../src/ops/index.js'
import { takeFullArg } from '../../../src/ops/answer.js'
import { DEFAULT_LIMIT, MAX_LIMIT } from '../../../src/ops/trigger-list-rows.js'

type Case = { op: string; args: Record<string, unknown>; read?: Record<string, unknown>; told?: RegExp }

const CASES: Case[] = [
  // A time limit in another unit is never read as milliseconds: told the key and its unit.
  { op: 'host_exec', args: { host: '__local__', command: 'true', timeout_seconds: 30 }, told: /the time limit is "timeout_ms", in milliseconds/ },
  { op: 'host_exec', args: { host: '__local__', command: 'true', timeout: 60 }, told: /the time limit is "timeout_ms", in milliseconds/ },
  { op: 'host_exec_read', args: { host: '__local__', job_id: 'hx-1', wait_for: 'walnut drops' }, told: /wait_for is: Return as soon as one holds: \{output/ },
  { op: 'task_list', args: { scope: 'all', sort: 'updated', limit: 500 }, told: /did you mean "updated_desc"\?/ },
  // 2026-12-29: one agent's nine calls in two minutes, its loops printing no refusal ("0 tasks").
  { op: 'task_list', args: { scope: 'all', phase: 'NEED_ACTION', sort: 'updated_desc', limit: 200 }, read: { phases: 'NEED_ACTION' } },
  {
    op: 'task_list', args: { scope: 'all', phases: ['IN_PROGRESS', 'WAITING'], last_hours: 20, limit: 300, fields: ['id', 'title', 'updated_at', 'execution', 'project'] },
    read: { phases: 'IN_PROGRESS,WAITING', limit: 200, fields: ['id', 'title', 'updated_at', 'execution', 'project'] },
  },
  { op: 'task_get', args: { id: 't-1', compact: true }, told: /name "fields".*task_history "compact"/ },
  { op: 'trigger_list', args: { all: true }, told: new RegExp(`lists the triggers by default.*"limit" of them \\(default ${DEFAULT_LIMIT}, up to ${MAX_LIMIT}; "more" counts the rest\\)`) },
  { op: 'host_copy', args: { from_host: 'clouddev', src: '/a/b', dest: '/c/d' }, read: { from: '/a/b', to: '/c/d' } },
  { op: 'host_copy', args: { host: 'clouddev', src: '/a/b', dest: '/c/d' }, told: /"from_host" is the sending host and "to_host" the receiving one/ },
  { op: 'task_note_write', args: { id: 't-1', section: 'Summary', content: 'x' }, told: /put a heading in content/ },
  { op: 'human_inbox_list', args: { q: 'sign-in' }, told: /the inbox has no word search/ },
  // Sent again as `q` on 2026-12-24, so memory_read finds words now, and with no doc it reads both.
  { op: 'memory_read', args: { query: 'companion deploy' }, read: { q: 'companion deploy' } },
  // 2026-11-29, after the hints above went live (the same audit, a day on).
  { op: 'task_history', args: { id: 't-1', q: 'tag release', limit: 6 }, told: /"q" is no key here: this has no word search; search "q" finds/ },
  { op: 'thread_create', args: { title: 'x', state: 'needs', user_kind: 'user_own', user_kind_why: 'his own pick here', ask: 'Which one?' }, told: /"ask" is no key here: what the user decides goes in "text"/ },
  { op: 'trigger_create', args: { name: 'x', run: 'true', everyMinutes: 10, prompt: 'p', description: 'd' }, told: /"everyMinutes" is no key here: how often is "every"/ },
  { op: 'host_exec_read', args: { job_id: 'hx-inv46249', wait_ms: 2000 }, told: /host: [^;]*; host is required: / },
  // What search does not hold is never pointed there: the op's own keys narrow it, listed after.
  { op: 'trigger_list', args: { q: 'deploy' }, told: /"q" is no key here: this has no word search; the keys it takes narrow it; trigger_list takes: / },
]

describe('every call refused for its arguments in real use is read as meant, or told what to send', () => {
  for (const c of CASES) {
    it(`${c.op} ${JSON.stringify(c.args)}`, () => {
      const o = getOp(c.op)
      expect(o, c.op).toBeDefined()
      const r = parseOpArgs(o!, c.args)
      if (c.read) {
        expect(r.ok, r.ok ? '' : r.message).toBe(true)
        if (r.ok) for (const [k, v] of Object.entries(c.read)) if (v !== undefined) expect(r.args[k]).toEqual(v)
      } else {
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.message).toMatch(c.told!)
      }
    })
  }

  it('a thread_create "ask" is told where the question goes, never guessed as "task"', () => {
    const r = parseOpArgs(getOp('thread_create')!, { title: 'x', text: 'y', from: 'node', ask: 'Which one?' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).not.toMatch(/did you mean "task"/)
  })

  it('_full given as the text "true" is told it is the JSON value (taken before the op\'s own arguments)', () => {
    expect(takeFullArg({ id: 't-1', _full: 'true' })).toEqual({ full: false, bad: '_full: expected true or false (the JSON value, not the text "true")' })
    expect(takeFullArg({ _full: true })).toEqual({ full: true })
  })

  it('a short form names its option only when exactly one fits, and never reads it', () => {
    const r = parseOpArgs(getOp('task_list')!, { sort: 'updated' })
    expect(r.ok).toBe(false)
    // No option begins so: nothing named.
    const none = parseOpArgs(getOp('task_list')!, { sort: 'newest' })
    expect(none.ok).toBe(false)
    if (!none.ok) expect(none.message).not.toMatch(/did you mean/)
    // Any case.
    const upper = parseOpArgs(getOp('task_list')!, { sort: 'Created' })
    expect(upper.ok ? '' : upper.message).toMatch(/did you mean "created_desc"\?/)
  })

  it('every op with no word search, given words to find, is told so (and pointed to search only where search holds what it reads)', () => {
    // A new op of any kind joins by itself: the ops are read from the registry, not listed here.
    const searchKeys = ['q', 'query', 'search']
    const noSearch = listOps().filter((o) => !searchKeys.some((k) => k in o.input))
    expect(noSearch.length).toBeGreaterThan(20)
    const untold = noSearch.filter((o) => {
      const r = parseOpArgs(o, { q: 'words' })
      // An op's own line for it (the inbox has no word search at all) stands in for this one.
      return r.ok || !/"q" is no key here: /.test(r.message)
    }).map((o) => o.name)
    expect(untold).toEqual([])
    // Search holds tasks, memory and past conversations: only an op reading those is pointed there.
    const pointed = noSearch.filter((o) => { const r = parseOpArgs(o, { q: 'words' }); return !r.ok && /search "q" finds/.test(r.message) }).map((o) => o.name)
    expect(pointed.filter((n) => !/^task_/.test(n))).toEqual([])
  })
})
