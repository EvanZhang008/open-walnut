/**
 * A short list of choices in an op's answer is never cut in part (src/ops/answer.ts isChoiceKey).
 *
 * 2026-11-30: a task asked the user a keep-or-delete question; task_get, read by an agent, answered
 * the ask with one option, "keep". Both were stored: the answer was over its cap, and the cutter took
 * rows from the tail of its lists, the options among them. A reader of a choice list takes it for the
 * whole set, so a missing option is a choice nobody knows was offered.
 *
 * The class is every list of choices in every answer, so the tests are:
 *  - the rule on the cutter itself, over many shapes and budgets: a short choice list comes back
 *    whole or not at all, never in part;
 *  - the real task_get answer of a task as dense as the one that showed it, on both surfaces;
 *  - a source guard: every field typed as a list of options or choices is under a key the rule
 *    knows, so a new name for such a list fails here until the rule names it.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { getOp } from '../../src/ops/index.js'
import { agentAnswer, answerPolicy, cutToFit, isChoiceKey, CHOICES_WHOLE_MAX } from '../../src/ops/answer.js'

type Obj = Record<string, unknown>
const size = (v: unknown): number => JSON.stringify(v).length
const AT = '2026-11-21T10:00:00.000Z'
const ID = 'mwcfs6kp-4cd8'

/** Every list under a choice key in `v`, with its path. */
function choiceLists(v: unknown, at = ''): Array<[string, unknown[]]> {
  if (!v || typeof v !== 'object') return []
  if (Array.isArray(v)) return v.flatMap((x, i) => choiceLists(x, `${at}[${i}]`))
  return Object.entries(v as Obj).flatMap(([k, x]) => {
    const here = at ? `${at}.${k}` : k
    return [...(Array.isArray(x) && isChoiceKey(k) ? [[here, x] as [string, unknown[]]] : []), ...choiceLists(x, here)]
  })
}

const KEEP = { id: 'o1', label: 'Keep the old album', detail: 'Nothing is removed; the two albums stay side by side.', recommended: true }
const DELETE = { id: 'o2', label: 'Delete the old album', detail: 'The 412 photos in it are removed for good.' }

