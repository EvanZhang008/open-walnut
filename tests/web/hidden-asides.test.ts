/**
 * The lines a chat that shows hidden parts draws beside a row (hidden-asides-model.ts, experiment
 * chat_hidden_parts): each of the transcript's lines no chat draws as one named line, and the
 * setting that keeps only Walnut's (2026-12-05, the user, translated: a setting that picks
 * everything or only Walnut's, everything by default).
 */
import { describe, expect, it } from 'vitest'
import { STATE_LINES_SHOWN_MAX, asideDuration, asideLine as asideLineOf, asideLines as asideLinesOf, sentBackPlace } from '../../web/src/components/sessions/hidden-asides-model'
import { REACH_WORDS, stateLineReach, type ModelReach } from '../../web/src/components/sessions/hidden-line-reach'
import { asideAbout, stateLineWords } from '../../web/src/components/sessions/hidden-line-words'
import type { HistoryAside } from '../../web/src/types/session'

/** The session's engine as its chat names it: every line of the engine's starts with it. */
const E = 'Claude Code'
const asideLine = (a: HistoryAside) => asideLineOf(a, E)
const asideLines = (rows: Parameters<typeof asideLinesOf>[0], opts: { after: boolean; engine: boolean; unseen?: boolean }) => asideLinesOf(rows, { ...opts, engineName: E })
/** What a line of the engine's bookkeeping opens to: its name, what it is, its fields, and its group (whose heading it stands under). */
const item = (name: string, text?: string, as = name.replace(/ \u00d7\d+$/, '')) => ({ name, words: stateLineWords(as, E, text), ...(text === undefined ? {} : { text }), reach: stateLineReach(as, text) })
/** The heading of a group in a fold of bookkeeping lines: whether the model sees its `n` lines, and how many of them are `shown` when not all are. */
const heading = (reach: ModelReach, n: number, shown?: number) => ({ heading: `${REACH_WORDS[reach].heading} (${shown === undefined ? n : `${n}, ${shown} shown`})`, reach })

const note: HistoryAside = { who: 'walnut', kind: 'note', text: '[Walnut note for you only: the user never sees it] Write it again.' }
const lines: HistoryAside = { who: 'engine', kind: 'lines', text: 'attachment:output_style ×2, last-prompt, api-request-blob', count: 4 }
/** `lines` as the text after its count: how many the model sees, then the names in groups, what it sees first. */
const BY_REACH = 'model sees 2 \u00b7 seen: attachment:output_style \u00d72 \u00b7 not seen: last-prompt, api-request-blob'
/** The same in parts: each group's names carry the group, so they are drawn in its colour. */
const BY_REACH_PARTS = [{ text: 'model sees 2' }, { text: 'seen: attachment:output_style \u00d72', reach: 'seen' }, { text: 'not seen: last-prompt, api-request-blob', reach: 'unseen' }]
const duration: HistoryAside = { who: 'engine', kind: 'system:turn_duration', text: '{"subtype":"turn_duration","durationMs":136000}', after: true }
const hooks: HistoryAside = { who: 'engine', kind: 'system:stop_hook_summary', text: '{"subtype":"stop_hook_summary","hookCount":2,"hookInfos":[{"command":"check"}]}' }

