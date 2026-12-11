/**
 * A task's MEMORY.md append while its Walnut server is away (offline-host-core.ts
 * opAgentMemoryWrite): an org reflection run on an always-on host writes the owner's memory
 * (src/core/routines/offline-run.ts). The host saves the entry as an `agent-memory` record, only
 * for a leading Mac that drains `agent-memory` (an older Mac's drain never asks for the kind, so
 * the record waits); the Mac adds it to the file as it stands then (apply-agent-memory.ts), under
 * the op id its own route gives the same call. A replace needs the file the host does not hold:
 * refused, nothing saved. Real files, fake clock.
 */
import { describe, it, expect, afterEach } from 'vitest'
import {
  JHOME, SID_A, SID_B, TASK_A, TASK_B, journalTmpDir, cleanupJournalDirs, journalHost, jslice, gatewayCall,
} from '../helpers/offline-journal-harness.js'
import { JOURNAL_V2_DRAINS } from '../../src/providers/offline-journal-core.js'
import { APPLIED_V2_KINDS, MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { writeOpId } from '../../src/lib/op-call-id.js'
import { AGENT_MEMORY_MAX_CHARS } from '../../src/core/sessions/agent-memory-limits.js'
import { AgentMemoryTooLongError, agentMemorySizes, fitAgentMemory } from '../../src/core/sessions/agent-memory.js'

const T0 = Date.parse('2026-11-13T04:00:00Z')
const WITH_MEMORY = JOURNAL_V2_DRAINS.slice()
const WITHOUT_MEMORY = JOURNAL_V2_DRAINS.filter((k) => k !== 'agent-memory')
const OWNER = 'mownerzz-0099'

afterEach(() => cleanupJournalDirs())

function host(drains: string[] | null = WITH_MEMORY) {
  const clock = { now: T0 }
  const h = journalHost(journalTmpDir(), clock, { drains })
  h.host.configure(jslice())
  return { ...h, clock }
}

const records = (h: ReturnType<typeof host>) => h.journal.records(JHOME) as unknown as Array<Record<string, unknown>>

describe('offline agent_memory_write: a Mac that drains agent-memory', () => {
  it('the kind is one the host writes and the Mac applies and drains', () => {
    expect(JOURNAL_V2_DRAINS).toContain('agent-memory')
    expect(APPLIED_V2_KINDS).toContain('agent-memory')
    expect(MAC_DRAINS.filter((k) => k === 'agent-memory')).toHaveLength(1)
  })

  it('saves an append as its own agent-memory record and answers queued', async () => {
    const h = host()
    const r = await gatewayCall(h.host, SID_A, 'agent_memory_write', { task: TASK_B, content: 'CR 2 waits on the go-ahead \u4f60\u597d' })
    expect(r).toMatchObject({ ok: true, result: { queued: true, offline: true, task_id: TASK_B, mode: 'append' } })
    if (r.ok) expect(String(r.result.outcome)).toMatch(/after what it holds then/)
    expect(records(h)).toHaveLength(1)
    expect(records(h)[0]).toMatchObject({
      kind: 'agent-memory', taskId: TASK_B, mode: 'append', content: 'CR 2 waits on the go-ahead \u4f60\u597d', actor: { kind: 'session', sid: SID_A },
    })
  })

  it('names the caller\'s own task when no task is given', async () => {
    const h = host()
    expect((await gatewayCall(h.host, SID_B, 'agent_memory_write', { content: 'mine' })).ok).toBe(true)
    expect(records(h)[0]).toMatchObject({ taskId: TASK_B })
  })

  it('an owner task this host\'s copy does not hold is saved by its id (the Mac checks it at replay)', async () => {
    const h = host()
    expect((await gatewayCall(h.host, SID_A, 'agent_memory_write', { task: OWNER, content: 'for the owner' })).ok).toBe(true)
    expect(records(h)[0]).toMatchObject({ taskId: OWNER })
  })

  it('two appends to one task are two records, never folded into one', async () => {
    const h = host()
    await gatewayCall(h.host, SID_A, 'agent_memory_write', { task: TASK_A, content: 'first' })
    h.clock.now += 1000
    await gatewayCall(h.host, SID_A, 'agent_memory_write', { task: TASK_A, content: 'second' })
    expect(records(h).map((r) => r.content)).toEqual(['first', 'second'])
  })

  it('a retry of the same call (its call id) is one record, under the op id the Mac\'s route gives that call; two calls with the same words are two', async () => {
    const h = host()
    const call = (callId: string) => h.host.handle(JHOME, SID_A, 'tools.call', { name: 'agent_memory_write', args: { task: TASK_A, content: 'same words' }, callId })
    const first = await call('oc-AbCdEfGh_12345678')
    const retry = await call('oc-AbCdEfGh_12345678')
    expect(first).toMatchObject({ ok: true, result: { queued: true } })
    expect(retry).toMatchObject({ ok: true, result: { queued: true, duplicate: true } })
    expect(records(h)).toHaveLength(1)
    // The op id the Mac's op executor sends for this call's PUT (src/ops/executor.ts nextWriteOpId, its first write there).
    expect(records(h)[0]).toMatchObject({ opId: writeOpId('oc-AbCdEfGh_12345678', 'PUT', `/tasks/${encodeURIComponent(TASK_A)}/agent-memory`, 0) })
    // The task as named, as the op puts it in its path: a call that names none is its own task.
    const own = await h.host.handle(JHOME, SID_B, 'tools.call', { name: 'agent_memory_write', args: { content: 'own' }, callId: 'oc-OwnOwnOw_00000000' })
    expect(own.ok).toBe(true)
    expect(records(h).find((r) => r.content === 'own')).toMatchObject({ opId: writeOpId('oc-OwnOwnOw_00000000', 'PUT', `/tasks/${encodeURIComponent(TASK_B)}/agent-memory`, 0) })
    await call('oc-ZyXwVuTs_87654321')
    expect(records(h).filter((r) => r.content === 'same words')).toHaveLength(2)
  })

  it('lists the op among what this host answers', async () => {
    const h = host()
    const r = await h.host.handle(JHOME, SID_A, 'tools.list', {})
    expect(r.ok && (r.result.ops as Array<{ name: string }>).map((o) => o.name)).toContain('agent_memory_write')
  })

  const REFUSED: Array<[string, Record<string, unknown>, string, RegExp]> = [
    ['a replace (the host does not hold the file)', { task: TASK_A, content: 'all new', mode: 'replace' }, 'needs_leader', /replace of MEMORY\.md can only be made while the Walnut server answers/],
    ['a memory folder file', { task: TASK_A, content: 'x', file: 'notes.md' }, 'hub_unreachable', /memory folder file/],
    ['an empty entry', { task: TASK_A, content: '  ' }, 'bad_request', /non-empty/],
    // The host's inlined limit is the Mac's (sessions/agent-memory-limits.ts).
    ['an entry past the file\'s limit', { task: TASK_A, content: 'x'.repeat(AGENT_MEMORY_MAX_CHARS + 1) }, 'agent_memory_too_long', new RegExp(`over the ${AGENT_MEMORY_MAX_CHARS}-character limit`)],
    ['an unknown mode', { task: TASK_A, content: 'x', mode: 'merge' }, 'bad_request', /append or replace/],
    ['a name that is no task id', { task: 'no', content: 'x' }, 'hub_unreachable', /not in this host's offline copy/],
  ]

  it.each(REFUSED)('refuses %s and saves nothing', async (_label, args, code, words) => {
    const h = host()
    const r = await gatewayCall(h.host, SID_A, 'agent_memory_write', args)
    expect(r).toMatchObject({ ok: false, error: { code } })
    if (!r.ok) expect(r.error.message).toMatch(words)
    expect(records(h)).toEqual([])
  })

  it('a completed task in the copy keeps its file', async () => {
    const clock = { now: T0 }
    const h = journalHost(journalTmpDir(), clock, { drains: WITH_MEMORY })
    h.host.configure(jslice({ tasks: [{ id: TASK_A, title: 'Leader work', phase: 'COMPLETE' }, { id: TASK_B, title: 'w', phase: 'IN_PROGRESS', parent_task_id: TASK_A }] }))
    const r = await gatewayCall(h.host, SID_A, 'agent_memory_write', { task: TASK_A, content: 'late' })
    expect(r).toMatchObject({ ok: false, error: { code: 'task_complete' } })
  })
})

// 2026-12-11 reviews: the host answered "saved" for an entry the Mac then refused for length, then compared the raw
// size to the limit, refusing an entry the Mac takes (a file over only by kept lines). One rule decides both
// (agent-memory-room.ts): the host by the copy's sizes and the entries still queued, the Mac by the file at replay.
describe('offline agent_memory_write: the host decides an entry as the Mac does', () => {
  const NOW = new Date(T0).toISOString()
  /** Kept lines first (another writer's entries, as the Mac tags them), then the writer's own: about `kept` and `own` characters. */
  function fileOf(own: number, kept: number): string {
    const lines: string[] = []
    let k = 0
    for (let i = 0; k < kept - 80; i++) { const l = `- 2026-11-${String(1 + (i % 28)).padStart(2, '0')} (by the Garden VP): part ${i} of the lagoon work is owned by acme`; lines.push(l); k += l.length + 1 }
    let o = 0
    for (let i = 0; o < own - 60; i++) { const l = `- part ${i}: the lagoon build stands at review, owned by acme`; lines.push(l); o += l.length + 1 }
    return lines.join('\n')
  }
  /** The Mac at replay: each entry added to the file as it stands then, by the task's own session (no tag). */
  function mac(text: string, entries: string[]): Array<{ ok: true } | { ok: false; message: string }> {
    let cur = text
    return entries.map((e) => {
      try { cur = fitAgentMemory(cur, e, 'append', NOW).text; return { ok: true as const } } catch (err) {
        if (!(err instanceof AgentMemoryTooLongError)) throw err
        return { ok: false as const, message: err.message }
      }
    })
  }
  /** The host with a copy of the file's sizes, the same entries from the task's own session (SID_A is TASK_A's). */
  async function hostSays(text: string, entries: string[], sizes = true) {
    const clock = { now: T0 }
    const h = journalHost(journalTmpDir(), clock, { drains: WITH_MEMORY })
    const m = agentMemorySizes(text)
    const row = { id: TASK_A, title: 'Leader work', phase: 'IN_PROGRESS', org_role: 'lead', memory_chars: m.chars, ...(sizes ? { memory_own: m.own, memory_kept: m.kept } : {}) }
    h.host.configure(jslice({ tasks: [row, { id: TASK_B, title: 'w', phase: 'IN_PROGRESS', parent_task_id: TASK_A }] }))
    const out: Array<{ ok: true } | { ok: false; message: string }> = []
    for (const content of entries) {
      const r = await gatewayCall(h.host, SID_A, 'agent_memory_write', { task: TASK_A, content })
      if (r.ok) out.push({ ok: true })
      else { expect(r.error.code).toBe('agent_memory_too_long'); out.push({ ok: false, message: r.error.message }) }
    }
    return { out, records: records(h as never) }
  }

  it('a 5,900 file with 3,500 kept plus a 300 entry: lands on both', async () => {
    const text = fileOf(2_400, 3_500)
    expect(Math.abs(text.length - 5_900)).toBeLessThan(150)
    expect(agentMemorySizes(text).kept).toBeGreaterThan(3_400)
    const entry = ['e'.repeat(300)]
    expect(mac(text, entry)).toEqual([{ ok: true }])
    const h = await hostSays(text, entry)
    expect(h.out).toEqual([{ ok: true }])
    expect(h.records).toHaveLength(1)
  })

  it('an over-limit file whose own text fits its half: an entry lands on both', async () => {
    const text = fileOf(2_500, 6_500)
    expect(text.length).toBeGreaterThan(AGENT_MEMORY_MAX_CHARS)
    const entry = ['the lagoon review is done']
    expect(mac(text, entry)).toEqual([{ ok: true }])
    expect((await hostSays(text, entry)).out).toEqual([{ ok: true }])
  })

  it('three small entries that together pass its room: the third is refused on both, in the same words', async () => {
    const text = fileOf(5_000, 500)
    const room = AGENT_MEMORY_MAX_CHARS - agentMemorySizes(text).kept
    // Each fits alone; the three together take its own text past the room.
    const each = Math.ceil((room - agentMemorySizes(text).own) / 2.5) - 15
    const entries = ['a', 'b', 'c'].map((c) => c.repeat(each))
    const onMac = mac(text, entries)
    expect(onMac.map((r) => r.ok)).toEqual([true, true, false])
    const h = await hostSays(text, entries)
    expect(h.out).toEqual(onMac)
    expect(h.records).toHaveLength(2)
    expect((onMac[2] as { message: string }).message).toMatch(/your own text has \d+ characters, the lines Walnut keeps \(another's, the user's words\) take \d+; keep your own under \d+/)
  })

  it('the real shape (19,464, its own text far past its room): refused on both, in the same words, nothing saved', async () => {
    const text = fileOf(13_279, 6_185)
    const onMac = mac(text, ['one more'])
    expect(onMac[0]!.ok).toBe(false)
    const h = await hostSays(text, ['one more'])
    expect(h.out).toEqual(onMac)
    expect(h.records).toEqual([])
    expect((onMac[0] as { message: string }).message).toContain('(an older Walnut allowed more)')
  })

  it('a retry of a call already queued is not counted twice', async () => {
    const clock = { now: T0 }
    const h = journalHost(journalTmpDir(), clock, { drains: WITH_MEMORY })
    const text = fileOf(5_000, 500)
    const m = agentMemorySizes(text)
    h.host.configure(jslice({ tasks: [{ id: TASK_A, title: 'Leader work', phase: 'IN_PROGRESS', org_role: 'lead', memory_chars: m.chars, memory_own: m.own, memory_kept: m.kept }] }))
    const content = 'r'.repeat(AGENT_MEMORY_MAX_CHARS - m.kept - m.own - 30)
    const call = () => h.host.handle(JHOME, SID_A, 'tools.call', { name: 'agent_memory_write', args: { task: TASK_A, content }, callId: 'oc-retry0001aa' })
    expect((await call()).ok).toBe(true)
    expect(await call()).toMatchObject({ ok: true, result: { duplicate: true } })
  })

  it('a copy with no sizes (an older Mac, or none sent): saved as before, the Mac checks at replay', async () => {
    const text = fileOf(13_279, 6_185)
    expect((await hostSays(text, ['one more'], false)).out).toEqual([{ ok: true }])
    expect((await gatewayCall(host().host, SID_A, 'agent_memory_write', { task: TASK_A, content: 'e'.repeat(200) })).ok).toBe(true)
  })
})

describe('offline agent_memory_write: an older Mac', () => {
  it('a record saved for a Mac that drains agent-memory waits on the host for one that does not ask for the kind (a rollback)', async () => {
    const h = host()
    await gatewayCall(h.host, SID_A, 'agent_memory_write', { task: TASK_A, content: 'kept for later' })
    // An older Mac's drain names its own kinds: the record is not handed out, and so never acked away.
    const old = h.journal.drain(JHOME, { kinds: WITHOUT_MEMORY.filter((k) => k !== 'device-actor' && k !== 'routine-run') })
    expect(old.records.filter((r) => r.kind === 'agent-memory')).toEqual([])
    expect(records(h)).toHaveLength(1)
    const now = h.journal.drain(JHOME, { kinds: [...APPLIED_V2_KINDS] })
    expect(now.records.map((r) => r.kind)).toEqual(['agent-memory'])
  })

  it('a Mac that does not drain agent-memory gets today\'s answer: the op needs the server', async () => {
    for (const drains of [WITHOUT_MEMORY, null]) {
      const h = host(drains)
      const r = await gatewayCall(h.host, SID_A, 'agent_memory_write', { task: TASK_A, content: 'x' })
      expect(r).toMatchObject({ ok: false, error: { code: 'hub_unreachable' } })
      expect(records(h)).toEqual([])
      const list = await h.host.handle(JHOME, SID_A, 'tools.list', {})
      expect(list.ok && (list.result.ops as Array<{ name: string }>).map((o) => o.name)).not.toContain('agent_memory_write')
    }
  })
})
