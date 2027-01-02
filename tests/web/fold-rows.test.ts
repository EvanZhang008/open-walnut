/**
 * The one fold rule (web/src/components/sessions/fold-rows.ts, iOS
 * TimelineTurnFold.isQuiet): every step of the work joins the stretch of quiet
 * steps around it, in every kind of turn; only a row the person reads ends one.
 *
 * Folding row kinds one at a time leaves the rest unplaced: a failed command or the
 * runtime's error lines would then cut one stretch into three rows. So every row
 * kind must have a place in the rule. The guards below read the row kinds
 * from the source (the timeline's part union, the history's system variants, the
 * fold line's step kinds, the phone's message kinds) and fail when a new one
 * appears that the rule does not place. The rendered rows are pinned by
 * tests/e2e/browser/session-fold-one-rule.spec.ts.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  joinsQuiet, lineTakenAfterTurn, liveStepAfterRow, MSG_KIND_ROLE, SYSTEM_VARIANT_ROLE, toolRole, TOOL_ROLE_FOLDS, wordsAre, type PlaceRead,
} from '../../web/src/components/sessions/fold-rows'
import { foldStepsPhrase } from '../../web/src/components/sessions/fold-steps'

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
const HISTORY = read('web/src/components/sessions/SessionChatHistory.tsx')
const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort()

/** The body of a TS arrow `const name = (…) … => {…};` (to its first line that closes at column 2). */
function arrowBody(src: string, name: string): string {
  const start = src.indexOf(`const ${name} = (`)
  expect(start, name).toBeGreaterThanOrEqual(0)
  const end = src.indexOf('\n  };', start)
  return src.slice(start, end)
}

