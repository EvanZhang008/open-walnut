/**
 * The roll-out brake of a switched journal kind (src/core/offline-merge/apply-v2.ts
 * drainedV2Kinds, SWITCHED_V2_KINDS): this Mac names `approval-state` in a drain of the cloud
 * companion's journal only after the companion said its build writes the kind (`writes` in its
 * drain answer, src/core/companion-journal.ts SWITCHED_KINDS_WRITTEN).
 *
 * Why it is a server brake: the Mac naming the kind is what lets a companion take an approval ask
 * for a host it leads (src/core/approvals/led-asks.ts). A companion from before the kind's writer
 * existed would take the ask and never write its state back, so the Mac would never list it and
 * its session would wait on nobody. Named only to a companion that confirmed, that cannot happen
 * whatever order the two are upgraded in.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-drain-kinds-confirmed'))

import { runOfflineHandover } from '../../../src/core/offline-handover.js'
import {
  APPLIED_V2_KINDS, MAC_DRAINS, SWITCHED_V2_KINDS, _resetCompanionWritesForTesting, drainedV2Kinds, noteCompanionWrites,
} from '../../../src/core/offline-merge/apply-v2.js'
import { SWITCHED_KINDS_WRITTEN } from '../../../src/core/companion-journal.js'
import { LED_ASKS_CLOSING } from '../../../src/core/approvals/led-asks.js'
import { COMPANION_HANDOVER_HOST } from '../../../src/core/companion-journal-drain.js'
import { COMPANION_FIELDS_KIND } from '../../../src/core/offline-merge/companion-task-fields.js'
import { START_OWED_WORD, START_PRIMARY_KIND } from '../../../src/core/leader/primary-task.js'
import { updateConfig } from '../../../src/core/config-manager.js'

const ROOT = path.resolve(__dirname, '../../..')
const KIND = 'approval-state'
const CLASSIC = APPLIED_V2_KINDS.filter((k) => !(k in SWITCHED_V2_KINDS))

/**
 * One drain of a journal that holds nothing, against a stand-in whose every answer carries
 * `writes` (undefined: the field is absent, as from an older build). The kinds each round named.
 */
async function drain(writes: unknown, hostKey = COMPANION_HANDOVER_HOST, holds?: unknown): Promise<string[][]> {
  const named: string[][] = []
  await runOfflineHandover({
    hostKey, journalV2: true,
    send: async (cmd, params) => {
      if (cmd !== 'offline.drain') return { ok: true }
      named.push([...((params?.kinds as string[] | undefined) ?? [])])
      return { ok: true, records: [], more: false, now: Date.now(), ...(writes === undefined ? {} : { writes }), ...(holds === undefined ? {} : { holds }) }
    },
  })
  // Without the round that ends a drain of a companion that does not say which new tasks were to stay
  // local: it names all but `task-create` (tests/core/plugin-new-task-defaults.test.ts).
  return named.filter((kinds) => kinds.includes('task-create'))
}
const sorted = (kinds: readonly string[]) => [...kinds].sort()

const names = (rounds: string[][]) => rounds.map((kinds) => kinds.includes(KIND))
const experiment = (on: boolean) => updateConfig({ experimental: { companion_owns_asks: on } })

beforeEach(async () => {
  _resetCompanionWritesForTesting()
  await experiment(true)
})

