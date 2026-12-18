/**
 * A long stored text an agent reads back shortened can still be changed in part (ops/answer.ts
 * `partial`, lib/text-edits.ts).
 *
 * 2026-12-18: a session read a health trigger's 6,524 character prompt with trigger_list, got it
 * back cut to fit its answer ("... [Walnut cut: 1292 more characters]"), added one sentence and
 * wrote it back with trigger_update: refused (shortened_text), since storing the cut text would
 * delete the rest. The sentence was never added. trigger_update now takes prompt_edits and
 * prompt_append, and the refusal names them.
 *
 * Two guards: the round trip itself (read the long prompt as an agent does, change one sentence
 * of what it shows, write that change: it succeeds and the rest is kept), and the class: every
 * write that can change part of its text names that way when it refuses a shortened one. Which
 * writes need a partial way at all: tests/mcp/memory-write-lands.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { executeOp, getOp, listOps } from '../../../src/ops/index.js'
import { cutMark, cutTextRefusal } from '../../../src/ops/answer.js'
import { LOCAL_ORIGIN } from '../../../src/lib/caller-origin.js'
import { SHORTENED_TEXT_CODE, BAD_INPUT_CODE } from '../../../src/ops/own-refusal.js'
import { appendText, applyTextEdits } from '../../../src/lib/text-edits.js'

const ID = 'mx-health-1'
/** A long prompt: 400 distinct sentences, about 19,000 characters, past every surface's cap. */
const LONG_PROMPT = Array.from({ length: 400 }, (_, i) => `Step ${i + 1}: read check ${i + 1} and say what it found.`).join(' ')

function job(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ID, name: 'VP worker health', enabled: true, state: {},
    description: 'Checks the worker every 5 minutes and wakes the task when it stops.',
    schedule: { kind: 'every', everyMs: 300_000 },
    check: { run: 'python3 check.py', host: 'devbox', cwd: '/work', timeoutSeconds: 60 },
    executor: { type: 'session', config: { target: 'task-1', prompt: LONG_PROMPT } },
    ...over,
  }
}

/** A routines store behind fetch, as the server answers trigger_list and trigger_update. */
function store(initial: Record<string, unknown>) {
  let row = structuredClone(initial)
  const patches: unknown[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    const route = decodeURIComponent(url.pathname.replace(/^\/api(\/v1)?/, ''))
    const method = (init?.method ?? 'GET').toUpperCase()
    const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
    if (method === 'GET' && route === '/routines') return ok({ jobs: [row] })
    if (route === `/routines/${ID}` && method === 'GET') return ok({ job: row })
    if (route === `/routines/${ID}` && method === 'PATCH') {
      const patch = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      patches.push(patch)
      row = { ...row, ...patch }
      return ok({ job: row })
    }
    return new Response('{"error":"not found"}', { status: 404 })
  })
  return { patches, prompt: () => String((row.executor as { config: { prompt: string } }).config.prompt) }
}

const asAgent = (surface: 'cli' | 'mcp') => ({ origin: LOCAL_ORIGIN, callerSid: 's-1', forAgent: surface } as const)

afterEach(() => vi.restoreAllMocks())

