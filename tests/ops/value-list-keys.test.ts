/**
 * A key that takes a comma list of set words refuses a wrong word itself, and names the words.
 *
 * 2026-12-27: task_list rang "Agents often call a tool wrong" at 24.5 %. One loop asked for 12
 * projects with `completion: "all"`; the key was a plain string to the op, and the route answered
 * "Unknown completion value: all" with none of the words it takes.
 *
 * The guard: every string key of every op whose description lists set words after "comma list" is
 * given a word that is none of them. The op itself must refuse it and name each one. A key that
 * also takes open names (a custom tier id, a metric), or whose route already names the words, is
 * listed in OPEN with the reason. A description worded another way (search `types`) is not seen.
 */
import { describe, expect, it } from 'vitest'
import { getOp, listOps, opInputJsonSchema, parseOpArgs } from '../../src/ops/index.js'
import { normalizeTaskQuery, TaskQueryError, type TaskQuery } from '../../src/core/task-query.js'

const OPEN: Record<string, string> = {
  'task_list.focus_tier': 'takes a custom ct_* id too',
  'health_daily.metrics': 'takes metric names too',
  'time_report.group_by': 'text or a list; the route refuses a wrong group with the valid ones',
}

/** The set words a description lists: `a | b | c`, or `any of: a, b, c`. */
function listedWords(desc: string): string[] {
  if (!/comma[- ](separated )?list/i.test(desc)) return []
  const piped = /[\w*]+(?: \([^)]*\))?(?: \| [\w*]+(?: \([^)]*\))?)+/.exec(desc)?.[0]
  if (piped) return piped.split(' | ').map((w) => w.replace(/ \(.*/, '').trim())
  const named = /(?:any of|one of|of sections|comma[- ](?:separated )?list(?: of)?)[: (]+([\w-]+(?:, [\w-]+)+)/i.exec(desc)?.[1]
  return named ? named.split(', ') : []
}

describe('a comma list of set words', () => {
  it('is refused by the op with the words it takes, on every op that has one', () => {
    const found: string[] = []
    const bad: string[] = []
    for (const op of listOps({ includeDeprecated: true })) {
      const props = (opInputJsonSchema(op) as { properties?: Record<string, { type?: string; anyOf?: { type?: string }[]; description?: string }> })?.properties ?? {}
      for (const [key, prop] of Object.entries(props)) {
        if (prop.type !== 'string' && !prop.anyOf?.some((o) => o.type === 'string')) continue
        const words = listedWords(prop.description ?? '')
        if (!words.length) continue
        found.push(`${op.name}.${key}`)
        if (OPEN[`${op.name}.${key}`]) continue
        const r = parseOpArgs(op, { [key]: '__no_such_word__' })
        const said = r.ok ? '' : r.message.slice(Math.max(0, r.message.indexOf(`${key}: `)))
        if (!said.includes('__no_such_word__') || words.some((w) => !said.includes(w))) bad.push(`${op.name}.${key}: ${r.ok ? 'taken' : r.message.slice(0, 200)}`)
      }
    }
    expect(bad, 'type the key with valueList (src/ops/value-list.ts)').toEqual([])
    expect(found).toEqual(expect.arrayContaining(['task_list.completion', 'task_list.phases', 'task_list.priorities', ...Object.keys(OPEN)]))
  })

  it('reads "all" as no filter, and a word in another case or with one sure meaning as its own', () => {
    const op = getOp('task_list')!
    const read = (args: Record<string, unknown>) => { const r = parseOpArgs(op, args); expect(r.ok, JSON.stringify(r)).toBe(true); return r.ok ? r.args : {} }
    for (const key of ['completion', 'phases', 'priorities']) expect(read({ [key]: 'all' })[key], key).toBeUndefined()
    expect(read({ completion: 'todo, in_progress' }).completion).toBe('todo,in_progress')
    expect(read({ completion: 'done' }).completion).toBe('complete')
    expect(read({ phases: 'need_action,WAITING' }).phases).toBe('NEED_ACTION,WAITING')
    expect(parseOpArgs(op, { completion: 'all,nonsense' }).ok).toBe(false)
  })

  it('the route names the words too, for a caller that is not an op', () => {
    for (const [query, words] of [
      [{ completion: ['x'] }, ['todo', 'in_progress', 'complete']],
      [{ phases: ['x'] }, ['TODO', 'WAITING', 'IN_PROGRESS', 'NEED_ACTION', 'COMPLETE']],
      [{ priorities: ['x'] }, ['immediate', 'important', 'backlog', 'none']],
      [{ sort: 'x' }, ['updated_desc', 'pin_order']],
      [{ time: { basis: 'x' } }, ['created', 'due']],
    ] as [unknown, string[]][]) {
      let said = ''
      try { normalizeTaskQuery(query as TaskQuery, new Date()) } catch (e) { expect(e).toBeInstanceOf(TaskQueryError); said = (e as Error).message }
      for (const w of words) expect(said, JSON.stringify(query)).toContain(w)
    }
  })

  // 2026-12-29: `phases: ["TODO"]` was refused while most tools take a list, and `phase` named no key.
  it('takes a list as well as the text, and its singular name, on every op that has one', () => {
    const keys: string[] = []
    const bad: string[] = []
    for (const op of listOps({ includeDeprecated: true })) {
      const props = (opInputJsonSchema(op) as { properties?: Record<string, { description?: string }> })?.properties ?? {}
      for (const [key, prop] of Object.entries(props)) {
        const desc = prop.description ?? ''
        if (!/comma[- ](?:separated )?list/i.test(desc) || /^(?!.*comma list of).*\bin a comma list\b/i.test(desc)) continue
        keys.push(`${op.name}.${key}`)
        const words = listedWords(desc)
        const two = words.length > 1 ? words.slice(0, 2) : ['a1', 'b2']
        // The other keys it requires fail it either way: only what is said of this one counts.
        const said = (given: Record<string, unknown>, name: string) => { const r = parseOpArgs(op, given); return r.ok ? '' : r.message.split('; ').filter((m) => m.includes(name)).join('; ') }
        const listed = said({ [key]: two }, `${key}: `) || said({ [key]: two }, `${key}.`)
        if (listed) bad.push(`${op.name}.${key} takes no list: ${listed.slice(0, 160)}`)
        const one = key.endsWith('ies') ? `${key.slice(0, -3)}y` : key.endsWith('s') ? key.slice(0, -1) : ''
        if (one && op.name === 'task_list' && !(one in props) && said({ [one]: two[0] }, `"${one}"`)) bad.push(`${op.name}.${key} is not read from "${one}"`)
      }
    }
    expect(bad, 'type the key with commaList or valueList (src/ops/value-list.ts)').toEqual([])
    expect(keys).toEqual(expect.arrayContaining(['task_list.phases', 'task_list.ids', 'task_list.projects', 'task_list.tags_any', 'health_daily.metrics']))
  })

  // The review of 2026-12-29: `ids: []`, a script's search that found none, answered the whole board.
  it('an empty list names nothing and is refused, never read as all, on every op that has such a key', () => {
    const op = getOp('task_list')!
    for (const key of ['ids', 'projects', 'tags_any', 'tags_all', 'focus_tier', 'phases', 'completion', 'priorities']) {
      for (const none of [[], [''], [' ', '']]) {
        const r = parseOpArgs(op, { [key]: none })
        expect(r.ok ? 'taken' : r.message, `${key} ${JSON.stringify(none)}`).toContain(`${key}: an empty list names nothing; leave the key out for all`)
      }
    }
    for (const [name, key] of [['health_daily', 'metrics'], ['day_review', 'sections']] as const) {
      const r = parseOpArgs(getOp(name)!, { [key]: [] })
      expect(r.ok ? 'taken' : r.message, name).toContain('an empty list names nothing')
    }
  })

  it('a list reads as its text, and one value with a comma in it is refused, never read as two', () => {
    const op = getOp('task_list')!
    const r = parseOpArgs(op, { ids: ['a', 'b'], projects: ['Inbox'], completion: ['done', 'todo'], phase: ['TODO'] })
    expect(r).toMatchObject({ ok: true, args: { ids: 'a,b', projects: 'Inbox', completion: 'complete,todo', phases: 'TODO' } })
    const two = parseOpArgs(op, { projects: ['Home, garden', 'Work'] })
    expect(two.ok ? '' : two.message).toContain('"Home, garden" holds a comma, which divides the values here: ask for it alone, as project "Home, garden"')
    // What it says to do works.
    expect(parseOpArgs(op, { project: 'Home, garden' }).ok).toBe(true)
    // A value of neither form is told both, never a bare "Invalid input".
    for (const key of ['phases', 'ids', 'fields']) {
      const wrong = parseOpArgs(op, { [key]: 3 })
      expect(wrong.ok ? '' : wrong.message, key).toContain(`${key}: expected values as one text with commas ("a,b") or as a list of texts`)
    }
  })
})