describe('the Mac names a switched kind only to a companion that said it writes it', () => {
  it('an older companion (its answer has no `writes`, or names nothing this Mac knows): the kind is never named, drain after drain', async () => {
    for (const answer of [undefined, [], ['some-later-kind'], 'approval-state', [42, null]]) {
      for (let i = 0; i < 3; i++) {
        const rounds = await drain(answer)
        expect(names(rounds), `${JSON.stringify(answer)} drain ${i}`).toEqual([false])
        // Every classic kind is named as ever, and the companion's own field word: only the switched one is held back.
        expect(sorted(rounds[0])).toEqual(sorted([...CLASSIC, COMPANION_FIELDS_KIND, START_PRIMARY_KIND, START_OWED_WORD]))
      }
    }
  })

  it('a companion that says so: named from the next round of that same drain, and from the first round of every later one', async () => {
    expect(names(await drain([KIND]))).toEqual([false, true])
    const later = await drain([KIND])
    expect(names(later)).toEqual([true])
    expect(sorted(later[0])).toEqual(sorted([...APPLIED_V2_KINDS, COMPANION_FIELDS_KIND, START_PRIMARY_KIND, START_OWED_WORD]))
  })

  it('this Mac restarted: it knows nothing, so one round later again, in its first drain', async () => {
    await drain([KIND])
    _resetCompanionWritesForTesting()
    expect(await drainedV2Kinds(COMPANION_HANDOVER_HOST)).not.toContain(KIND)
    expect(names(await drain([KIND]))).toEqual([false, true])
  })

  it('the companion went back to a build that writes none: forgotten at its first answer without the field, and told so in that same drain', async () => {
    await drain([KIND])
    // The drain that learns it had named the kind in its first round; its next round names the
    // narrower list, so the companion stops taking what it cannot hand back at once.
    expect(names(await drain(undefined))).toEqual([true, false])
    expect(names(await drain(undefined))).toEqual([false])
    expect(await drainedV2Kinds(COMPANION_HANDOVER_HOST)).not.toContain(KIND)
  })

  it('the experiment off in this Mac\'s settings: never named, whatever the companion says, and no extra round', async () => {
    await experiment(false)
    for (let i = 0; i < 2; i++) expect(names(await drain([KIND]))).toEqual([false])
    // Turned on: the companion's word is known already, so the next drain names it at once.
    await experiment(true)
    expect(names(await drain([KIND]))).toEqual([true])
  })

  it('the experiment off and the companion says it still holds an open ask: named from the next round of that drain, with the "no new ask" name beside it, until it says it holds none', async () => {
    await experiment(false)
    const closing = (rounds: string[][]) => rounds.map((kinds) => kinds.includes(LED_ASKS_CLOSING))
    // The first answer says "held": the kind is named from the next round, never without the name that stops new asks.
    const first = await drain([KIND], COMPANION_HANDOVER_HOST, [KIND])
    expect(names(first)).toEqual([false, true])
    expect(closing(first)).toEqual([false, true])
    // While it holds one: from the first round of every drain.
    const during = await drain([KIND], COMPANION_HANDOVER_HOST, [KIND])
    expect([names(during), closing(during)]).toEqual([[true], [true]])
    // It ended there (an answer with none, or an older build's answer without the field): dropped in that same drain.
    const after = await drain([KIND], COMPANION_HANDOVER_HOST, [])
    expect([names(after), closing(after)]).toEqual([[true, false], [true, false]])
    expect(names(await drain([KIND]))).toEqual([false])
    // A kind the companion's build does not write is never named for it, held or not; a host's word counts for nothing.
    _resetCompanionWritesForTesting()
    expect(names(await drain(undefined, COMPANION_HANDOVER_HOST, [KIND]))).toEqual([false])
    expect(names(await drain([KIND], 'some-host', [KIND]))).toEqual([false])
    expect(await drainedV2Kinds('some-host')).not.toContain(LED_ASKS_CLOSING)
    // With the experiment on the name is never sent: the companion takes new asks.
    await experiment(true)
    const on = await drain([KIND], COMPANION_HANDOVER_HOST, [KIND])
    expect(names(on).at(-1)).toBe(true)
    expect(closing(on)).not.toContain(true)
  })

  it('only the companion\'s own answer counts: a host\'s journal says nothing for it, and a host is told what it always was', async () => {
    await drain([KIND], 'build-box')
    expect(await drainedV2Kinds(COMPANION_HANDOVER_HOST)).not.toContain(KIND)
    // A host's drain is as before this brake: no host writes the kind, and one from a host is refused by its applier.
    // `task-create-keyed` says how this Mac files a create; it is no kind (offline-journal-core.ts lineKindOf).
    expect(await drainedV2Kinds('build-box')).toEqual([...APPLIED_V2_KINDS, 'task-create-keyed'])
    expect(MAC_DRAINS).not.toContain(KIND)
  })

  it('noteCompanionWrites: true only when a switched kind is known now that was not before', () => {
    expect(noteCompanionWrites(undefined)).toBe(false)
    expect(noteCompanionWrites([KIND])).toBe(true)
    expect(noteCompanionWrites([KIND])).toBe(false)
    expect(noteCompanionWrites(['task-fields'])).toBe(false)
    expect(noteCompanionWrites([KIND])).toBe(true)
  })
})

describe('both sides name the same kinds', () => {
  it('every kind this Mac applies behind an experiment is one the companion\'s build says it writes', () => {
    expect([...SWITCHED_KINDS_WRITTEN].sort()).toEqual(Object.keys(SWITCHED_V2_KINDS).sort())
  })

  it('the companion\'s drain answers with the list, and the Mac\'s drain reads it for the companion\'s journal alone', () => {
    const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
    const journal = read('src/core/companion-journal.ts')
    expect(journal).toContain('const writes = [...SWITCHED_KINDS_WRITTEN, CREATES_SAY_NOT_LOCAL]')
    expect(journal).toContain('return { ok: true, ...out, writes, holds')
    // The door hands the store's answer on whole.
    expect(read('src/web/routes/bridge-journal.ts')).toContain('res.json(out.ok ? out : {')
    const handover = read('src/core/offline-handover.ts')
    expect(handover).toContain('kinds: await drainedV2Kinds(conn.hostKey),')
    expect(handover).toContain('if (companion) {\n      noteCompanionWrites(reply.writes);')
    expect(handover).toContain('const companion = v2 && conn.hostKey === COMPANION_HANDOVER_HOST;')
    // No drain names the kinds without saying whose journal it reads.
    const code = handover.split('\n').filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n')
    expect(code).not.toMatch(/drainedV2Kinds\(\)/)
  })
})
