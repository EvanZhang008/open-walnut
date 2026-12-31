/**
 * Which of a turn's words fold with its steps, for each engine's shape of a message, live and after a reload:
 *  1. a whole answer followed by more work and one short last line never folds;
 *  2. a line said between two steps folds with them and does not split their fold in two.
 * Live goes the way the stream does (settleWords over the blocks so far, at every point of the turn), a reload
 * the way the saved rows do (shapeTurns, placeRead, joinsQuiet); both ask fold-rows.ts wordsAre. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { callingMessages, joinsQuiet, placeRead, wordsAre } from '@/components/sessions/fold-rows'
import { settleWords, stepGroups, type StepKind } from '@/components/sessions/stream-step-groups'
import { shapeTurns } from '@/utils/turn-shape'
import { AcpHistoryFold } from '../../src/providers/acp-journal-projector.js'
import { splitInternalLines } from '../../src/lib/internal-lines.js'

/** One reply of the model: what it said, and whether it called a tool after saying it. */
interface Reply { says?: string; calls?: boolean }
type Engine = 'claude' | 'acp'
interface Block { type: 'text' | 'tool_call'; msgId?: string; toolUseId?: string; content: string; words?: number }
interface Row { role: 'user' | 'assistant'; text: string; hidden?: string; msgId?: string; tools?: { name: string; result: string }[]; words?: number }

const TABLE = 'North takes the beans.\n\n| Bed | Seed |\n|---|---|\n| North | beans |'
const LINE = 'Reading the bed list.'
const LONG = 'The north bed gets the most sun, so the beans go there first. '.repeat(12)
const LAST = 'The bed list is saved.'

/** The turn as each engine writes it: Claude Code puts a reply's words and calls under one id, an ACP engine writes one item each. */
function written(replies: Reply[], engine: Engine): { blocks: Block[]; rows: Row[] } {
  const blocks: Block[] = []
  const rows: Row[] = [{ role: 'user', text: 'Which seed goes where?', msgId: 'u1' }]
  let item = 0
  const itemId = () => `acp:r1:c1:segment:${item++}`
  replies.forEach((r, i) => {
    const tools = r.calls ? [{ name: 'Read', result: 'ok' }] : undefined
    const saved = r.says ? splitInternalLines(r.says) : { text: '' }
    const said = engine === 'claude' ? `msg_${i}` : itemId()
    if (r.says) blocks.push({ type: 'text', msgId: said, content: r.says, words: i })
    if (engine === 'claude') rows.push({ role: 'assistant', ...saved, msgId: said, ...(tools ? { tools } : {}), ...(r.says ? { words: i } : {}) })
    else if (r.says) rows.push({ role: 'assistant', ...saved, msgId: said, words: i })
    if (r.calls) {
      const call = engine === 'claude' ? said : itemId()
      // An ACP call streams with its own id alone (acp-stream-normalizer.ts), numbered as its row is.
      blocks.push({ type: 'tool_call', content: '', ...(engine === 'claude' ? { msgId: call } : { toolUseId: `${call.replace('segment', 'tool')}:call_0` }) })
      if (engine === 'acp') rows.push({ role: 'assistant', text: '', msgId: call, tools })
    }
  })
  return { blocks, rows }
}

/** What the stream folds with `n` blocks in: which replies' words, and how many folds the turn draws as. */
function live(blocks: Block[], n: number) {
  const shown = blocks.slice(0, n)
  const calling = callingMessages([], shown)
  const kinds = settleWords(shown.map((b): StepKind => (b.type === 'tool_call' ? 'step'
    : wordsAre({ text: splitInternalLines(b.content).text, lines: b.content, msgId: b.msgId }, calling) === 'onTheWay' ? 'words' : 'other')))
  return { folded: shown.flatMap((b, i) => (kinds[i] === 'words' ? [b.words!] : [])), folds: stepGroups(kinds).length }
}

/** What the saved turn folds: a row's words and its calls are two parts, as the history builder cuts them. */
function reload(rows: Row[]) {
  const [turn] = shapeTurns(rows, { isSent: (m) => m.role === 'user', isPerson: (m) => m.role === 'user', isCleanNoAction: () => false, streaming: false })
  const calling = callingMessages(rows, [])
  const parts = rows.flatMap((m, g) => [
    ...(m.role === 'user' || m.text ? [{ m, g, step: false }] : []), ...(m.tools ? [{ m, g, step: true }] : []),
  ])
  const quiet = parts.map(({ m, g, step }) => joinsQuiet(placeRead(turn, g, {
    role: step ? 'step' : 'reads', labelled: false, forcedOpen: false, personAt: 0, liveBeforeEnd: false,
    ...(step || m.role === 'user' ? {} : { words: wordsAre({ text: m.text, lines: m.hidden, msgId: m.msgId, calls: !!m.tools?.length }, calling) }),
  })))
  return {
    folded: parts.flatMap(({ m, step }, i) => (quiet[i] && !step ? [m.words!] : [])),
    folds: quiet.filter((q, i) => q && !quiet[i - 1]).length,
  }
}

