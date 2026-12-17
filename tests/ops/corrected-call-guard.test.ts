/**
 * Guard: the call a thread refusal offers is never the call that was just refused
 * (src/ops/thread-corrected-call.ts). 2026-12-17: a node sent thread_update with close and close_why,
 * was refused not_reacted, and "The call that goes through" was its own call with close_why again;
 * sent again, it was refused the same way. The old chain added each refusal's field whether or not
 * the caller had sent it.
 *
 * Every row of CORRECTIONS is walked here, read from the source's own table: with the bare call, with
 * each field the row adds already given, and with all of them given. Whatever is offered must be
 * another call (another op, a field the call did not carry, or one of its fields left out); when
 * nothing is, the words name no call that goes through and say the same call is refused again. The
 * check of "another call" below is this test's own, not the source's rule. A new row with no refusal
 * listed here fails, and so does a second place in src/ that writes the words itself.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { CORRECTIONS, withCorrectedCall, type Correction } from '../../src/ops/thread-corrected-call.js'
import { FINISHED_DOOR, HIS_DECISION_WORDS, OTHER_NODE_WORDS } from '../../src/core/org/thread-node-close.js'
import { USER_KINDS } from '../../src/core/org/user-kind.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const GOES = 'The call that goes through: '
/** What the words say when nothing is left to offer (with or without the fields the call already carries). */
// A row may add what the caller does instead (same_ask: leave the ask to the task that holds it).
const SAME_AGAIN = /[Tt]he same call again is refused the same way\.( Leave the ask to that task and keep this thread working\.)?$/
const ID = 'th-0c0c0c'

interface Refusal { op: string; code: string; status: number; message: string; args: Record<string, unknown> }

/** One refusal each row reads, with the smallest call that meets it. Invented garden data. */
const REFUSALS: Record<string, Refusal> = {
  user_kind: { op: 'thread_update', code: 'user_kind', status: 409, message: 'Not handed to the user: name which kind it is with user_kind (one of: spending (it costs money)) and user_kind_why.', args: { id: ID, state: 'needs', reply: 'Canes or netting for the peas?' } },
  options: { op: 'thread_update', code: 'needs_options', status: 409, message: 'This thread asks him to pick among choices with no options.', args: { id: ID, state: 'needs', reply: 'Canes or netting for the peas?' } },
  summary: { op: 'thread_update', code: 'user_kind', status: 409, message: 'Not handed to the user: the card has no summary, so it hides all below its first line.', args: { id: ID, state: 'needs' } },
  readable: { op: 'thread_update', code: 'nothing_to_read', status: 409, message: `Thread ${ID} would stand answered with nothing for him to read.`, args: { id: ID, state: 'answered' } },
  finished_door: { op: 'thread_update', code: 'not_reacted', status: 409, message: `Not closed: the user has not written to you since your last word in it (2026-12-10T09:00:05.000Z). ${FINISHED_DOOR}`, args: { id: ID, close: 'acked' } },
  other_node: { op: 'thread_update', code: 'not_reacted', status: 409, message: `Not closed: thread ${ID} is on the Threads of orchard-lead; ${OTHER_NODE_WORDS} (close_why). Tell it instead.`, args: { id: ID, close: 'acked', close_why: 'The canes are tied in.' } },
  his_decision: { op: 'thread_update', code: 'not_reacted', status: 409, message: `Not closed: thread ${ID} ${HIS_DECISION_WORDS} (state needs). His answer, or his words asking to close it (user_words), settles it.`, args: { id: ID, close: 'dropped', close_why: 'The peas are sown.' } },
  his_words: { op: 'thread_update', code: 'not_reacted', status: 409, message: 'Not closed: the user has not written to you since your last word in it (2026-12-10T09:00:05.000Z).', args: { id: ID, close: 'acked' } },
  same_ask: { op: 'thread_update', code: 'same_ask', status: 409, message: 'Not handed to the user: the task "Pea rows" already asks him this.', args: { id: ID, state: 'needs', reply: 'Canes or netting for the peas?' } },
  last_message: { op: 'thread_split', code: 'last_message', status: 409, message: 'A thread keeps at least one message; this one is already its own thread.', args: { id: ID, message: 'tm-0c0c0c', merge_into: 'th-0d0d0d' } },
  watched: { op: 'thread_update', code: 'watched_by_user', status: 409, message: `Thread ${ID} is watched by the user: only he unwatches or closes it.`, args: { id: ID, close: 'acked', watch: false } },
}