describe('a short list of choices is cut whole or not at all', () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i % 13}`).join(' ')
  const shapes: Array<[string, () => Obj]> = [
    ['options beside long texts', () => ({ id: 'a', note: words(900), options: [KEEP, DELETE], rows: Array.from({ length: 30 }, (_, i) => ({ n: i, text: words(20) })) })],
    ['ask_options of strings, nothing else to cut but short rows', () => ({ id: 'a', ask_options: ['Keep', 'Delete', 'Decide later'], rows: Array.from({ length: 200 }, (_, i) => `row ${i}`) })],
    ['nested: a status, its form and its buttons', () => ({
      task: {
        id: 'a', summary: words(400),
        status_report: { ask: 'Delete the old album?', ask_options: [KEEP, DELETE] },
        user_status: { state: 'needs', askForm: { kind: 'choice', options: [KEEP, DELETE] }, actions: [{ id: 'answer', form: { options: [KEEP, DELETE] } }, { id: 'later' }] },
      },
    })],
    ['choices with long details, and only them', () => ({ id: 'a', choices: Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, label: `Choice ${i}`, detail: words(300) })) })],
    ['the largest choice list in the answer', () => ({ id: 'a', options: Array.from({ length: CHOICES_WHOLE_MAX }, (_, i) => ({ id: `o${i}`, label: words(40) })), log: [words(10), words(10)] })],
  ]
  for (const [name, make] of shapes) {
    it(name, () => {
      const whole = choiceLists(make())
      expect(whole.length).toBeGreaterThan(0)
      for (const max of [300, 600, 1_000, 2_000, 4_000, 8_000]) {
        const cut = cutToFit(make(), max)
        const got = new Map(choiceLists(cut))
        for (const [at, list] of whole) {
          // Left out whole is said under _cut; in part is never.
          if (got.has(at)) expect(got.get(at)!.length, `${at} at ${max}`).toBe(list.length)
        }
      }
    })
  }

  it('a long list under such a name is lookup results, and is cut like any list', () => {
    const rows = { id: 'a', options: Array.from({ length: 400 }, (_, i) => ({ id: `ch-${i}`, name: `channel number ${i}` })) }
    const cut = cutToFit(rows, 2_000) as Obj
    expect(size(cut)).toBeLessThanOrEqual(2_000)
    expect((cut.options as unknown[]).length).toBeGreaterThan(1)
    expect((cut.options as unknown[]).length).toBeLessThan(400)
    expect(cut).toHaveProperty('_cut')
  })
})

describe('task_get answers an ask with every option it has', () => {
  const op = getOp('task_get')!
  const task: Obj = {
    id: ID, title: 'Tidy the photo albums', phase: 'NEED_ACTION', status: 'in_progress', priority: 'none', project: 'Garden', source: 'local',
    description: 'The brief the task was created with. '.repeat(120), summary: 'What the last turn did, in some detail. '.repeat(60),
    note: Array.from({ length: 120 }, (_, i) => `- step ${i}: moved one more album and wrote down why.`).join('\n'),
    created_at: AT, updated_at: AT, phase_changed_at: AT, session_ids: ['s-1'], session_id: 's-1',
    status_report: {
      state: 'needs', at: AT, ask: 'Delete the old album now that the new one holds every photo?',
      ask_summary: 'Both albums hold the same 412 photos. '.repeat(12), ask_options: [KEEP, DELETE], user_kind: 'deleting_data',
    },
    user_status: {
      state: 'needs', ask: 'Delete the old album now that the new one holds every photo?', source: 'session', at: AT, checkedAt: AT, decision: 'ask-1',
      askForm: { kind: 'choice', options: [KEEP, DELETE] },
      actions: [{ id: 'answer', label: 'Answer', form: { kind: 'choice', options: [KEEP, DELETE] } }, { id: 'open', label: 'Open' }],
    },
    children: Array.from({ length: 30 }, (_, i) => ({ id: `child-${i}`, title: `Album ${i} of the summer trip, sorted by day`, phase: 'IN_PROGRESS', status: 'in_progress', user_status: { state: 'working', now: 'Sorting the photos by day.', at: AT } })),
  }
  const result = op.mapResult!({ body: { task }, args: { id: ID } }) as Obj
  const stored = choiceLists(result)

  for (const surface of ['mcp', 'cli'] as const) {
    it(`as the ${surface} surface reads it`, () => {
      expect(stored.length).toBeGreaterThan(0)
      const answer = agentAnswer(op, { id: ID }, result, false, surface) as Obj
      // The case that showed it was a shortened answer: this one must be shortened too, or it proves nothing.
      expect(size(result)).toBeGreaterThan(answerPolicy(op).max)
      const got = new Map(choiceLists(answer))
      for (const [at, list] of stored) {
        expect(got.get(at), `${at}: an ask's options are whole in a shortened answer`).toEqual(list)
      }
    })
  }
})

describe('every list of options or choices is under a key the rule knows', () => {
  const ROOT = path.resolve(import.meta.dirname, '../..')
  const files = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === 'node_modules' ? [] : files(path.join(dir, e.name))) : /\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [path.join(dir, e.name)] : [])
  // A member of a type declared as a list of Option or Choice objects: `<key>?: [readonly] <Some>Option[]`
  // on a line of its own (a local or a parameter of that type is no stored or answered field).
  const FIELD = /^\s+(?:readonly\s+)?([A-Za-z_][A-Za-z0-9_]*)\??:\s*(?:readonly\s+)?(?:Array<)?[A-Za-z]*(?:Option|Choice)[A-Za-z]*(?:\[\]|>)/gm
  // Lists under these names are not choices put to a reader of an answer: say why here.
  const NOT_AN_ASK: Record<string, string> = {
    models: 'the models an engine offers (session-controls.ts): a lookup list, paged like any list',
  }

  it('a new name for such a list fails until isChoiceKey names it', () => {
    const unknown = new Map<string, string>()
    for (const f of files('src')) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
      for (const m of src.matchAll(FIELD)) {
        if (!isChoiceKey(m[1]) && !Object.hasOwn(NOT_AN_ASK, m[1])) unknown.set(m[1], f)
      }
    }
    expect(Object.fromEntries(unknown), 'a list of options or choices under a key the cutter does not know: add the key to CHOICE_KEYS in src/ops/answer.ts (it is then never cut in part), or say in NOT_AN_ASK why no reader takes it for a whole set').toEqual({})
  })

  it('the keys an ask is stored and answered under are known', () => {
    for (const key of ['options', 'ask_options', 'askOptions', 'choices', 'acpOptions', 'board_choices', 'buttons']) expect(isChoiceKey(key), key).toBe(true)
    for (const key of ['rows', 'messages', 'actions', 'optional', 'optionsNote']) expect(isChoiceKey(key), key).toBe(false)
  })
})