const work: Reply = { calls: true }
const CASES: Array<{ name: string; turn: Reply[]; folded: number[]; folds: number; engines?: Engine[] }> = [
  { name: 'an answer with a table, more work, one short last line', turn: [work, { says: TABLE, calls: true }, { says: LAST }], folded: [], folds: 2 },
  { name: 'a line between two steps', turn: [work, { says: LINE, calls: true }, work, { says: TABLE }], folded: [1], folds: 1 },
  { name: 'a line before each step', turn: [{ says: LINE, calls: true }, { says: LINE, calls: true }, { says: LAST }], folded: [0, 1], folds: 1 },
  { name: 'long plain words before a step fold as a short line does', turn: [work, { says: LONG, calls: true }, work, { says: LAST }], folded: [1], folds: 1 },
  { name: 'plain words the agent marked as the answer', turn: [work, { says: `<walnut-answer>\n${LINE}`, calls: true }, { says: LAST }], folded: [], folds: 2 },
  { name: 'words the turn ended on', turn: [work, { says: LONG }], folded: [], folds: 1 },
  { name: 'an answer, then other words with no call between them', turn: [work, { says: LONG }, { says: LAST }], folded: [], folds: 1 },
  { name: 'an answer, then a line with the call it leads to', turn: [work, { says: LONG }, { says: LINE, calls: true }, { says: LAST }], folded: [2], folds: 2 },
  { name: 'plain words marked self-closing', turn: [work, { says: `<walnut-answer/> ${LINE}`, calls: true }, { says: LAST }], folded: [], folds: 2 },
  // Only Claude Code goes on past a reply with no call (a note sent it on): that is where it stopped to speak.
  { name: 'a reply with no call, sent on to more work', turn: [work, { says: LINE }, work, { says: LAST }], folded: [], folds: 2, engines: ['claude'] },
]

describe('a turn\'s words fold alike live and after a reload', () => {
  for (const c of CASES) for (const engine of c.engines ?? (['claude', 'acp'] as const)) {
    it(`${engine}: ${c.name}`, () => {
      const { blocks, rows } = written(c.turn, engine)
      expect(reload(rows)).toEqual({ folded: c.folded, folds: c.folds })
      expect(live(blocks, blocks.length)).toEqual({ folded: c.folded, folds: c.folds })
      // While it runs: words shown stay where they are until their own call comes, and never open again after it.
      for (let n = 1; n < blocks.length; n++) {
        const callIn = new Set(blocks.slice(0, n).flatMap((b, i) => (b.type === 'tool_call' && blocks[i - 1]?.words !== undefined ? [blocks[i - 1]!.words!] : [])))
        expect(live(blocks, n).folded, `${n} blocks in`).toEqual(c.folded.filter((w) => callIn.has(w)))
      }
    })
  }

  it('an ACP engine\'s rows are items of their own, under the ids the rule reads', () => {
    const fold = new AcpHistoryFold('r1')
    const update = (u: Record<string, unknown>) => fold.push({ kind: 'acp', ts: 1, source: 'live', frame: { method: 'session/update', params: { update: u } } } as never)
    fold.push({ kind: 'meta', ts: 1, event: { type: 'prompt-accepted', commandId: 'c1', walnutMessageId: 'w1', text: 'Which seed goes where?' } } as never)
    update({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: LINE } })
    const read = () => {
      const said = fold.messages.find((m) => m.role === 'assistant' && m.text)!
      return wordsAre({ text: said.text, msgId: said.msgId }, callingMessages(fold.messages, []))
    }
    const before = read()
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read', kind: 'read', rawInput: {} })
    expect([before, read()]).toEqual(['stands', 'onTheWay'])
    const [said, call] = fold.messages.filter((m) => m.role === 'assistant')
    expect([said?.text, said?.tools, call?.tools?.length]).toEqual([LINE, undefined, 1])
    expect(said!.msgId).not.toBe(call!.msgId)
  })

  it('an ACP turn half saved and half live reads its items by their number, whichever side holds them', () => {
    const id = (n: number, kind = 'segment', turn = 'c1') => `acp:r1:${turn}:${kind}:${n}`
    const said = { role: 'assistant', text: LINE, msgId: id(1) }
    const call = (n: number, turn?: string) => ({ type: 'tool_call', toolUseId: `${id(n, 'tool', turn)}:call_0` })
    const reads = (blocks: Parameters<typeof callingMessages>[1], rows = [said]) => callingMessages(rows, blocks).has(id(1))
    expect(reads([call(2)])).toBe(true)
    // A call from before the words, whose own live copy has not come yet; one of the next turn; one after other words.
    expect(reads([call(0)])).toBe(false)
    expect(reads([call(2, 'c2')])).toBe(false)
    expect(reads([{ type: 'text', msgId: id(2) }, call(3)])).toBe(false)
    // A sub-agent's call is not the session's.
    expect(reads([{ ...call(2), parentToolUseId: 't0' }])).toBe(false)
  })
})
