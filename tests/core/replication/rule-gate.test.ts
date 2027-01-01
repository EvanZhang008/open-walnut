/**
 * What a host may hold is asked before each thing sent, in one place every sender goes through (rule-gate.ts): a
 * machine marked as one other people use while a copy goes out gets nothing more of it, and what is there leaves
 * right after, before any other machine's rows.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-rule-gate', { CLOUD_MODE: false }))

import { CONFIG_FILE } from '../../../src/constants.js'
import { announceConfigWritten } from '../../../src/core/config-manager.js'
import { hostPrivacyOf, taskFree } from '../../../src/core/replication/host-private.js'
import { sha12 } from '../../../src/core/replication/kind.js'
import { syncCopyKinds } from '../../../src/core/replication/kinds/copy-kind.js'
import { forgetTarget } from '../../../src/core/replication/replica-status.js'
import { _resetRoundOutagesForTesting } from '../../../src/core/replication/round-outage.js'
import { RULE_RESTARTS, ruleWord, underRule } from '../../../src/core/replication/rule-gate.js'
import { SEND_WITHDRAWN } from '../../../src/core/replication/send-withdrawn.js'
import { syncTaskReplica } from '../../../src/core/replication/task-replica.js'
import { log } from '../../../src/logging/index.js'
import { DigestMap } from '../../../src/core/replication/search-digest.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const hold = { target: 'acme', state: 'chosen', at: '2027-01-01T00:00:00.000Z' }

function marked(on: boolean): void {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true })
  fs.writeFileSync(CONFIG_FILE, `version: 1\nhosts:\n  devbox: { hostname: devbox.example.test }\n  newdev: { hostname: newdev.example.test }\n${on ? 'shared_hosts: { devbox: true }\n' : ''}`)
  announceConfigWritten()
}

type Row = { id: string; text: string; sync_hold?: typeof hold }
const BEDS: Row[] = Array.from({ length: 40 }, (_, i) => ({ id: `bed-${i}`, text: 'quince '.repeat(10_000), sync_hold: hold }))

/** A machine that keeps what it is sent, by kind, and says what came; `onPut` runs as each put arrives. */
function machine(name: string, onPut: (puts: number) => void = () => {}) {
  const holds = new Map<string, Map<string, string>>()
  const calls: Array<{ op: string; kind: string; rows: number }> = []
  let puts = 0
  const digestOf = (kind: string): string => { const m = new DigestMap(); [...holds.get(kind) ?? []].forEach(([k, h], i) => m.set(i, k, h)); return m.digest }
  const hash = (r: Row): string => sha12(JSON.stringify(r))
  const post = async (p: Record<string, unknown>): Promise<{ ok: true; reply: Record<string, unknown> }> => {
    const kind = String(p.kind)
    const mine = holds.get(kind) ?? new Map<string, string>()
    holds.set(kind, mine)
    if (p.op === 'sync') {
      const entries = p.entries as Array<{ k: string; h: string }>
      calls.push({ op: 'sync', kind, rows: entries.length })
      const named = new Set(entries.map((e) => e.k))
      let removed = 0
      for (const k of [...mine.keys()]) if (!named.has(k)) { mine.delete(k); removed++ }
      return { ok: true, reply: { ok: true, removed, need: entries.filter((e) => mine.get(e.k) !== e.h).map((e) => e.k) } }
    }
    if (p.op === 'status') { calls.push({ op: 'status', kind, rows: 0 }); return { ok: true, reply: { ok: true, digest: digestOf(kind) } } }
    const rows = (p.rows ?? p.tasks ?? []) as Row[]
    calls.push({ op: 'put', kind, rows: rows.length })
    for (const r of rows) mine.set(r.id, hash(r))
    onPut(++puts)
    return { ok: true, reply: { ok: true, stored: rows.length, ...(p.digest ? { digest: digestOf(kind) } : {}) } }
  }
  return {
    target: { id: `host:${name}`, kind: 'host' as const, label: name, available: async () => true, program: () => 'replica' as const, post },
    calls, held: (kind: string) => holds.get(kind)?.size ?? 0,
  }
}