/** A real value for each field a row may add. */
const REAL: Record<string, unknown> = {
  user_kind: USER_KINDS[0],
  user_kind_why: 'Buying forty canes costs money he has to approve.',
  options: [{ label: 'Canes', recommended: true }, { label: 'Netting' }],
  reply: 'The peas are sown in two rows; the netting is up.',
  close_why: 'The canes are tied in.',
  user_words: 'close the pea thread now',
  same_ask_reason: 'This one is about the netting, not the canes.',
}

const KEYS = ['id', 'state', 'reply', 'close', 'close_why', 'user_words']

/** What withCorrectedCall says for `args` refused with `r`. */
function saidFor(r: Refusal, args: Record<string, unknown>): string {
  const err = Object.assign(new Error(r.message), { status: r.status, code: r.code })
  try { withCorrectedCall(r.op, args, KEYS, err) } catch (e) { return (e as Error).message }
  throw new Error('withCorrectedCall did not throw')
}

/** The JSON object that starts at `text[from]` (a `{`), by its braces outside strings. */
function objectAt(text: string, from: number): string {
  let depth = 0
  let inString = false
  for (let i = from; i < text.length; i++) {
    const c = text[i]
    if (inString) { if (c === '\\') i += 1; else if (c === '"') inString = false; continue }
    if (c === '"') inString = true
    else if (c === '{') depth += 1
    else if (c === '}') { depth -= 1; if (!depth) return text.slice(from, i + 1) }
  }
  throw new Error(`no object at ${from} in ${text}`)
}

/** Every call the words offer after "The call that goes through: ". */
function offeredIn(said: string): Array<{ op: string; args: Record<string, unknown> }> {
  const at = said.indexOf(GOES)
  if (at < 0) return []
  const rest = said.slice(at + GOES.length)
  const out: Array<{ op: string; args: Record<string, unknown> }> = []
  const call = /(thread_[a-z]+) \{/g
  for (let m = call.exec(rest); m; m = call.exec(rest)) {
    const json = objectAt(rest, m.index + m[1]!.length + 1)
    out.push({ op: m[1]!, args: JSON.parse(json) as Record<string, unknown> })
    call.lastIndex = m.index + m[1]!.length + 1 + json.length
  }
  return out
}

const empty = (v: unknown): boolean => v === undefined || v === null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length)
/** Words that stand for a value ("<one line: ...>"), anywhere in it. */
const standsIn = (v: unknown): boolean => /"<[^"]*>"/.test(JSON.stringify(v))

/**
 * This test's own reading of "the same call": the same op, the same fields, and under each field the
 * caller's value or words standing in for it. A call that only swaps a value the caller gave for
 * "<what goes here>" is the call the caller sent.
 */
function sameCall(op: string, given: Record<string, unknown>, offer: { op: string; args: Record<string, unknown> }): boolean {
  if (offer.op !== op) return false
  const had = Object.keys(given).filter((k) => !empty(given[k])).sort()
  const has = Object.keys(offer.args).filter((k) => !empty(offer.args[k])).sort()
  if (JSON.stringify(had) !== JSON.stringify(has)) return false
  return had.every((k) => JSON.stringify(given[k]) === JSON.stringify(offer.args[k]) || standsIn(offer.args[k]))
}

const addsOf = (c: Correction): string[] => [...new Set(c.offers.flatMap((o) => Object.keys(o.add ?? {})))]
const dropsOf = (c: Correction): string[] => [...new Set(c.offers.flatMap((o) => [...(o.drop ?? [])]))]

/** Every subset of `keys` but the empty one. */
function subsets(keys: string[]): string[][] {
  const out: string[][] = []
  for (let mask = 1; mask < 1 << keys.length; mask++) out.push(keys.filter((_, i) => mask & (1 << i)))
  return out
}

/** The row's refused call with `fields` already given (real values). */
function callWith(c: Correction, fields: string[]): Record<string, unknown> {
  const args: Record<string, unknown> = { ...REFUSALS[c.name]!.args }
  for (const k of fields) {
    expect(REAL[k], `a real value for ${k} (REAL)`).toBeDefined()
    args[k] = REAL[k]
  }
  return args
}