describe('trigger_update changes part of a prompt the agent read shortened', () => {
  for (const surface of ['cli', 'mcp'] as const) {
    it(`on the ${surface} surface: read it, change one sentence it shows, add one: both succeed and the rest is kept`, async () => {
      const s = store(job())
      const read = await executeOp('trigger_list', { name: ID, full: true }, asAgent(surface))
      expect(read.ok, read.ok ? '' : read.message).toBe(true)
      const shown = String(((read as { result: { triggers: { prompt: string }[] } }).result.triggers[0]).prompt)
      // The read is cut, as it was in real use: what follows is about what an agent can do with it.
      expect(shown).toContain('[Walnut cut:')
      const sentence = 'Step 2: read check 2 and say what it found.'
      expect(shown).toContain(sentence)

      // The old way still refuses (the rest would be deleted), and now names the way that works.
      const whole = await executeOp('trigger_update', { id: ID, prompt: shown.replace(sentence, 'Step 2: changed.') }, asAgent(surface))
      expect(whole.ok).toBe(false)
      expect(whole).toMatchObject({ code: SHORTENED_TEXT_CODE })
      expect((whole as { message: string }).message).toContain('prompt_edits')
      expect((whole as { message: string }).message).toContain('prompt_append')
      expect(s.patches).toHaveLength(0)

      const changed = 'Step 2: read check 2, and when it is unswept, read the sweep log first.'
      const edit = await executeOp('trigger_update', { id: ID, prompt_edits: [{ old: sentence, new: changed }] }, asAgent(surface))
      expect(edit.ok, edit.ok ? '' : edit.message).toBe(true)
      expect(s.prompt()).toBe(LONG_PROMPT.replace(sentence, changed))
      expect(s.prompt().endsWith('Step 400: read check 400 and say what it found.')).toBe(true)

      const added = 'On an unswept item, never close the runs by hand.'
      const append = await executeOp('trigger_update', { id: ID, prompt_append: added }, asAgent(surface))
      expect(append.ok, append.ok ? '' : append.message).toBe(true)
      expect(s.prompt()).toBe(`${LONG_PROMPT.replace(sentence, changed)}\n${added}`)
      expect((append as { result: { changed: string[] } }).result.changed).toEqual(['prompt'])
      // Only the executor's prompt changed: the check, schedule and target were never sent.
      for (const p of s.patches) expect(Object.keys(p as object)).toEqual(['executor'])
      expect((s.patches.at(-1) as { executor: { config: { target: string } } }).executor.config.target).toBe('task-1')
    })
  }

  it('an edit that names no single place changes nothing and says why (bad_input)', async () => {
    const s = store(job())
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ prompt_edits: [{ old: 'Step 999: nothing', new: 'x' }] }, /is not in the prompt/],
      [{ prompt_edits: [{ old: 'read check', new: 'x' }] }, /occurs 400 times/],
      [{ prompt_edits: [{ old: 'Step 1:', new: 'A' }, { old: 'Step 999', new: 'B' }] }, /prompt_edits\[1\]\.old is not in the prompt/],
      [{ prompt: 'whole', prompt_append: 'more' }, /not both/],
      [{ prompt_append: '   ' }, /cannot be blank/],
    ]
    for (const [args, why] of cases) {
      const r = await executeOp('trigger_update', { id: ID, ...args }, asAgent('cli'))
      expect(r.ok, JSON.stringify(args)).toBe(false)
      expect(r, JSON.stringify(args)).toMatchObject({ code: BAD_INPUT_CODE })
      expect((r as { message: string }).message).toMatch(why)
    }
    expect(s.patches).toHaveLength(0)
    expect(s.prompt()).toBe(LONG_PROMPT)
  })

  it('an edit carrying the cut mark is refused as shortened text, never matched', async () => {
    const s = store(job())
    const r = await executeOp('trigger_update', { id: ID, prompt_edits: [{ old: `found. ${cutMark(9)}`, new: 'x' }] }, asAgent('cli'))
    expect(r).toMatchObject({ ok: false, code: SHORTENED_TEXT_CODE })
    expect(s.patches).toHaveLength(0)
  })

  it('a scheduled routine that starts a session takes a prompt edit too', async () => {
    const s = store(job({ check: undefined, schedule: { kind: 'cron', expr: '0 3 * * *' } }))
    const r = await executeOp('trigger_update', { id: ID, prompt_edits: [{ old: 'Step 3:', new: 'Step three:' }] }, asAgent('mcp'))
    expect(r.ok, r.ok ? '' : r.message).toBe(true)
    expect(s.prompt()).toBe(LONG_PROMPT.replace('Step 3:', 'Step three:'))
  })

  it('an older row that holds its prompt as instructions only keeps it: the part is added to it, never put in its place', async () => {
    const s = store(job({ executor: { type: 'session', config: { target: 'task-1', instructions: LONG_PROMPT } } }))
    const r = await executeOp('trigger_update', { id: ID, prompt_append: 'One more rule.' }, asAgent('cli'))
    expect(r.ok, r.ok ? '' : r.message).toBe(true)
    expect(s.prompt()).toBe(`${LONG_PROMPT}\nOne more rule.`)
  })

  it('a routine that starts no session turn says so, not that the text is missing', async () => {
    const s = store(job({ check: undefined, executor: { type: 'main-agent', config: {} } }))
    const r = await executeOp('trigger_update', { id: ID, prompt_edits: [{ old: 'Step 1:', new: 'x' }] }, asAgent('cli'))
    expect(r).toMatchObject({ ok: false, code: BAD_INPUT_CODE })
    expect((r as { message: string }).message).toMatch(/starts no session turn/)
    expect(s.patches).toHaveLength(0)
  })
})