const kindOf = (kind: string, rows: () => Row[], more: object = {}) => ({
  kind, schemaVersion: 1, ordered: false, digest: false, key: (r: Row) => r.id, hash: (r: Row) => sha12(JSON.stringify(r)),
  rows: async () => rows(), owners: (r: Row) => [`task:${r.id}`], watch: () => () => {}, ...more,
})
const privacy = async () => hostPrivacyOf(BEDS, [])

beforeEach(() => {
  for (const name of ['devbox', 'newdev']) forgetTarget(`host:${name}`)
  _resetRoundOutagesForTesting()
  marked(false)
})

describe('a machine marked while its rows go out', () => {
  it('gets nothing more of any kind, and gives up what it has before another machine is served', async () => {
    let at = -1
    const order: string[] = []
    const warned = vi.spyOn(log.session, 'warn')
    const devbox = machine('devbox', (puts) => { if (devbox.held('garden-b') > 2 && at < 0) { marked(true); at = devbox.calls.length } })
    const newdev = machine('newdev', () => order.push(`devbox holds ${devbox.held('garden-a') + devbox.held('garden-b')}`))
    const results = await syncCopyKinds([kindOf('garden-a', () => BEDS), kindOf('garden-b', () => BEDS), kindOf('tools', () => BEDS, { owners: taskFree('the garden tools are no task of anyone') })] as never, { targets: () => [devbox.target, newdev.target] as never, privacy })
    const later = devbox.calls.slice(at)
    expect(devbox.calls.slice(0, at).filter((c) => c.kind === 'garden-b' && c.op === 'put').length, 'marked within the second kind').toBeGreaterThan(0)
    expect(later.filter((c) => c.kind !== 'tools'), 'from the mark on: two empty lists, no row').toEqual([{ op: 'sync', kind: 'garden-a', rows: 0 }, { op: 'sync', kind: 'garden-b', rows: 0 }])
    expect([devbox.held('garden-a'), devbox.held('garden-b'), devbox.held('tools')]).toEqual([0, 0, 40])
    expect(new Set(order), 'the other machine after it').toEqual(new Set(['devbox holds 0']))
    expect([newdev.held('garden-a'), newdev.held('garden-b')]).toEqual([40, 40])
    expect(results.filter((r) => r.action === 'failed')).toEqual([])
    expect(warned.mock.calls.filter(([m]) => m.startsWith('copies')), 'no fault of the machine').toEqual([])
    warned.mockRestore()
  })

  it('also while only the changed rows go', async () => {
    let rows = BEDS
    const devbox = machine('devbox', (puts) => { if (puts === first + 1) marked(true) })
    let first = Number.POSITIVE_INFINITY
    const kinds = [kindOf('garden-a', () => rows, { digest: true })] as never
    await syncCopyKinds(kinds, { targets: () => [devbox.target] as never, privacy })
    expect(devbox.held('garden-a')).toBe(40)
    first = devbox.calls.filter((c) => c.op === 'put').length
    const from = devbox.calls.length
    rows = BEDS.map((r) => ({ ...r, text: `${r.text}watered` }))
    await syncCopyKinds(kinds, { targets: () => [devbox.target] as never, privacy })
    expect(devbox.calls.slice(from).map((c) => c.op), 'one batch of the changes, then the empty list').toEqual(['put', 'sync'])
    expect(devbox.held('garden-a')).toBe(0)
  })

  it('the tasks the same', async () => {
    const devbox = machine('devbox', (puts) => { if (puts === 2) marked(true) })
    const results = await syncTaskReplica({
      view: async () => ({ tasks: BEDS, registry: { projects: [] } }) as never, targets: () => [devbox.target] as never, privacy: async (tasks) => hostPrivacyOf(tasks, []),
    })
    const tasks = devbox.calls.filter((c) => c.kind === 'tasks')
    expect(tasks.map((c) => c.op)).toEqual(['status', 'sync', 'put', 'put', 'status', 'sync'])
    expect(tasks.at(-1)!.rows).toBe(0)
    expect(devbox.held('tasks')).toBe(0)
    expect(results.filter((r) => r.action === 'failed')).toEqual([])
  })

  it('a rule that never rests ends the round, and the next one goes on at once', async () => {
    let n = 0
    const restless = async () => hostPrivacyOf([...BEDS, { id: `seed-${n++}`, sync_hold: hold }], [])
    marked(true)
    const devbox = machine('devbox')
    const results = await syncCopyKinds([kindOf('garden-a', () => [{ id: 'open', text: 'path' }])] as never, { targets: () => [devbox.target] as never, privacy: restless })
    expect(results).toEqual([expect.objectContaining({ kind: 'garden-a', action: 'failed', more: true })])
    expect(devbox.calls).toEqual([])
    expect(n).toBeLessThan(RULE_RESTARTS * 4)
  })
})