describe('every row kind is placed by the rule', () => {
  it('the timeline\'s part kinds: each one is a case of the row classifier', () => {
    const from = HISTORY.indexOf('type HistoryPart =')
    // The union runs to the first line that starts at column 0 after its own.
    const rest = HISTORY.slice(from + 1)
    const union = HISTORY.slice(from, from + 1 + rest.search(/\n[^\s|]/))
    const kinds = [...union.matchAll(/[=|]\s*\{\s*kind:\s*'([\w-]+)'/g)].map((m) => m[1])
    expect(kinds).toContain('msg')
    expect(kinds).toContain('system-run')
    const cases = [...arrowBody(HISTORY, 'msgKindOf').matchAll(/case '([\w-]+)':/g)].map((m) => m[1])
    expect(sorted(cases)).toEqual(sorted(kinds))
    expect(arrowBody(HISTORY, 'msgKindOf')).toContain('const unplaced: never = part')
  })

  it('every system variant a history row carries (server and web types)', () => {
    const variants: string[] = []
    for (const p of ['src/core/session-history.ts', 'web/src/types/session.ts']) {
      for (const m of read(p).matchAll(/systemVariant\?:\s*([^;\n]+)/g)) variants.push(...[...m[1].matchAll(/'(\w+)'/g)].map((x) => x[1]))
    }
    expect(variants.length).toBeGreaterThan(0)
    expect(sorted([...variants, 'none'])).toEqual(sorted(Object.keys(SYSTEM_VARIANT_ROLE)))
    // The table is what runs: a system row's role is read from it.
    expect(arrowBody(HISTORY, 'rowRoleOf')).toContain("SYSTEM_VARIANT_ROLE[m.systemVariant ?? 'none']")
  })

  it('the row classifier answers only with kinds the rule has, and every one of them', () => {
    const body = arrowBody(HISTORY, 'msgKindOf')
    const returned = [...body.matchAll(/'(\w+)'/g)].map((m) => m[1]).filter((k) => k in MSG_KIND_ROLE)
    expect(sorted(returned)).toEqual(sorted(Object.keys(MSG_KIND_ROLE)))
    // Every part kind reaches it: the system run by name, the rest by content.
    expect(body).toContain("case 'system-run'")
  })

  it('a row the classifier tells by its content is a step, and the fold line says what it was', () => {
    // A new content test that answered 'other' would end a stretch again (review,
    // 2026-10-30): every `if (isXPart(part)) return '<kind>'` answers a step.
    const body = arrowBody(HISTORY, 'msgKindOf')
    const tests = [...body.matchAll(/if \((is\w+Part)\(part\)\) return '(\w+)'/g)].map((m) => ({ fn: m[1], kind: m[2] }))
    expect(tests.length).toBeGreaterThanOrEqual(4)
    const steps = arrowBody(HISTORY, 'foldStepsOf')
    for (const { fn, kind } of tests) {
      expect(MSG_KIND_ROLE[kind as keyof typeof MSG_KIND_ROLE], `${fn} -> ${kind}`).toBe('step')
      // ...and its fold step comes from the same test (isContextPart's twin is contextKindOf).
      const twin = fn.replace(/^is(\w)(\w*)Part$/, (_, a: string, b: string) => `${a.toLowerCase()}${b}KindOf`)
      expect(steps.includes(`${fn}(part)`) || steps.includes(`${twin}(part)`), `foldStepsOf reads ${fn}`).toBe(true)
    }
  })

  it('a row\'s role in a turn comes from the rule alone (no per-kind exceptions in place())', () => {
    const place = arrowBody(HISTORY, 'place')
    expect(place).toContain('joinsQuiet(')
    expect(place).not.toMatch(/kind === 'open'/)
    // The old exclusion that split the reported stretch: a failed call ended it.
    expect(arrowBody(HISTORY, 'readProcessTools')).not.toMatch(/isError/)
  })

  it('every fold step kind is counted or named on the fold line (web and iOS)', () => {
    const steps = read('web/src/components/sessions/fold-steps.ts')
    const union = steps.slice(steps.indexOf('export type FoldStep ='), steps.indexOf('export function envelopeSteps'))
    const kinds = [...union.matchAll(/kind:\s*'(\w+)'/g)].map((m) => m[1])
    const phrase = steps.slice(steps.indexOf('export function foldStepsPhrase'))
    // `thought` and `context` are counted by nothing on purpose (the empty line is "Thinking").
    for (const k of kinds.filter((k) => k !== 'thought' && k !== 'context')) expect(phrase, k).toContain(`s.kind === '${k}'`)
    const ios = read('ios-native/Walnut/Timeline/TimelineFoldSteps.swift')
    const iosKinds = [...ios.slice(ios.indexOf('enum Step'), ios.indexOf('static func steps')).matchAll(/^\s*case (\w+)/gm)].map((m) => m[1])
    const iosPhrase = ios.slice(ios.indexOf('static func phrase'))
    for (const k of iosKinds) expect(iosPhrase, `iOS .${k}`).toMatch(new RegExp(`\\.${k}\\b`))
    expect(sorted(iosKinds)).toEqual(sorted(kinds.map((k) => (k === 'calls' ? 'calls' : k))))
  })

  it('the phone names every message kind in its quiet test', () => {
    const models = read('ios-native/Walnut/API/Models.swift')
    const kindEnum = models.slice(models.indexOf('enum Kind: String, Codable {'), models.indexOf('let id: String', models.indexOf('enum Kind: String, Codable {')))
    const kinds = [...kindEnum.matchAll(/^\s*case (\w+)/gm)].map((m) => m[1])
    expect(kinds.length).toBeGreaterThan(0)
    const fold = read('ios-native/Walnut/Timeline/TimelineTurnFold.swift')
    const isQuiet = fold.slice(fold.indexOf('private static func isQuiet'), fold.indexOf('private func member'))
    for (const k of kinds) expect(isQuiet, `.${k}`).toMatch(new RegExp(`\\.${k}\\b`))
    expect(isQuiet).toContain('case nil')
    // A failed call is a step on the phone too.
    const finished = fold.slice(fold.indexOf('private static func isFinishedStep'), fold.indexOf('private static func rows'))
    expect(finished).not.toContain('isFailure')
  })
})

describe('the rule', () => {
  const foldable = (t: { name: string }) => t.name !== 'ExitPlanMode' && t.name !== 'Agent'
  it('a failed call and a running one are steps; a question and a card are not', () => {
    expect(toolRole({ name: 'Bash', result: 'Error: exit 1', isError: true }, foldable)).toBe('step')
    expect(toolRole({ name: 'Bash', result: 'ok' }, foldable)).toBe('step')
    expect(toolRole({ name: 'AskUserQuestion', result: 'A' }, foldable)).toBe('question')
    expect(toolRole({ name: 'Bash' }, foldable)).toBe('running')
    expect(toolRole({ name: 'ExitPlanMode', result: 'ok' }, foldable)).toBe('card')
    // An agent still working is its card, never folded away.
    expect(toolRole({ name: 'Agent' }, foldable)).toBe('card')
    // 2026-10-30: a run with one command still going sat as its own row under the fold before it.
    expect(Object.entries(TOOL_ROLE_FOLDS).filter(([, v]) => v).map(([k]) => k)).toEqual(['step', 'running'])
  })

  const base: PlaceRead = { role: 'step', turn: 'open', personStart: false, labelled: false, beforeAnswer: false, afterPerson: false }
  it('a step joins the stretch in every turn kind, before or after an answer', () => {
    for (const turn of ['open', 'answered', 'hidden', null] as const) {
      for (const beforeAnswer of [false, true]) expect(joinsQuiet({ ...base, turn, beforeAnswer }), `${turn} ${beforeAnswer}`).toBe(true)
    }
  })
  it('a row the person reads ends it, except what a turn\'s shape folds', () => {
    expect(joinsQuiet({ ...base, role: 'reads' })).toBe(false)
    expect(joinsQuiet({ ...base, role: 'reads', turn: 'answered' })).toBe(false)
    expect(joinsQuiet({ ...base, role: 'reads', turn: 'answered', beforeAnswer: true })).toBe(true)
    expect(joinsQuiet({ ...base, role: 'reads', turn: 'hidden' })).toBe(true)
    expect(joinsQuiet({ ...base, personStart: true, turn: 'hidden' })).toBe(false)
    expect(joinsQuiet({ ...base, labelled: true })).toBe(false)
  })
  it('words after the person\'s message never fold, in any turn kind; steps there still do', () => {
    // 2026-11-09: a whole answer folded under "Sent 1 · Ran 2 tools" before one short last line.
    for (const turn of ['open', 'answered', 'hidden', null] as const) {
      for (const beforeAnswer of [false, true]) {
        expect(joinsQuiet({ ...base, role: 'reads', turn, beforeAnswer, afterPerson: true }), `${turn} ${beforeAnswer}`).toBe(false)
        expect(joinsQuiet({ ...base, role: 'step', turn, beforeAnswer, afterPerson: true }), `${turn} ${beforeAnswer}`).toBe(true)
      }
    }
  })
  it('words on the way before the answer fold; words that end the turn, or in an open turn, do not', () => {
    // An answered turn shows the person's question and the final answer; what was said on the way between them folds.
    expect(joinsQuiet({ ...base, role: 'reads', turn: 'answered', beforeAnswer: true, afterPerson: true, words: 'onTheWay' })).toBe(true)
    expect(joinsQuiet({ ...base, role: 'reads', turn: 'answered', beforeAnswer: false, afterPerson: true, words: 'onTheWay' })).toBe(false)
    expect(joinsQuiet({ ...base, role: 'reads', turn: 'open', beforeAnswer: false, afterPerson: true, words: 'onTheWay' })).toBe(false)
  })
  it('words on the way with more of a turn with no answer after them fold; words that stand there do not', () => {
    // One line must not split a running turn in two; adjacent steps must share one fold.
    expect(joinsQuiet({ ...base, role: 'reads', turn: 'open', afterPerson: true, words: 'onTheWay', beforeEnd: true })).toBe(true)
    expect(joinsQuiet({ ...base, role: 'reads', turn: 'open', afterPerson: true, words: 'stands', beforeEnd: true })).toBe(false)
    expect(joinsQuiet({ ...base, role: 'reads', turn: 'open', afterPerson: true, words: 'onTheWay', beforeEnd: false })).toBe(false)
    expect(joinsQuiet({ ...base, role: 'reads', turn: 'answered', afterPerson: true, words: 'onTheWay', beforeEnd: true })).toBe(false)
  })
  it('words that stand never fold before an answer, whoever started the turn; a hidden turn still hides whole', () => {
    for (const afterPerson of [false, true]) {
      expect(joinsQuiet({ ...base, role: 'reads', turn: 'answered', beforeAnswer: true, afterPerson, words: 'stands' }), String(afterPerson)).toBe(false)
    }
    expect(joinsQuiet({ ...base, role: 'reads', turn: 'hidden', words: 'stands' })).toBe(true)
  })
  it('words read aloud in voice mode stay on screen, in any turn kind; steps there still fold', () => {
    // A sentence that is read aloud must be findable in the chat, so its row never folds.
    for (const turn of ['open', 'answered', 'hidden', null] as const) {
      for (const afterPerson of [false, true]) {
        const row = { ...base, turn, afterPerson, beforeAnswer: true, beforeEnd: true, words: 'onTheWay' as const, readAloud: true }
        expect(joinsQuiet({ ...row, role: 'reads' }), `${turn} ${afterPerson}`).toBe(false)
        expect(joinsQuiet({ ...row, role: 'step' }), `${turn} ${afterPerson}`).toBe(true)
      }
    }
  })
  it('words of a message that holds a call are on the way unless they are laid out or marked; their length never counts', () => {
    const calling = new Set(['m1'])
    const read = (text: string, lines?: string) => wordsAre({ text, lines, msgId: 'm1' }, calling)
    const plain = [
      'It is the same shelf list, so I reopen it.', 'Reading the list.\nThen the labels.', 'One.\nTwo.\nThree.\nFour.\nFive.\nSix.',
      'The beans are the longest part. '.repeat(40), 'Shelf #4 is done, 3. floor next', '1.5 m of hose is left', 'a | b is the label', '\n\nReading the list.\n\n',
    ]
    for (const t of plain) expect(read(t), t.slice(0, 40)).toBe('onTheWay')
    const laidOut = [
      '| a | b |\n|---|---|\n| 1 | 2 |', 'Bed | Seed\n--- | ---\nNorth | beans', '## Result\nDone.', '- one', '1. one', '> as you wrote',
      '```\ncode\n```', 'The two beds:\n\n- north', '<table><tr><td>1</td></tr></table>', 'Screenshot: /tmp/shots/a.png', 'Here it is ![shot](/api/images/a.png)',
      'The bed is dug.\n\nThe beans go in first.', 'The bed is dug.\n \n\nThe beans go in first.',
    ]
    for (const t of laidOut) expect(read(t), t.slice(0, 40)).toBe('stands')
    // The line that files a reply under a question is a mark the page never draws, no paragraph over the words.
    expect(read('**[Q2]**\n\nLet me read it first.'), 'a mark, then one paragraph').toBe('onTheWay')
    expect(read('[Q2]\nOne thing.\n\nAnd another.'), 'a mark, then two').toBe('stands')
    // The agent's mark, in each form agents write a tag, in the reply as written or among its row's hidden lines; never in code.
    for (const m of ['<walnut-answer/>\nPlant.', '<walnut-answer /> Plant.', '<walnut-answer>Plant.</walnut-answer>']) expect(read('Plant.', m), m).toBe('stands')
    expect(read('Plant the beans first.', '<walnut-answer>\nPlant the beans first.')).toBe('stands')
    expect(read('Plant the beans first.', '<walnut-answer>')).toBe('stands')
    expect(read('Plant the beans first.', 'Write <walnut-answer> above it.')).toBe('onTheWay')
    expect(read('Plant the beans first.', '    <walnut-answer>\nPlant the beans first.')).toBe('onTheWay')
  })
  it('a message with no call is where the model stopped to speak; a row with no record of it stands', () => {
    const calling = new Set(['m1'])
    expect(wordsAre({ text: 'Yes.', msgId: 'm2' }, calling)).toBe('stands')
    expect(wordsAre({ text: 'Yes.' }, calling)).toBe('stands')
    // Its own row's calls say it with no id at all; a part of a reply cut per question reads its whole message.
    expect(wordsAre({ text: 'Yes.', calls: true }, new Set())).toBe('onTheWay')
    expect(wordsAre({ text: 'Yes.', msgId: 'm1~1' }, calling)).toBe('onTheWay')
  })

  it('the reported stretch reads as one line', () => {
    const phrase = foldStepsPhrase([
      { kind: 'received', from: 'notification' },
      ...Array.from({ length: 4 }, () => ({ kind: 'calls' as const, tools: [{ name: 'Bash' }] })),
      { kind: 'ack' },
      { kind: 'received', from: 'trigger' },
      ...Array.from({ length: 20 }, () => ({ kind: 'notice' as const, error: true })),
      { kind: 'calls', tools: [{ name: 'Bash' }] },
    ])
    expect(phrase).toBe('Received 2 messages · Ran 5 tools')
    // Error lines are the red count; the runtime's other lines are named.
    expect(foldStepsPhrase([{ kind: 'notice', error: true }, { kind: 'notice', error: true }])).toBe('2 notices')
    expect(foldStepsPhrase([{ kind: 'calls', tools: [{ name: 'Bash' }] }, { kind: 'notice' }])).toBe('Ran 1 tool · 1 notice')
  })
})

/**
 * The session's words answering the person never sit in a closed fold (2026-11-09:
 * a whole answer with its table was folded under "Sent 1 · Ran 2 tools" because one
 * short line came after it). Every short timeline over person, peer, words, a call and words with a
 * call in their row is shaped and placed the way the timeline places it; a row of
 * words at or after the person's message in its turn must never join a fold. Then
 * the one place each surface decides it is read from the source.
 */
describe('words answering the person are never folded', () => {
  type Row = 'P' | 'N' | 'W' | 'T' | 'WT'
  const msg = (r: Row) => r === 'P' ? { role: 'user' as const, text: 'question' }
    : r === 'N' ? { role: 'user' as const, text: '<walnut-message kind="peer-note" from="A">x</walnut-message>' }
    : r === 'W' ? { role: 'assistant' as const, text: 'words' }
    : r === 'T' ? { role: 'assistant' as const, text: '', tools: [{ name: 'Bash', result: 'ok' }] }
    : { role: 'assistant' as const, text: 'words', tools: [{ name: 'mcp__walnut__task_send', result: 'ok' }] }
  const rows: Row[] = ['P', 'N', 'W', 'T', 'WT']
  function* sequences(n: number): Generator<Row[]> {
    if (n === 0) { yield []; return }
    for (const s of sequences(n - 1)) for (const r of rows) yield [...s, r]
  }

  it('in every timeline of up to six rows', async () => {
    const { shapeTurns } = await import('../../web/src/utils/turn-shape')
    let checked = 0
    for (let n = 1; n <= 6; n++) {
      for (const seq of sequences(n)) {
        const messages = seq.map(msg)
        const turns = shapeTurns(messages, {
          isSent: (m) => m.role === 'user', isPerson: (m) => m.role === 'user' && m.text === 'question',
          isCleanNoAction: () => false, streaming: false,
        })
        seq.forEach((r, g) => {
          const t = turns.find((x) => g >= Math.max(x.start, 0) && g < x.end)
          if (!t) return
          let personAt = -1
          for (let i = Math.max(t.start, 0); i <= g; i++) if (seq[i] === 'P') { personAt = i; break }
          const words = r === 'W' || r === 'WT'
          const role = words || r === 'P' ? 'reads' : 'step'
          const quiet = joinsQuiet({
            role, turn: t.kind, personStart: t.byPerson && g === t.start, labelled: false,
            beforeAnswer: t.kind === 'answered' && g < t.answer, afterPerson: personAt >= 0 && g >= personAt,
          })
          if (words && personAt >= 0) {
            checked++
            expect(quiet, `${seq.join(' ')} row ${g}`).toBe(false)
          }
        })
      }
    }
    expect(checked).toBeGreaterThan(1000)
  })

  it('the timeline decides it in one place, from the person\'s row in the turn', () => {
    const calls = [...HISTORY.matchAll(/joinsQuiet\(placeRead\(t, g, \{([\s\S]*?)\}\)\)/g)]
    expect(calls).toHaveLength(1)
    expect(HISTORY.match(/joinsQuiet\(/g)).toHaveLength(1)
    expect(calls[0][1]).toMatch(/personAt: t \? personAt\.get\(t\) : undefined/)
    expect(read('web/src/components/sessions/fold-rows.ts')).toMatch(/afterPerson: f\.personAt !== undefined && g >= f\.personAt/)
    // Of the turn's own rows, never of the drawn ones: where the drawing begins must not move a row in or out of a fold.
    // The rows that answer what he said by voice (they stay open) are told in the same pass.
    expect(HISTORY.match(/personAt\.set\(/g)).toHaveLength(1)
    expect(HISTORY.match(/answersSpoken\.add\(/g)).toHaveLength(1)
    const pass = /for \(const g of turnRows\(t\)\) \{\n([\s\S]*?)\n    \}/.exec(HISTORY)?.[1]
    expect(pass).toMatch(/isHistoryUserTurn\(m\)\) \{ if \(!personAt\.has\(t\)\) personAt\.set\(t, g\); spoken = saidByVoice\(m\); \}/)
    expect(pass).toMatch(/if \(spoken\) answersSpoken\.add\(g\)/)
  })

  it('the phone folds before an answer only up to the person\'s message', () => {
    const swift = read('ios-native/Walnut/Timeline/TimelineTurnFold.swift')
    const bulk = [...swift.matchAll(/for step in mine\[([^\]]+)\]/g)].map((m) => m[1])
    expect(bulk).toEqual(['lead..<foldTo'])
    expect(swift).not.toMatch(/quiet \+= mine\[/)
    // Words voice mode read aloud stay on screen there (web: voice/read-aloud-rows.ts).
    expect(swift).toMatch(/ReadAloudRows\.holds\(m, readAloud\) \{ person\(/)
    expect(swift).toMatch(/let foldTo = max\(lead, min\(personAt \?\? ans, ans\)\)/)
    expect(swift).toMatch(/mine\[foldTo\.\.<ans\]\.forEach \{ place\(Item\(\$0\.start, \$0\.part\)\) \}/)
  })

  it('the phone leads a fold line with how long the turn worked, as the web does', () => {
    const steps = read('ios-native/Walnut/Timeline/TimelineFoldSteps.swift')
    expect(steps).toMatch(/static func workedForLead\(/)
    expect(steps).toContain('"Worked for \\(workDuration(seconds))"')
    expect(steps).toContain('static let workingLead = "Working"')
    const fold = read('ios-native/Walnut/Timeline/TimelineTurnFold.swift')
    expect(fold).toMatch(/made\.lead = TimelineFoldSteps\.workedForLead\(workedSeconds\(quiet, next: next\)\)/)
    expect(fold).toContain('splitTrailingRiders')
    const actor = read('ios-native/Walnut/Timeline/TimelineLayoutActor.swift')
    expect(actor).toMatch(/lead: fold\.lead\)/)
    expect(actor).toMatch(/TimelineFoldSteps\.workingLead/)
  })
})

/**
 * 2026-12-13, main CI (single-timeline-fault-injection FAULT C): a compaction's
 * rewritten history landed before the answer's first delta. History draws its rows
 * above every live block, so the compaction's live notice looked like a step after
 * the saved answer: the answer folded as "words on the way" into the Working row,
 * its live copy was hidden as taken in, and it showed nowhere until the turn ended.
 * A saved row is followed by live work only by the stream's own order.
 */
describe('a saved row is followed by live work only by the stream\'s order', () => {
  type Kind = 'W' | 'C' | 'N' | 'U'
  const kinds: Kind[] = ['W', 'C', 'N', 'U']
  function* sequences(n: number): Generator<Kind[]> {
    if (n === 0) { yield []; return }
    for (const s of sequences(n - 1)) for (const k of kinds) yield [...s, k]
  }
  // W: words of a new message; C: a call of the message before it (Claude Code gives a
  // message's words and calls one id); N: a runtime notice (a compaction); U: the person's line.
  const blocksOf = (seq: Kind[]) => {
    let id = 0
    return seq.map((k) => k === 'W' ? { type: 'text', msgId: `m${++id}` }
      : k === 'C' ? { type: 'tool_call', msgId: `m${id}` }
      : { type: k === 'N' ? 'system' : 'user_line' })
  }

  it('in every stream of up to six blocks, for every saved row that took in its words', () => {
    let checked = 0
    for (let n = 1; n <= 6; n++) {
      for (const seq of sequences(n)) {
        const blocks = blocksOf(seq)
        seq.forEach((k, j) => {
          if (k !== 'W') return
          // History took in the words up to this one: what is still live comes after them,
          // and the notices and lines before them stay live too (they have no saved twin).
          const liveAt = blocks.flatMap((b, i) => (b.type === 'text' && i <= j ? [] : [i]))
          const after = liveAt.some((i) => i > j)
          checked++
          expect(liveStepAfterRow(blocks[j]!.msgId, blocks, liveAt), `${seq.join(' ')} row ${j}`).toBe(after)
          // A row split for a question keeps its message's id before the "~".
          expect(liveStepAfterRow(`${blocks[j]!.msgId}~1`, blocks, liveAt)).toBe(after)
        })
      }
    }
    expect(checked).toBeGreaterThan(5000)
  })

  it('a row with no block in this stream came before all of it; no live block, nothing after', () => {
    expect(liveStepAfterRow('saved-earlier', [{ type: 'system' }], [0])).toBe(true)
    expect(liveStepAfterRow(undefined, [{ type: 'system' }], [0])).toBe(true)
    expect(liveStepAfterRow('m1', [{ type: 'text', msgId: 'm1' }], [])).toBe(false)
    // The FAULT C shape: the compaction's notice, then the answer history already holds.
    expect(liveStepAfterRow('msg-pc-1', [{ type: 'system' }, { type: 'text', msgId: 'msg-pc-1' }], [0])).toBe(false)
  })

  it('a line taken before the words of the saved turn opened that turn; one taken after them opened the next', () => {
    const words = { type: 'text', msgId: 'm1' }, step = { type: 'tool_call' }, line = { type: 'user_line' }
    expect(lineTakenAfterTurn(['sent', 'm1'], [line, words, step], 2)).toBe(false)
    expect(lineTakenAfterTurn(['sent', 'm1~1'], [line, words, step], 2)).toBe(false)
    expect(lineTakenAfterTurn(['sent', 'm1'], [line, words, line, step], 3)).toBe(true)
    // The saved turn came before all of this stream: its line starts another one.
    expect(lineTakenAfterTurn(['earlier'], [line, step], 1)).toBe(true)
    expect(lineTakenAfterTurn(['m1'], [words, step, line], 1)).toBe(false)
  })

  it('the timeline asks it for every read of "the live turn goes on after this row"', () => {
    const answerGoesOn = HISTORY.slice(HISTORY.indexOf('const answerGoesOn = '), HISTORY.indexOf('const askedTurns = '))
    const beforeEnd = HISTORY.match(/liveBeforeEnd: ([\s\S]*?),\n\s*\}\)\);/)?.[1] ?? ''
    for (const [name, src] of [['answerGoesOn', answerGoesOn], ['liveBeforeEnd', beforeEnd]] as const) {
      expect(src, name).toMatch(/liveAfterRow\(/)
      // Not by the live turn's size alone, nor by whether it has a row at all.
      expect(src, name).not.toMatch(/members\.length|liveTailStart >= 0/)
    }
    expect(HISTORY).toMatch(/const liveAfterRow = \(msgId: string \| undefined\) => liveTailStart >= 0 && liveStepAfterRow\(msgId, blocks, liveAt\);/)
    // Every live member counts at its own place: a block by its index, a person's line by the block it precedes.
    expect(HISTORY).toMatch(/const liveAt = \(leadingGroup\?\.members \?\? \[\]\)\.flatMap/)
  })
})