function checkSaid(c: Correction, args: Record<string, unknown>): { said: string; offered: number } {
  const r = REFUSALS[c.name]!
  const read = CORRECTIONS.find((x) => x.when({ op: r.op, code: r.code, msg: r.message, given: args }))
  expect(read?.name, `${c.name}: its refusal is read by its own row with ${JSON.stringify(args)}`).toBe(c.name)
  const said = saidFor(r, args)
  const offers = offeredIn(said)
  if (said.includes(GOES)) expect(offers.length, `${c.name}: the words after "${GOES}" hold a call: ${said}`).toBeGreaterThan(0)
  for (const o of offers) {
    expect(sameCall(r.op, args, o), `${c.name}: offered the refused call again.\n  sent:    ${r.op} ${JSON.stringify(args)}\n  offered: ${o.op} ${JSON.stringify(o.args)}`).toBe(false)
  }
  if (!offers.length && c.offers.length) {
    expect(said, `${c.name}: nothing to offer says so`).toMatch(SAME_AGAIN)
    expect(said).not.toContain(GOES)
  }
  return { said, offered: offers.length }
}

describe('the call a thread refusal offers is never the refused call', () => {
  it('every row of CORRECTIONS has a refusal walked here, and nothing else is listed', () => {
    expect(CORRECTIONS.map((c) => c.name).sort()).toEqual(Object.keys(REFUSALS).sort())
    expect(new Set(CORRECTIONS.map((c) => c.name)).size).toBe(CORRECTIONS.length)
  })

  it.each(CORRECTIONS.map((c) => [c.name, c] as const))('%s: the bare call is offered another call, or none where the row offers none', (_name, c) => {
    const { said, offered } = checkSaid(c, REFUSALS[c.name]!.args)
    if (c.offers.length) expect(offered, said).toBeGreaterThan(0)
    else expect(said).not.toContain(GOES)
  })

  it.each(CORRECTIONS.filter((c) => addsOf(c).length).map((c) => [c.name, c] as const))('%s: with what it adds already given, the refused call is never offered again', (_name, c) => {
    const adds = addsOf(c)
    for (const fields of subsets(adds)) checkSaid(c, callWith(c, fields))
    // All of it given, and nothing left that an offer could leave out: nothing goes through, and the words say so.
    const full = callWith(c, adds)
    const { said, offered } = checkSaid(c, full)
    if (!dropsOf(c).some((k) => full[k] !== undefined) && !c.offers.some((o) => o.op !== undefined)) {
      expect(offered, said).toBe(0)
      for (const k of adds) expect(said, `${c.name} names ${k} as carried`).toContain(k)
    }
  })

  it('a row that only leaves fields out offers nothing when the call has none of them', () => {
    // A place in Closed is its close (threads-store.ts patchThread): the call names neither watch nor close.
    const c = CORRECTIONS.find((x) => x.name === 'watched')!
    const { said, offered } = checkSaid(c, { id: ID, place: 'closed', place_why: 'The peas are sown.' })
    expect(offered).toBe(0)
    expect(said).toMatch(SAME_AGAIN)
    // The call names no close, so the words say which of its fields is one.
    expect(said).toContain('A place in Closed is a close')
    expect(checkSaid(c, { id: ID, close: 'acked' }).said).not.toContain('A place in Closed')
  })

  it('same_ask with its reason given: no call is offered, and the other way out is still said', () => {
    const c = CORRECTIONS.find((x) => x.name === 'same_ask')!
    const { said, offered } = checkSaid(c, callWith(c, addsOf(c)))
    expect(offered).toBe(0)
    expect(said).toContain('Leave the ask to that task and keep this thread working.')
  })

  it('the reported call: close and close_why refused through the reaction path is not sent back as it was', () => {
    const r = REFUSALS.finished_door!
    const sent = { id: ID, close: 'acked', close_why: 'The canes are tied in.' }
    const said = saidFor(r, sent)
    for (const o of offeredIn(said)) expect(sameCall(r.op, sent, o), said).toBe(false)
    // What is still offered adds his words; the door it already took is not named again.
    expect(offeredIn(said).map((o) => Object.keys(o.args).sort())).toEqual([['close', 'close_why', 'id', 'user_words']])
    const both = saidFor(r, { ...sent, user_words: 'close the pea thread now' })
    expect(both).not.toContain(GOES)
    expect(both).not.toContain(FINISHED_DOOR)
    expect(both).toContain('close_why, user_words')
  })

  it('the words are written in one place only', () => {
    const hits: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name) && fs.readFileSync(p, 'utf-8').includes(GOES.trim())) hits.push(path.relative(ROOT, p))
      }
    }
    walk(path.join(ROOT, 'src'))
    expect(hits).toEqual(['src/ops/thread-corrected-call.ts'])
  })
})