describe('asideLine', () => {
  it('a note for the model alone opens to its text', () => {
    expect(asideLine(note)).toEqual({ who: 'walnut', kind: 'note', label: 'Walnut: note for the agent only', about: asideAbout('walnut', 'note', E), items: [note.text], reach: 'seen' })
  })

  it('the engine\'s state lines from a parse that kept no line\'s fields are one plain line that counts and names them, in groups by whether the model sees them', () => {
    // A mixed count has no one answer (so the hidden colour), and its groups carry theirs.
    expect(asideLine(lines)).toEqual({ who: 'engine', kind: 'lines', label: 'Claude Code: 4 bookkeeping lines', detail: BY_REACH, detailParts: BY_REACH_PARTS })
    expect(asideLine({ ...lines, count: 1, text: 'last-prompt' }).label).toBe('Claude Code: 1 bookkeeping line')
  })

  it('the engine\'s state lines open to each line under its group: its name, what it is, its own fields', () => {
    // 2026-12-07, the user, of the count: "can u acutally show the detail line? ot sur ehwat are tehse", then "not clickable. fix".
    const kept: HistoryAside = {
      ...lines, count: 7,
      lines: [
        { name: 'attachment:output_style', text: '{"attachment":{"type":"output_style","style":"Concise"}}', count: 2 },
        { name: 'last-prompt', text: '{"leafUuid":"u-9"}' },
        { name: 'api-request', text: '{"id":"r-1","params":{"model":"m', more: true },
        { name: 'api-request-blob', text: '', size: 1501 },
        { name: 'atis-latch', text: '{"atis":""}' },
      ],
    }
    expect(asideLine(kept)).toEqual({
      who: 'engine', kind: 'lines', label: 'Claude Code: 7 bookkeeping lines', detail: BY_REACH, detailParts: BY_REACH_PARTS, about: asideAbout('engine', 'lines', E),
      items: [
        heading('seen', 2),
        item('attachment:output_style \u00d72', '{"attachment":{"type":"output_style","style":"Concise"}}'),
        heading('unseen', 4),
        item('last-prompt', '{"leafUuid":"u-9"}'),
        item('api-request', '{"id":"r-1","params":{"model":"m\n[cut: the first 32 characters]'),
        item('api-request-blob', '[not kept: 1,501 characters]'),
        item('atis-latch', '{"atis":""}'),
        // Counted by the parse past what it kept.
        '1 more line, in the groups named above',
      ],
    })
  })

  it('a fold of state lines opens to a bounded number of them', () => {
    const many: HistoryAside = { ...lines, count: STATE_LINES_SHOWN_MAX + 5, lines: Array.from({ length: STATE_LINES_SHOWN_MAX + 5 }, (_, n) => ({ name: 'tools-used', text: `{"tools":["t${n}"]}` })) }
    const items = asideLine(many).items!
    // One heading (they are all of one group), the lines, then the count of the rest.
    expect(items).toHaveLength(STATE_LINES_SHOWN_MAX + 2)
    expect(items[0]).toEqual(heading('unseen', STATE_LINES_SHOWN_MAX))
    expect(items.at(-1)).toBe('5 more lines, in the groups named above')
  })

  it('a system line is named by its subtype, with what it measured', () => {
    expect(asideLine(duration)).toMatchObject({ label: 'Claude Code: turn duration', detail: '2m 16s', items: [duration.text] })
    expect(asideLine(hooks)).toMatchObject({ label: 'Claude Code: stop hook summary', detail: '2 hooks' })
    // Cut short by the server's cap: the number is still read by its key.
    expect(asideLine({ ...hooks, text: '{"subtype":"stop_hook_summary","hookCount":1,"hookInfos":[{"comm', cut: 900 })).toMatchObject({ detail: '1 hook' })
    expect(asideLine({ who: 'engine', kind: 'system:api_metrics', text: '{}' }).label).toBe('Claude Code: api metrics')
  })

  it('a line the engine wrote into the conversation is named by its tag', () => {
    expect(asideLine({ who: 'engine', kind: 'cli-line', text: '<task-notification>\n<task-id>b1</task-id>\n</task-notification>' }).label).toBe('Claude Code: background task notice')
    expect(asideLine({ who: 'engine', kind: 'cli-line', text: '<new-tag>x</new-tag>' }).label).toBe('Claude Code: <new-tag> line')
    // Walnut's own request that kept the cache warm is Walnut's: "only Walnut's" keeps it.
    expect(asideLine({ who: 'walnut', kind: 'cache-warm-up', text: '<walnut-cache-warmup>x' }).label).toBe('Walnut: cache warm-up')
    expect(asideLine({ who: 'walnut', kind: 'cache-warm-up-reply', text: 'Ready.' }).label).toBe("Walnut: cache warm-up, the model's reply")
  })

  it('a rewound branch counts its lines and opens to its first message', () => {
    expect(asideLine({ who: 'engine', kind: 'rewound', text: 'try the other bed', count: 7 })).toEqual({ who: 'engine', kind: 'rewound', label: 'Claude Code: rewound branch', detail: '7 lines', about: asideAbout('engine', 'rewound', E), items: ['try the other bed'], reach: 'unseen' })
    expect(asideLine({ who: 'engine', kind: 'rewound', text: '', count: 1 })).toEqual({ who: 'engine', kind: 'rewound', label: 'Claude Code: rewound branch', detail: '1 line', reach: 'unseen' })
  })

  it('a text the server cut says how much of it is there', () => {
    expect(asideLine({ who: 'engine', kind: 'cli-line', text: 'x'.repeat(2000), cut: 5312 }).items).toEqual([`${'x'.repeat(2000)}\n[cut: the first 2,000 of 5,312 characters]`])
  })

  it('a kind this build does not know still shows, by its own name', () => {
    expect(asideLine({ who: 'engine', kind: 'later-kind', text: 'words' })).toMatchObject({ label: 'Claude Code: later-kind', items: ['words'] })
    expect(asideLine({ who: 'walnut', kind: 'later-kind', text: 'words' })).toMatchObject({ label: 'Walnut: later-kind' })
  })
})