describe('lib/text-edits', () => {
  it('board_edit still answers the first failing edit first (an earlier miss before a later bad shape)', async () => {
    const { applyBoardEdits } = await import('../../../src/core/boards/board-store.js')
    const bad = [{ old: 'missing', new: 'x' }, { old: 5, new: 'y' }] as unknown as { old: string; new: string }[]
    expect(() => applyBoardEdits('<p>a</p>', bad)).toThrow(expect.objectContaining({ code: 'board_edit_not_found', statusCode: 409, details: { index: 0 } }))
    expect(() => applyBoardEdits('<p>a</p>', [{ old: 'a', new: 'b' }, { old: 5 } as never])).toThrow(expect.objectContaining({ code: 'bad_request', statusCode: 400, details: { index: 1 } }))
    expect(() => applyBoardEdits('<p>a a</p>', [{ old: 'a', new: 'b' }])).toThrow(expect.objectContaining({ code: 'board_edit_not_unique', details: { index: 0, count: 2 } }))
  })


  it('replaces literally ($& stays $&), in order, and appends on a line of its own', () => {
    expect(applyTextEdits('a b c', [{ old: 'b', new: '$&$1' }, { old: 'c', new: 'd' }])).toBe('a $&$1 d')
    expect(appendText('one', 'two')).toBe('one\ntwo')
    expect(appendText('one\n', 'two')).toBe('one\ntwo')
    expect(appendText('', 'two')).toBe('two')
  })
})

/** Input names through which a write changes part of a stored text (tests/mcp/memory-write-lands.test.ts). */
const PART_KEY = /^(edits|[a-z]+_edits|[a-z]+_append)$/
/** Input names that carry the whole stored text. */
const WHOLE_KEY = /^(content|html|prompt|markdown|body|instructions)$/

describe('class guard: a write that can change part of its text says so when it refuses a shortened one', () => {
  // Which writes need a partial edit at all is held by tests/mcp/memory-write-lands.test.ts; this one
  // holds that the shortened_text refusal names it, or the agent only learns to read the whole again.
  it('every write with a whole text and a partial way declares it in answer.partial', () => {
    const missing: string[] = []
    for (const op of listOps()) {
      if (op.tags.readonly) continue
      const keys = Object.keys(op.input ?? {})
      if (!keys.some((k) => PART_KEY.test(k))) continue
      for (const k of keys.filter((key) => WHOLE_KEY.test(key))) if (!op.answer?.partial?.[k]) missing.push(`${op.name}.${k}`)
    }
    expect(missing, 'give the op answer.partial for that field: how to change part of it').toEqual([])
    expect(getOp('trigger_update')!.answer?.partial?.prompt).toContain('prompt_edits')
  })

  it('every declared partial edit names an input of the op, and the shortened-text refusal says it', () => {
    let declared = 0
    for (const op of listOps()) {
      for (const [field, how] of Object.entries(op.answer?.partial ?? {})) {
        declared += 1
        expect(Object.keys(op.input), `${op.name}.${field}`).toContain(field)
        const refusal = cutTextRefusal(op, { [field]: `head ${cutMark(50)}` })
        expect(refusal, `${op.name}.${field}`).toContain(how)
      }
    }
    expect(declared).toBeGreaterThanOrEqual(6)
  })
})
