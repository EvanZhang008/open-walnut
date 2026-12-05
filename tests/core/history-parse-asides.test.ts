/**
 * The transcript's lines no chat draws are kept beside the row they stand before (`asides`,
 * lib/raw-reply.ts HistoryAside), for a chat that draws hidden parts (experiment chat_hidden_parts;
 * 2026-12-05, the user: the engine's own lines too, with a choice of everything or only Walnut's).
 * A raw field: every reader but the raw read gets rows without it.
 */
import { describe, expect, it } from 'vitest'
import { KNOWN_TRANSCRIPT_LINE_TYPES } from '../../src/core/transcript-line-types.js'
import { parseSessionMessages } from '../../src/core/history-parse.js'
import { ASIDES_PER_ROW_MAX, ASIDE_KIND_MAX, ASIDE_SYSTEM_TEXT_MAX, ASIDE_TEXT_MAX, findLeakedRawField, withWholeAssistantRawText, withoutAssistantRawText, withoutRowAsides } from '../../src/lib/raw-reply.js'
import { HIDDEN_FROM_CHAT_MARK } from '../../src/lib/hidden-from-chat.js'

const base = { sessionId: 's-asides', cwd: '/w', version: '2.1.300' }
const at = (n: number) => `2026-12-05T10:00:${String(n).padStart(2, '0')}.000Z`
const user = (uuid: string, n: number, parent: string | null, content: string, more: object = {}) => ({ type: 'user', uuid, parentUuid: parent, timestamp: at(n), ...base, message: { role: 'user', content }, ...more })
const reply = (uuid: string, n: number, parent: string, id: string, text: string) => ({ type: 'assistant', uuid, parentUuid: parent, timestamp: at(n), ...base, message: { id, role: 'assistant', content: [{ type: 'text', text }] } })
const system = (uuid: string, n: number, parent: string, subtype: string, more: object = {}) => ({ type: 'system', uuid, parentUuid: parent, timestamp: at(n), ...base, subtype, ...more })
const parse = (lines: Array<object | string>) => parseSessionMessages(lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n')
const REQUEST_COPY = '{"type":"api-request-blob","message":{"role":"user","content":"a copy of the request"}}'

describe('the engine\'s other lines are counted by kind, never kept', () => {
  const rows = parse([
    user('u-1', 0, null, 'how are the beds?'),
    { type: 'attachment', attachment: { type: 'output_style', content: 'a long instruction the model reads' } },
    { type: 'attachment', attachment: { type: 'output_style', content: 'again' } },
    { type: 'last-prompt', lastPrompt: 'how are the beds?' },
    REQUEST_COPY,
    reply('a-1', 1, 'u-1', 'msg_1', 'Both settled.'),
  ])

  it('one aside names each kind with its count, in the order first met, with no content', () => {
    expect(rows[1]!.asides).toEqual([{ who: 'engine', kind: 'lines', text: 'attachment:output_style \u00d72, last-prompt, api-request-blob', count: 4 }])
    expect(JSON.stringify(rows)).not.toContain('a long instruction')
  })
})

describe('the lines no chat draws stand beside the row after them', () => {
  const rows = parse([
    user('u-1', 0, null, 'how are the beds?'),
    REQUEST_COPY, REQUEST_COPY, REQUEST_COPY,
    reply('a-1', 1, 'u-1', 'msg_1', 'Both settled.'),
    system('s-1', 2, 'a-1', 'stop_hook_summary', { hookCount: 2, hookInfos: [{ command: 'check-reply' }], preventedContinuation: false }),
    system('s-2', 3, 's-1', 'turn_duration', { durationMs: 136000 }),
    user('u-2', 4, 's-2', 'and the roses?'),
    reply('a-2', 5, 'u-2', 'msg_2', 'Pruned.'),
    system('s-3', 6, 'a-2', 'turn_duration', { durationMs: 2000 }),
  ])

  it('the rows a chat draws are the same rows as ever', () => {
    expect(rows.map((r) => [r.role, r.text])).toEqual([['user', 'how are the beds?'], ['assistant', 'Both settled.'], ['user', 'and the roses?'], ['assistant', 'Pruned.']])
  })

  it('the copies of a request are one aside that counts them, before the reply they were sent for', () => {
    expect(rows[1]!.asides).toEqual([{ who: 'engine', kind: 'lines', text: 'api-request-blob \u00d73', count: 3 }])
  })

  it('a turn\'s end lines stand before the next message, as their own fields, in order', () => {
    expect(rows[2]!.asides).toEqual([
      { who: 'engine', kind: 'system:stop_hook_summary', text: JSON.stringify({ subtype: 'stop_hook_summary', hookCount: 2, hookInfos: [{ command: 'check-reply' }], preventedContinuation: false }) },
      { who: 'engine', kind: 'system:turn_duration', text: JSON.stringify({ subtype: 'turn_duration', durationMs: 136000 }) },
    ])
  })

  it('what nothing follows stays with the last row, marked after', () => {
    expect(rows[3]!.asides).toEqual([{ who: 'engine', kind: 'system:turn_duration', text: JSON.stringify({ subtype: 'turn_duration', durationMs: 2000 }), after: true }])
    expect(rows[0]!.asides).toBeUndefined()
  })

  it('a system line the chat shows is a row, never an aside too', () => {
    const shown = parse([user('u-1', 0, null, 'hi'), system('s-1', 1, 'u-1', 'api_error', { error: { message: 'overloaded' } }), reply('a-1', 2, 's-1', 'msg_1', 'Hello.')])
    expect(shown.map((r) => r.role)).toEqual(['user', 'system', 'assistant'])
    expect(shown.every((r) => !r.asides)).toBe(true)
  })
})

describe('a note for the model alone, a background task\'s notice, a long line', () => {
  it('the note stands before the rewrite it asked for, as Walnut\'s', () => {
    const note = `Stop hook feedback:\n${HIDDEN_FROM_CHAT_MARK} Write the reply again in the language the user's Reply language setting asks for.`
    const rows = parse([
      user('u-1', 0, null, 'how did it go?'),
      reply('a-1', 1, 'u-1', 'msg_1', 'It went out at ten.'),
      user('f-1', 2, 'a-1', note, { isMeta: true }),
      reply('a-2', 3, 'f-1', 'msg_2', 'Rewritten reply.'),
    ])
    const rewrite = rows.at(-1)!
    expect(rewrite.text).toBe('Rewritten reply.')
    expect(rewrite.sentBack).toBe('It went out at ten.')
    expect(rewrite.asides).toEqual([{ who: 'walnut', kind: 'note', text: note }])
  })

  it('a background task\'s notice is the engine\'s line, cut at the cap with its whole length kept', () => {
    const notice = `<task-notification>\n<task-id>b1</task-id>\n<result>${'x'.repeat(ASIDE_TEXT_MAX * 2)}</result>\n</task-notification>`
    const rows = parse([user('u-1', 0, null, 'run it'), reply('a-1', 1, 'u-1', 'msg_1', 'Started.'), user('n-1', 2, 'a-1', notice), reply('a-2', 3, 'n-1', 'msg_2', 'It finished.')])
    expect(rows.map((r) => r.text)).toEqual(['run it', 'Started.', 'It finished.'])
    const aside = rows.at(-1)!.asides![0]!
    expect(aside).toMatchObject({ who: 'engine', kind: 'cli-line', cut: notice.length })
    expect(aside.text).toBe(notice.slice(0, ASIDE_TEXT_MAX))
  })

  it('a system line is cut shorter: every turn writes one', () => {
    const rows = parse([user('u-1', 0, null, 'hi'), reply('a-1', 1, 'u-1', 'msg_1', 'Hello.'), system('s-1', 2, 'a-1', 'stop_hook_summary', { hookInfos: [{ command: 'c'.repeat(ASIDE_SYSTEM_TEXT_MAX * 2) }] })])
    const aside = rows.at(-1)!.asides![0]!
    expect(aside.text).toHaveLength(ASIDE_SYSTEM_TEXT_MAX)
    expect(aside.cut).toBeGreaterThan(ASIDE_SYSTEM_TEXT_MAX * 2)
  })

  it('a transcript with nothing left out has no asides at all', () => {
    const rows = parse([user('u-1', 0, null, 'hi'), reply('a-1', 1, 'u-1', 'msg_1', 'Hello.')])
    expect(rows.every((r) => !('asides' in r))).toBe(true)
  })
})

describe('only the raw read serves them', () => {
  const rows = parse([user('u-1', 0, null, 'hi'), reply('a-1', 1, 'u-1', 'msg_1', 'Hello.\nFOR_USER_STATE: answered'), system('s-1', 2, 'a-1', 'turn_duration', { durationMs: 5 }), user('u-2', 3, 's-1', 'more')])

  it('every other reader gets the rows without them, the row a copy', () => {
    const read = withoutAssistantRawText(rows)
    expect(read.every((r) => !('asides' in r))).toBe(true)
    expect(read.map((r) => r.text)).toEqual(rows.map((r) => r.text))
    expect(rows.at(-1)!.asides).toHaveLength(1)
    expect(findLeakedRawField({ messages: read }, false)).toBeUndefined()
    expect(findLeakedRawField({ messages: rows.map(({ rawTail, ...r }) => { void rawTail; return r }) }, false)).toBe('$.messages[2].asides')
  })

  it('the raw read keeps them only when told to, on a person\'s row too', () => {
    const raw = withWholeAssistantRawText(rows, { asides: true })
    expect(raw.at(-1)!.role).toBe('user')
    expect(raw.at(-1)!.asides).toEqual([{ who: 'engine', kind: 'system:turn_duration', text: JSON.stringify({ subtype: 'turn_duration', durationMs: 5 }) }])
    expect(findLeakedRawField({ messages: raw }, { asides: true })).toBeUndefined()
    // Said nothing (a second caller, the experiment off): the reply as written stays, the asides go.
    const bare = withWholeAssistantRawText(rows)
    expect(bare.every((r) => !('asides' in r))).toBe(true)
    expect(bare.some((r) => r.rawText?.includes('FOR_USER_STATE'))).toBe(true)
    // ...and the strict scan of a raw answer names an aside served with the experiment off, on any shape of object.
    expect(findLeakedRawField({ messages: raw }, true)).toBe('$.messages[2].asides')
    expect(findLeakedRawField({ page: [{ msgId: 'm', asides: [] }] }, false)).toBe('$.page[0].asides')
  })

  it('rows that leave for a reader with no filter of its own lose them and keep their raw text', () => {
    const out = withoutRowAsides(rows)
    expect(out.every((r) => !('asides' in r))).toBe(true)
    expect(out.map((r) => r.rawTail)).toEqual(rows.map((r) => r.rawTail))
    expect(withoutRowAsides(out)).toBe(out)
  })

  it('rows with asides alone (no reply hid a line) still lose them', () => {
    const plain = parse([user('u-1', 0, null, 'hi'), reply('a-1', 1, 'u-1', 'msg_1', 'Hello.'), system('s-1', 2, 'a-1', 'turn_duration', { durationMs: 5 })])
    expect(plain.at(-1)!.asides).toHaveLength(1)
    expect(withoutAssistantRawText(plain).every((r) => !('asides' in r))).toBe(true)
  })
})

describe('the order and the bounds of what a row keeps', () => {
  it('a message the rows leave out stands before the state lines written after it', () => {
    const rows = parse([
      user('u-1', 0, null, 'how are the beds?'),
      reply('a-1', 1, 'u-1', 'msg_1', 'Both settled.'),
      { type: 'user', uuid: 'n-1', parentUuid: 'a-1', timestamp: at(2), ...base, message: { role: 'user', content: '<task-notification>\n<task-id>b1</task-id>\n</task-notification>' } },
      { type: 'last-prompt', lastPrompt: 'x' },
      REQUEST_COPY,
      reply('a-2', 3, 'n-1', 'msg_2', 'The run is done.'),
    ])
    expect(rows.at(-1)!.asides!.map((a) => a.kind)).toEqual(['cli-line', 'lines'])
  })

  it('a row keeps at most the cap, and counts the rest', () => {
    const many = Array.from({ length: ASIDES_PER_ROW_MAX + 5 }, (_, n) => system(`s-${n}`, 2 + n, 'a-1', 'turn_duration', { durationMs: n }))
    const rows = parse([user('u-1', 0, null, 'hi'), reply('a-1', 1, 'u-1', 'msg_1', 'Hello.'), ...many])
    const asides = rows.at(-1)!.asides!
    expect(asides).toHaveLength(ASIDES_PER_ROW_MAX)
    expect(asides.at(-1)).toEqual({ who: 'engine', kind: 'more', text: '', count: 6, after: true })
  })

  it('a kind taken from the transcript is cut to a short name', () => {
    const rows = parse([user('u-1', 0, null, 'hi'), reply('a-1', 1, 'u-1', 'msg_1', 'Hello.'), system('s-1', 2, 'a-1', 'x'.repeat(300))])
    expect(rows.at(-1)!.asides![0]!.kind).toHaveLength(ASIDE_KIND_MAX)
  })
})

describe('each kind the rows leave out is kept beside a row', () => {
  it('a rewound branch is one aside where it stood, counting its lines, with its first message', () => {
    const rows = parseSessionMessages([
      user('u-1', 0, null, 'first ask'), reply('a-1', 1, 'u-1', 'msg_1', 'First answer.'),
      user('x-1', 2, 'a-1', 'try the other bed'), reply('x-2', 3, 'x-1', 'msg_x', 'Abandoned answer.'),
      user('u-2', 4, 'a-1', 'second ask'), reply('a-2', 5, 'u-2', 'msg_2', 'Second answer.'),
      user('y-1', 6, 'a-2', 'a dead tail'),
    ].map((l) => JSON.stringify(l)).join('\n') + '\n', { chainFilter: { deadUuids: new Set(['x-1', 'x-2', 'y-1']) } } as never)
    expect(rows.map((r) => r.text)).toEqual(['first ask', 'First answer.', 'second ask', 'Second answer.'])
    expect(rows[2]!.asides).toEqual([{ who: 'engine', kind: 'rewound', text: 'try the other bed', count: 2 }])
    expect(rows[3]!.asides).toEqual([{ who: 'engine', kind: 'rewound', text: 'a dead tail', after: true }])
  })

  it('Walnut\'s old cache warm-up and the reply to it are Walnut\'s, before the next message', () => {
    const rows = parse([
      user('u-1', 0, null, 'first ask'), reply('a-1', 1, 'u-1', 'msg_1', 'First answer.'),
      user('w-1', 2, 'a-1', '<walnut-cache-warmup>reply Ready</walnut-cache-warmup>'), reply('w-2', 3, 'w-1', 'msg_w', 'Ready.'),
      user('u-2', 4, 'w-2', 'second ask'),
    ])
    expect(rows.map((r) => r.text)).toEqual(['first ask', 'First answer.', 'second ask'])
    expect(rows[2]!.asides).toEqual([
      { who: 'walnut', kind: 'cache-warm-up', text: '<walnut-cache-warmup>reply Ready</walnut-cache-warmup>' },
      { who: 'walnut', kind: 'cache-warm-up-reply', text: 'Ready.' },
    ])
  })

  // The class: every line kind the engine writes (transcript-line-types.ts). Between a message and
  // its reply, a line of that kind makes a row or is counted beside the reply; a new kind that does
  // neither fails here until the parse keeps it or it is listed with why it cannot be seen.
  const UNSEEN: Record<string, string> = {
    user: 'a message: its own tests', assistant: 'a message: its own tests',
    system: 'a shown notice or an aside of its own kind (above)',
  }
  const lineOf = (type: string): object => ({
    type, uuid: `k-${type}`, parentUuid: 'u-1', timestamp: at(1), ...base,
    ...(type === 'attachment' ? { attachment: { type: 'output_style', content: 'x' } } : {}),
    ...(type === 'queue-operation' ? { operation: 'dequeue' } : {}),
  })
  it.each([...KNOWN_TRANSCRIPT_LINE_TYPES].filter((t) => !(t in UNSEEN)))('a %s line makes a row or is counted beside the next one', (type) => {
    const rows = parse([user('u-1', 0, null, 'hi'), lineOf(type), reply('a-1', 2, 'u-1', 'msg_1', 'Hello.')])
    const counted = rows.flatMap((r) => r.asides ?? []).filter((a) => a.kind === 'lines' && a.text.split(', ').some((name) => name.split(':')[0] === type))
    expect(rows.length > 2 || counted.length === 1, `${type}: ${JSON.stringify(rows.map((r) => [r.role, r.text, r.asides]))}`).toBe(true)
  })
})