describe('underRule', () => {
  it('asks again right before a step is written, once its way opened, and the companion is never asked', async () => {
    const sent: unknown[] = []
    const slow = { id: 'host:devbox', kind: 'host', post: async (p: Record<string, unknown>, o?: { stillMay?: () => Promise<boolean> }) => {
      marked(true)
      if (o?.stillMay && !await o.stillMay()) return { ok: false as const, outcome: 'failed' as const, error: SEND_WITHDRAWN }
      sent.push(p)
      return { ok: true as const, reply: { ok: true } }
    } }
    const word = (): Promise<string> => ruleWord(slow, privacy)
    const was = await word()
    expect(was, 'a machine of the user\'s own').toBe('')
    const ruled = underRule(slow, async () => was, word)
    expect(await ruled.target.post({ op: 'put' })).toMatchObject({ ok: false, error: SEND_WITHDRAWN })
    expect([ruled.moved(), sent.length]).toEqual([true, 0])
    marked(false)
    expect((await ruled.target.post({ op: 'put' })).ok, 'its list stays another one').toBe(false)
    const companion = { ...slow, id: 'companion', kind: 'companion' }
    expect(underRule(companion, async () => { throw new Error('asked') }, async () => { throw new Error('asked') }).target).toBe(companion)
  })
})

describe('every sender of rows to a host', () => {
  it('goes through underRule, asks before it sends, or sends no one\'s rows', () => {
    /** Reviewed: what each asks instead, or why there is nothing to ask. */
    const REVIEWED: Record<string, RegExp | string> = {
      'src/core/replication/kind-leader.ts': 'the protocol: its callers hand it the target, each held to this rule here',
      'src/core/replication/kind-delta.ts': 'the same protocol\'s short way',
      'src/core/replication/round-outage.ts': 'wraps the post of a target its caller gave',
      'src/core/replication/rule-gate.ts': 'the door itself',
      'src/core/replication/device-replica.ts': 'the hashes of the signed-in devices\' tokens: no task\'s rows',
      'src/core/replication/search-embed-leader.ts': /stillMay/,
      'src/core/host-replica.ts': /ruleNow\(target\) !== rule/,
    }
    const senders: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const f = `${dir}/${e.name}`
        if (e.isDirectory()) { walk(f); continue }
        if (!e.name.endsWith('.ts')) continue
        const code = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')
        if (!/\b(target|listed)\.post\(|\b(runKindRound|runDeltaRound|runCopyRound)\(|\.send\('replica\.put'/.test(code)) continue
        senders.push(f)
        const why = REVIEWED[f]
        if (typeof why === 'string') continue
        expect(why ? why.test(code) : /\bunderRule\(/.test(code), `${f} sends rows to a host: hand it the target of underRule (rule-gate.ts)`).toBe(true)
      }
    }
    walk('src/core')
    expect(senders).toEqual(expect.arrayContaining(['src/core/replication/task-replica.ts', 'src/core/replication/kinds/copy-kind.ts', 'src/core/replication/search-replica.ts', ...Object.keys(REVIEWED)]))
  })
})
