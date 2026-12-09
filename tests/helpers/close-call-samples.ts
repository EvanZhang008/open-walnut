/**
 * Calls of the close ops (src/ops/close-call.ts CLOSE_OPS), spelled every way the op executor reads
 * them (src/ops/executor.ts parseOpArgs), and what the executor itself makes of each. The spellings
 * are generated from the executor's own renaming rules, never listed by hand: a key's spellings
 * (case, `_` and `-` aside), the names of what a task op is about (arg-hints.ts SUBJECT_NAMES and a
 * bare `id` of any case), the usual other names (OTHER_NAMES `read`), and each op's own other names
 * and retired keys (renamedInput, retiredInput). A new name in any of them makes new samples, and
 * the guards that read them (tests/ops/close-call.test.ts, tests/core/own-close-both-sides.test.ts)
 * fail until close-call.ts reads it as the executor does.
 */
import { getOp, parseOpArgs } from '../../src/ops/index.js'
import { OTHER_NAMES, SUBJECT_NAMES } from '../../src/ops/arg-hints.js'
import { CALL_ID_ARG } from '../../src/lib/op-call-id.js'
import { FULL_ARG } from '../../src/ops/answer.js'

/** A value each key of a close op takes, by key (the executor checks it). A key with none gets no spelling sample. */
export const SAMPLE_VALUES: Readonly<Record<string, unknown>> = {
  result: 'Shipped the docs page', evidence: ['docs/page.md'], not_done: ['the screenshot'], score: { function: 8, ux: 7, ui: 9 },
  force: true, reason: 'the user asked for this close now', user_words: 'ship it', waiting_on: 'the CI run on main',
  priority: 'important', due_date: null, start_date: null, project: 'Acme', title: 'Renamed', description: 'More words',
  tags: ['team:marina'], parent_task_id: '', watched_at: null, background_at: null, director: 'auto', wait_until: '',
}

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1)

/** The words of a key: `user_words` is [user, words]; a SUBJECT_NAMES spelling such as `taskid` is [task, id]. */
function wordsOf(key: string): string[] {
  const parts = key.split(/[_-]/).filter(Boolean)
  if (parts.length === 1 && key !== 'id' && /^[a-z]+id$/.test(key)) return [key.slice(0, -2), 'id']
  return parts
}

/** The spellings the executor reads as `key` (arg-hints.ts spelling: case, `_` and `-` set aside), `key` itself first. */
export function spellingsOf(key: string): string[] {
  const w = wordsOf(key).map((x) => x.toLowerCase())
  return [...new Set([key, w.join('_'), w.join('-'), w.join(''), w[0] + w.slice(1).map(cap).join(''), w.map(cap).join(''), w.join('_').toUpperCase(), w.map((x) => x.toUpperCase()).join('')])]
}

/** Every name a task op's caller can give the task's id under: a spelling of `id`, or of a name SUBJECT_NAMES gives a task. */
export function taskIdNames(): string[] {
  return [...new Set([...spellingsOf('id'), ...SUBJECT_NAMES.task.flatMap(spellingsOf)])]
}

export interface CloseSample { label: string; name: string; args: Record<string, unknown> }

/**
 * The samples for a caller whose own task is `own`, beside another task `other`: closes of it under
 * each name the executor reads, calls the executor refuses (a key it reads as nothing, a strict list
 * item's other name), and writes that close nothing.
 */
