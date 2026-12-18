/**
 * Every hidden line a chat shows says whether the seen by the model
 * (web/src/components/sessions/hidden-line-reach.ts, experiment chat_hidden_parts).
 *
 * 2026-12-18, the user, on a fold that read "Claude Code: 3 bookkeeping lines ·
 * attachment:output_style, api-request-blob, api-request", translated: "categorize them: which
 * ones the model sees and which it does not". The first of the three goes to the model each turn;
 * the other two are the engine's own records, and nothing on the screen told them apart.
 *
 * The class: a hidden line whose reach is left to be guessed. These fail when a new member
 * appears: a transcript line type the parser learns, an attachment type or a system subtype
 * Walnut gets words for, a kind of aside the parser makes, each with no decision here. A kind
 * Walnut never read stays "not known", said in words, never a guess.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { KNOWN_TRANSCRIPT_LINE_TYPES } from '../../src/core/transcript-line-types.js'
import { asideLine } from '../../web/src/components/sessions/hidden-asides-model'
import {
  ATTACHMENTS_SEEN, ATTACHMENTS_UNSEEN, HOOK_SUCCESS_EVENTS_SEEN, REACH_ORDER, REACH_WORDS, STATE_LINES_UNSEEN, asideReach, stateLineReach,
} from '../../web/src/components/sessions/hidden-line-reach'
import type { HistoryAside } from '../../web/src/types/session'

const ROOT = path.resolve(__dirname, '../..')
const E = 'Claude Code'
const WORDS = fs.readFileSync(path.join(ROOT, 'web/src/components/sessions/hidden-line-words.ts'), 'utf8')
const PARSER = fs.readFileSync(path.join(ROOT, 'src/core/history-parse.ts'), 'utf8')

/** The keys of one table in hidden-line-words.ts, as written. */
function tableKeys(name: string): string[] {
  const start = WORDS.indexOf(`const ${name}:`)
  expect(start, name).toBeGreaterThan(-1)
  const body = WORDS.slice(start, WORDS.indexOf('\n};', start))
  return [...body.matchAll(/^ {2}(?:'([^']+)'|([\w]+)):/gm)].map((m) => m[1] ?? m[2]!)
}

describe('the lines of the user\'s screenshot are told apart', () => {
  it('the reply style goes to the model; the request and its copy do not', () => {
    expect(stateLineReach('attachment:output_style')).toBe('seen')
    expect(stateLineReach('api-request-blob')).toBe('unseen')
    expect(stateLineReach('api-request')).toBe('unseen')
  })

  it('the fold names them in two groups, what the model sees first, and opens to the same groups', () => {
    const fold = asideLine({
      who: 'engine', kind: 'lines', text: 'api-request-blob, attachment:output_style, api-request', count: 3,
      lines: [
        { name: 'api-request-blob', text: '', size: 2143 },
        { name: 'attachment:output_style', text: '{"attachment":{"type":"output_style","style":"Concise"}}' },
        { name: 'api-request', text: '{"id":"r-1"}' },
      ],
    }, E)
    expect(fold.label).toBe('Claude Code: 3 bookkeeping lines')
    expect(fold.detail).toBe('seen by the model: attachment:output_style · not seen by the model: api-request-blob, api-request')
    expect(fold.reach).toBeUndefined()
    expect(fold.items!.map((i) => (typeof i === 'string' ? i : 'heading' in i ? `# ${i.heading}` : i.name))).toEqual([
      '# Seen by the model (1)', 'attachment:output_style',
      '# Not seen by the model (2)', 'api-request-blob', 'api-request',
    ])
    expect(fold.about).toMatch(/grouped by whether the model sees the line itself/)
  })
})

describe('every kind of bookkeeping line has a reach', () => {
  it('each transcript line type the parser knows is decided', () => {
    // user and assistant lines are the conversation itself; an attachment is told by its type and a
    // system line with an id by its subtype (below); a line with no type at all is an older format nobody read.
    for (const type of KNOWN_TRANSCRIPT_LINE_TYPES) {
      if (type === 'user' || type === 'assistant' || type === 'attachment') continue
      expect(stateLineReach(type), type).toBe('unseen')
    }
    expect(stateLineReach('attachment')).toBe('unknown')
    expect(stateLineReach('untyped')).toBe('unknown')
  })

  it('each line Walnut has words for is decided', () => {
    const names = tableKeys('STATE_LINE_WORDS')
    expect(names).toEqual(expect.arrayContaining(['api-request', 'last-prompt', 'queue-operation:remove', 'attachment', 'untyped']))
    for (const name of names) {
      if (name === 'attachment' || name === 'untyped') continue
      expect(stateLineReach(name), name).toBe('unseen')
    }
  })

  it('each attachment type Walnut has words for is in one of the two lists, and no type is in both', () => {
    const types = tableKeys('ATTACHMENT_WORDS')
    expect(types.length).toBeGreaterThan(30)
    for (const type of types) {
      if (type === 'hook_success') continue
      expect(ATTACHMENTS_SEEN.has(type) || ATTACHMENTS_UNSEEN.has(type), type).toBe(true)
    }
    expect([...ATTACHMENTS_SEEN].filter((t) => ATTACHMENTS_UNSEEN.has(t))).toEqual([])
    expect(ATTACHMENTS_SEEN.has('hook_success') || ATTACHMENTS_UNSEEN.has('hook_success')).toBe(false)
  })

  it('a hook that passed is told by the moment it ran: its output goes to the model only from a session start or a prompt', () => {
    const hook = (event: string, content = '"content":"ok",') => `{"attachment":{"type":"hook_success","hookName":"${event}:x","toolUseID":"t","hookEvent":"${event}",${content}"stdout":""}}`
    for (const event of HOOK_SUCCESS_EVENTS_SEEN) expect(stateLineReach('attachment:hook_success', hook(event)), event).toBe('seen')
    for (const event of ['PreToolUse', 'PostToolUse', 'Stop']) expect(stateLineReach('attachment:hook_success', hook(event)), event).toBe('unseen')
    // A hook that printed nothing sends nothing, whenever it ran: 70 of the 86 session-start hooks of one real session.
    expect(stateLineReach('attachment:hook_success', hook('SessionStart', '"content":"",'))).toBe('unseen')
    // Its fields were not kept, or were cut before its output: not guessed.
    expect(stateLineReach('attachment:hook_success')).toBe('unknown')
    expect(stateLineReach('attachment:hook_success', hook('SessionStart', ''))).toBe('unknown')
  })

  it('a kind of a later version is not known, said so in words', () => {
    expect(stateLineReach('attachment:kind_of_a_later_version')).toBe('unknown')
    expect(stateLineReach('type-of-a-later-version')).toBe('unknown')
    // A queue change of a later version is still the queue's: the engine's own table.
    expect(stateLineReach('queue-operation:later')).toBe('unseen')
    expect(stateLineReach('constructor')).toBe('unknown')
    const fold = asideLine({ who: 'engine', kind: 'lines', text: 'type-of-a-later-version, mode', count: 2, lines: [{ name: 'type-of-a-later-version', text: '{}' }, { name: 'mode', text: '{"mode":"normal"}' }] }, E)
    expect(fold.detail).toBe('not seen by the model: mode · not known: type-of-a-later-version')
    expect(fold.items!.filter((i) => typeof i !== 'string' && 'heading' in i)).toEqual([
      { heading: 'Not seen by the model (1)', reach: 'unseen' },
      { heading: 'Not known whether the model sees these (1)', reach: 'unknown' },
    ])
  })

  it('a count of lines the parse did not keep is told by name, and one name can stand in two groups', () => {
    // Two hook outputs kept (one of each kind) and one more only counted: three groups, each with its own count.
    const hook = (event: string) => ({ name: 'attachment:hook_success', text: `{"attachment":{"type":"hook_success","hookEvent":"${event}","content":"ok"}}` })
    const fold = asideLine({ who: 'engine', kind: 'lines', text: 'attachment:hook_success ×3, last-prompt ×2', count: 5, lines: [hook('SessionStart'), hook('PostToolUse'), { name: 'last-prompt', text: '{"leafUuid":"u"}' }] }, E)
    expect(fold.detail).toBe('seen by the model: attachment:hook_success · not seen by the model: attachment:hook_success, last-prompt ×2 · not known: attachment:hook_success')
    // No line's fields kept (an older parse): still grouped, by name alone.
    expect(asideLine({ who: 'engine', kind: 'lines', text: 'attachment:output_style ×2, last-prompt', count: 3 }, E).detail).toBe('seen by the model: attachment:output_style ×2 · not seen by the model: last-prompt')
  })
})

describe('every line of its own has a reach', () => {
  it('each kind of aside the parser makes is decided', () => {
    const made = [
      ...[...PARSER.matchAll(/\b(?:noteAside|noteDropped|historyAside)\('(engine|walnut)', '([\w:-]+)'/g)].map((m) => ({ who: m[1] as 'engine' | 'walnut', kind: m[2]! })),
      ...[...PARSER.matchAll(/who: '(engine|walnut)', kind: '([\w:-]+)'/g)].map((m) => ({ who: m[1] as 'engine' | 'walnut', kind: m[2]! })),
    ]
    expect(made.length).toBeGreaterThan(5)
    for (const a of made) {
      // A count of bookkeeping lines is told line by line, and a count of lines not kept holds nothing to tell.
      if (a.kind === 'lines' || a.kind === 'more') { expect(asideReach(a), a.kind).toBeUndefined(); continue }
      expect(asideReach(a), `${a.who} ${a.kind}`).not.toBe('unknown')
    }
  })

  it('each system subtype Walnut has words for is decided: only a slash command\'s output goes to the model', () => {
    const subs = tableKeys('SYSTEM_LINE_WORDS')
    expect(subs).toEqual(expect.arrayContaining(['stop_hook_summary', 'turn_duration', 'local_command']))
    for (const sub of subs) expect(asideReach({ who: 'engine', kind: `system:${sub}` }), sub).toBe(sub === 'local_command' ? 'seen' : 'unseen')
    expect(asideReach({ who: 'engine', kind: 'system:turn_retry' })).toBe('unseen')
    // A slash command's output kept for the screen alone is dropped before a request.
    expect(asideReach({ who: 'engine', kind: 'system:local_command', text: '{"subtype":"local_command","content":"x","isDisplayOnly":true}' })).toBe('unseen')
  })

  it('each kind of Walnut\'s own that has words is decided; one of a later version is not known', () => {
    for (const kind of tableKeys('WALNUT_ASIDE_WORDS')) expect(asideReach({ who: 'walnut', kind }), kind).toBe('seen')
    expect(asideReach({ who: 'walnut', kind: 'kind-of-a-later-version' })).toBe('unknown')
    expect(asideReach({ who: 'engine', kind: 'kind-of-a-later-version' })).toBe('unknown')
  })

  it('the line carries its reach, and every reach has words', () => {
    const asides: HistoryAside[] = [
      { who: 'engine', kind: 'system:stop_hook_summary', text: '{"subtype":"stop_hook_summary","hookCount":2}' },
      { who: 'engine', kind: 'cli-line', text: '<task-notification>\n</task-notification>' },
      { who: 'engine', kind: 'rewound', text: 'first', count: 4 },
      { who: 'walnut', kind: 'note', text: 'a note' },
    ]
    expect(asides.map((a) => asideLine(a, E).reach)).toEqual(['unseen', 'seen', 'unseen', 'seen'])
    for (const reach of REACH_ORDER) {
      expect(REACH_WORDS[reach].tag, reach).toMatch(/model/)
      expect(REACH_WORDS[reach].heading, reach).toMatch(/model/)
    }
    expect(STATE_LINES_UNSEEN.has('api-request')).toBe(true)
  })
})