describe('asideLines', () => {
  const all = [{ id: 'row-1', asides: [lines, note, hooks, duration] }]

  it('before the row: every line that stands before it, in the order written', () => {
    expect(asideLines(all, { after: false, engine: true }).map((l) => l.kind)).toEqual(['lines', 'note', 'system:stop_hook_summary'])
  })

  it('after the last row: only the lines that follow it', () => {
    expect(asideLines(all, { after: true, engine: true }).map((l) => l.kind)).toEqual(['system:turn_duration'])
  })

  it('only Walnut\'s: the engine\'s lines are left out, at either place', () => {
    expect(asideLines(all, { after: false, engine: false }).map((l) => l.kind)).toEqual(['note'])
    expect(asideLines(all, { after: true, engine: false })).toEqual([])
  })

  it('a line is named by its row and its place there, whatever else is drawn (an opened one stays the opened one)', () => {
    expect(asideLines(all, { after: false, engine: true }).map((l) => l.at)).toEqual(['row-1:0', 'row-1:1', 'row-1:2'])
    expect(asideLines(all, { after: false, engine: false }).map((l) => l.at)).toEqual(['row-1:1'])
    // The members of a run, in order: each line keeps its own row's name.
    expect(asideLines([{ id: 'row-0', asides: [hooks] }, ...all], { after: false, engine: false }).map((l) => l.at)).toEqual(['row-1:1'])
  })

  it('the state lines of rows drawn as one (the steps of a run) are one line, counted together', () => {
    const step = (id: string, text: string, count?: number) => ({ id, asides: [{ who: 'engine' as const, kind: 'lines', text, ...(count ? { count } : {}) }] })
    const run = [step('s-1', 'api-request-blob \u00d72, last-prompt', 3), step('s-2', 'api-request-blob \u00d72', 2), step('s-3', 'atis-latch')]
    expect(asideLines(run, { after: false, engine: true })).toEqual([
      // All of one group: the line carries it (it is drawn in that colour).
      {
        at: 's-1:0', who: 'engine', kind: 'lines', label: 'Claude Code: 6 bookkeeping lines', detail: 'model sees none \u00b7 not seen: api-request-blob \u00d74, last-prompt, atis-latch', reach: 'unseen',
        detailParts: [{ text: 'model sees none' }, { text: 'not seen: api-request-blob \u00d74, last-prompt, atis-latch', reach: 'unseen' }],
      },
    ])
    // Their kept lines follow each other; the same line again right after is counted with it.
    const kept = (id: string, name: string, n: number) => ({ id, asides: [{ who: 'engine' as const, kind: 'lines', text: name, lines: Array.from({ length: n }, () => ({ name, text: '{}' })) , ...(n > 1 ? { count: n } : {}) }] })
    const [joined] = asideLines([kept('s-1', 'mode', 1), kept('s-2', 'mode', 1), kept('s-3', 'last-prompt', 1)], { after: false, engine: true })
    expect(joined).toMatchObject({ label: 'Claude Code: 3 bookkeeping lines', detail: 'model sees none \u00b7 not seen: mode \u00d72, last-prompt', items: [heading('unseen', 3), item('mode \u00d72', '{}'), item('last-prompt', '{}')] })
    // One of them from a parse that kept no line's fields: the joined count opens to the other's, and counts the rest.
    // What a kind is, is said once in a fold: on the first line of its name.
    const [twice] = asideLines([kept('s-1', 'mode', 1), kept('s-2', 'last-prompt', 1), { id: 's-3', asides: [{ who: 'engine' as const, kind: 'lines', text: 'mode', lines: [{ name: 'mode', text: '{"mode":"plan"}' }] }] }], { after: false, engine: true })
    expect(twice!.items).toEqual([heading('unseen', 3), item('mode', '{}'), item('last-prompt', '{}'), { name: 'mode', text: '{"mode":"plan"}', reach: 'unseen' }])
    const [mixed] = asideLines([kept('s-1', 'mode', 1), step('s-2', 'atis-latch \u00d72', 2)], { after: false, engine: true })
    expect(mixed).toMatchObject({ label: 'Claude Code: 3 bookkeeping lines', detail: 'model sees none \u00b7 not seen: mode, atis-latch \u00d72', items: [heading('unseen', 3, 1), item('mode', '{}'), '2 more lines, in the groups named above'] })
    // Another line between them keeps them apart, in the order written.
    const apart = [step('s-1', 'last-prompt'), { id: 's-2', asides: [note, { who: 'engine' as const, kind: 'lines', text: 'atis-latch' }] }]
    expect(asideLines(apart, { after: false, engine: true }).map((l) => l.label)).toEqual(['Claude Code: 1 bookkeeping line', 'Walnut: note for the agent only', 'Claude Code: 1 bookkeeping line'])
  })

  // 2026-12-21, the user: "also has a sub option to turn the modelnot see one hideen".
  describe('without the lines the model does not see (the switch under the engine\'s one)', () => {
    const off = { after: false, engine: true, unseen: false }

    it('a line of its own the model does not see is left out, and the others keep their rows\' names', () => {
      // The hook summary and the turn's duration are not sent to the model; the note is.
      expect(asideLines(all, off).map((l) => l.at)).toEqual(['row-1:0', 'row-1:1'])
      expect(asideLines(all, { ...off, after: true })).toEqual([])
      expect(asideLines([{ id: 'r', asides: [{ who: 'engine', kind: 'rewound', text: 'x', count: 2 }] }], off)).toEqual([])
      // Unset, and on: every line, as before the switch.
      expect(asideLines(all, { after: false, engine: true }).map((l) => l.at)).toEqual(['row-1:0', 'row-1:1', 'row-1:2'])
      expect(asideLines(all, { after: false, engine: true, unseen: true }).map((l) => l.at)).toEqual(['row-1:0', 'row-1:1', 'row-1:2'])
    })

    it('a count of bookkeeping lines counts and opens to the others alone', () => {
      const kept: HistoryAside = {
        ...lines, count: 5,
        lines: [
          { name: 'attachment:output_style', text: '{"attachment":{"type":"output_style"}}', count: 2 },
          { name: 'last-prompt', text: '{"leafUuid":"u-9"}' },
          { name: 'api-request-blob', text: '', size: 1501 },
        ],
      }
      const [line, ...more] = asideLines([{ id: 'r', asides: [kept] }], off)
      expect(more).toEqual([])
      expect(line).toEqual({
        at: 'r:0', who: 'engine', kind: 'lines', label: 'Claude Code: 2 bookkeeping lines', reach: 'seen',
        detail: 'model sees 2 \u00b7 seen: attachment:output_style \u00d72', detailParts: [{ text: 'model sees 2' }, { text: 'seen: attachment:output_style \u00d72', reach: 'seen' }],
        about: asideAbout('engine', 'lines', E),
        items: [heading('seen', 2), item('attachment:output_style \u00d72', '{"attachment":{"type":"output_style"}}')],
      })
      // From a parse that kept no line's fields: the same count, as a plain line.
      expect(asideLines([{ id: 'r', asides: [lines] }], off)).toMatchObject([{ label: 'Claude Code: 2 bookkeeping lines', detail: 'model sees 2 \u00b7 seen: attachment:output_style \u00d72' }])
    })

    it('a count that holds only such lines is left out; one whose kind Walnut has not read stays (not known is not "not seen")', () => {
      const none: HistoryAside = { who: 'engine', kind: 'lines', text: 'api-request-blob, api-request', count: 2 }
      expect(asideLines([{ id: 'r', asides: [none, note] }], off).map((l) => l.label)).toEqual(['Walnut: note for the agent only'])
      const unread: HistoryAside = { who: 'engine', kind: 'lines', text: 'api-request, attachment:kind_of_tomorrow', count: 2 }
      expect(asideLines([{ id: 'r', asides: [unread] }], off)).toMatchObject([{ label: 'Claude Code: 1 bookkeeping line', detail: 'model sees none, 1 not known \u00b7 not known: attachment:kind_of_tomorrow', reach: 'unknown' }])
      // A count of lines past the server's cap says nothing of them: it stays.
      expect(asideLines([{ id: 'r', asides: [{ who: 'engine', kind: 'more', text: '', count: 6 }] }], off).map((l) => l.label)).toEqual(['Claude Code: 6 more lines not kept'])
    })

    it('two counts with only a left-out line between them are one line', () => {
      const count = (text: string, n: number): HistoryAside => ({ who: 'engine', kind: 'lines', text, count: n })
      const rows = [{ id: 'r', asides: [count('attachment:date', 1), hooks, count('attachment:instructions, mode', 2)] }]
      expect(asideLines(rows, { after: false, engine: true }).map((l) => l.label)).toEqual(['Claude Code: 1 bookkeeping line', 'Claude Code: stop hook summary', 'Claude Code: 2 bookkeeping lines'])
      expect(asideLines(rows, off)).toMatchObject([{ at: 'r:0', label: 'Claude Code: 2 bookkeeping lines', detail: 'model sees 2 \u00b7 seen: attachment:date, attachment:instructions' }])
    })
  })

  it('a row kept past the server\'s cap says how many lines were not kept', () => {
    expect(asideLine({ who: 'engine', kind: 'more', text: '', count: 6 })).toEqual({ who: 'engine', kind: 'more', label: 'Claude Code: 6 more lines not kept' })
  })
})

describe('sentBackPlace', () => {
  const at = (asides: HistoryAside[], engine = true) => sentBackPlace(asideLines([{ id: 'r', asides }], { after: false, engine }))

  it('a reply sent back stands right before the note that sent it back, after what the engine wrote before it', () => {
    expect(at([lines, note, lines])).toBe(1)
    expect(at([note])).toBe(0)
    expect(at([lines, note, lines], false)).toBe(0)
  })

  it('with no note drawn it stands first', () => {
    expect(at([lines, hooks])).toBe(0)
    expect(at([])).toBe(0)
  })
})

describe('asideDuration', () => {
  it.each([[400, '0.4s'], [16000, '16s'], [136000, '2m 16s'], [3_725_000, '1h 2m']])('%d ms reads %s', (ms, words) => {
    expect(asideDuration(ms)).toBe(words)
  })
})