export function closeSamples(own: string, other: string): CloseSample[] {
  const out: CloseSample[] = []
  const add = (label: string, name: string, args: Record<string, unknown>) => out.push({ label: `${name} ${label}`, name, args })
  const base: Record<string, Record<string, unknown>> = {
    task_complete: { id: own, result: 'Shipped the docs page' },
    task_update: { id: own, phase: 'COMPLETE' },
  }
  /** `args` with `key` given under `as` instead. */
  const under = (args: Record<string, unknown>, key: string, as: string, value: unknown) => {
    const out = { ...args }
    delete out[key]
    return { ...out, [as]: value }
  }
  for (const [name, args] of Object.entries(base)) {
    const op = getOp(name)!
    add('as given', name, args)
    for (const k of taskIdNames().filter((n) => n !== 'id')) add(`id as ${k}`, name, under(args, 'id', k, own))
    for (const key of Object.keys(op.input)) {
      if (key === 'id' || !Object.hasOwn(SAMPLE_VALUES, key) && key !== 'phase') continue
      const value = key === 'phase' ? 'COMPLETE' : SAMPLE_VALUES[key]
      for (const s of spellingsOf(key).filter((n) => n !== key)) add(`${key} as ${s}`, name, under(args, key, s, value))
    }
    for (const [key, names] of Object.entries(OTHER_NAMES)) {
      if (!Object.hasOwn(op.input, key) || names.notOn?.includes(name)) continue
      for (const r of names.read) add(`${key} as ${r}`, name, under(args, key, r, SAMPLE_VALUES[key] ?? 'x'))
    }
    for (const r of op.renamedInput ?? []) if (!r.from.includes('[]')) add(`${r.to} under its old name ${r.from}`, name, under(args, r.to, r.from, 'Shipped it'))
    for (const r of op.retiredInput ?? []) if (!r.includes('[]')) add(`with the retired ${r}`, name, { ...args, [r]: 'old words' })
    add('with a call id and a whole-answer mark', name, { ...args, [CALL_ID_ARG]: 'oc-closesample0001_01', [FULL_ARG]: true })
    add('with a key it reads as nothing', name, { ...args, colour: 'red' })
    add('with a misspelt key', name, { ...args, reslt: 'x' })
    add('with two names of its id, one another task', name, { ...under(args, 'id', 'task_id', own), taskId: other })
    add('of the other task', name, { ...args, id: other })
    add('by a start of its id', name, { ...args, id: own.slice(0, 6) })
  }
  add('to another phase', 'task_update', { id: own, phase: 'IN_PROGRESS' })
  add('of a title only', 'task_update', { id: own, title: 'Renamed' })
  add('with status done (no key of task_update)', 'task_update', { id: own, status: 'done' })
  add('to a phase spelt in lower case', 'task_update', { id: own, phase: 'complete' })

  for (const s of spellingsOf('ids')) add(`ids as ${s}`, 'task_complete_bulk', { [s]: [other, own] })
  add('of its own id with spaces', 'task_complete_bulk', { ids: [other, ` ${own} `] })
  add('of its own id twice', 'task_complete_bulk', { ids: [own, other, own] })
  add('of the other only', 'task_complete_bulk', { ids: [other] })
  add('under another subject name', 'task_complete_bulk', { task_ids: [own] })

  for (const s of spellingsOf('updates')) add(`updates as ${s}`, 'task_update_bulk', { [s]: [{ id: other, title: 'x' }, { id: own, phase: 'COMPLETE' }] })
  add('with a row under another id name (a strict item)', 'task_update_bulk', { updates: [{ task_id: own, phase: 'COMPLETE' }] })
  add('with a row spelling phase otherwise (a strict item)', 'task_update_bulk', { updates: [{ id: own, Phase: 'COMPLETE' }] })
  for (const r of getOp('task_update_bulk')!.retiredInput ?? []) {
    const key = r.replace(/^updates\[\]\./, '')
    add(`with the retired ${r}`, 'task_update_bulk', { updates: [{ id: own, phase: 'COMPLETE', [key]: 'old words' }] })
  }
  add('of another row only', 'task_update_bulk', { updates: [{ id: own, title: 'x' }, { id: other, phase: 'COMPLETE' }] })
  add('of two rows of its own', 'task_update_bulk', { updates: [{ id: own, phase: 'COMPLETE' }, { id: own, phase: 'COMPLETE', title: 'y' }] })
  return out
}

/**
 * What the op executor makes of a sample: the task references it closes, or null when it refuses
 * the call. executeOp takes the call id and the whole-answer mark out first, then parseOpArgs reads
 * the rest; a bulk handler trims each id.
 */
export function executorCloses(name: string, raw: Record<string, unknown>): string[] | null {
  const given = { ...raw }
  delete given[CALL_ID_ARG]
  delete given[FULL_ARG]
  const r = parseOpArgs(getOp(name)!, given)
  if (!r.ok) return null
  const a = r.args
  if (name === 'task_complete') return [String(a.id)]
  if (name === 'task_update') return a.phase === 'COMPLETE' ? [String(a.id)] : []
  if (name === 'task_complete_bulk') return (a.ids as string[]).map((s) => s.trim()).filter(Boolean)
  if (name === 'task_update_bulk') return (a.updates as Array<Record<string, unknown>>).filter((u) => u.phase === 'COMPLETE').map((u) => String(u.id))
  throw new Error(`no reading of ${name}`)
}
