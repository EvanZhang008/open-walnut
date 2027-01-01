/**
 * Every reader of a turn's words for a card joins them by the one rule (src/lib/card-turn.ts
 * joinTurnWords; 2026-12-06: the turn-end write let the later message win for a thread two messages
 * spoke for, and a card kept only a few added sentences while the answer was on no card).
 *
 * Per function, as tests/lib/card-tag-readers-guard.test.ts is (review 1206 r1, F5: a per-file check
 * let a new reader pass in a file that already named the rule). A reader is a function, in the server
 * or the web client, that calls readCardTurn or readTurnBlocks or takes a turn's lines by message (a parameter typed
 * `CardRead[]`, `(readonly CardTag[])[]`, `CardTag[][]`, `Pick<CardRead, ...>[]` or `{ cards: CardTag[] }[]`).
 * Each one calls the rule itself (turn-words.ts cardsWithWords or joined, turnWordsOf, turnPiecesOf or joinTurnWords), or is
 * listed below with why it needs none; one that only hands the lines on names the function it hands
 * them to, which must be a reader that joins or hands on in turn. A new reader fails here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const ROOT = path.resolve(import.meta.dirname, '../..')
const DIRS = ['src', 'web/src']
const RULE = new Set(['cardsWithWords', 'joined', 'turnWordsOf', 'turnPiecesOf', 'joinTurnWords'])
const TURN_TYPE = /\bTurnLine\s*\[\]|\bTurnPiece\s*\[\]|\bCardRead\s*\[\]|Array<\s*(?:CardRead\b|Pick<\s*CardRead\b|\{\s*cards:|(?:readonly\s+)?CardTag\[\])|\(\s*readonly\s+CardTag\[\]\s*\)\s*\[\]|CardTag\[\]\s*\[\]|Pick<\s*CardRead\b[^>]*>\s*\[\]|\{\s*cards:\s*(?:readonly\s+)?CardTag\[\]\s*\}\s*\[\]/u

type Why = { why: string } | { handsTo: string; why: string }
/** Readers that join no words themselves, each with why (`file:function`). */
const LISTED: Record<string, Why> = {
  'src/lib/card-turn.ts:turnPiecesOf': { why: 'the rule\'s own input: each message\'s piece for one thread, which joinTurnWords joins' },
  'src/lib/card-turn-blocks.ts:readTurnBlocks': { why: 'gives each block of a message as a read of its own; its callers join the words' },
  'src/lib/card-turn-blocks.ts:decidedLast': { why: 'puts the line that ends a card last of its message, its words with it; joins none' },
  'src/lib/card-turn-blocks.ts:ownWords': { why: 'takes words two lines share off the card that has others in the message; joins none' },
  'src/lib/card-turn.ts:turnOpensCards': { why: 'reads only whether an opening line came, no words' },
  'src/lib/card-turn.ts:turnPairsRow': { why: 'the log row: thread ids and counts, no words' },
  'src/lib/card-stream.ts:endLines': { why: 'the live card\'s ends: each thread\'s newest line state in the turn (answered or done; a merge or close line files none), never its words, which come joined from cardStreamParts' },
  'src/core/org/reply-card-decision.ts:turnLinesNow': { why: 'names each message\'s lines as the threads are now, before every reader joins them' },
  'src/core/org/reply-card-earlier.ts:markedWords': { why: 'what the turn said under <walnut-answer> outside every line\'s words, which are no thread\'s yet' },
  'src/core/org/reply-card-earlier.ts:wordsBelowReceipt': { why: 'whether the turn\'s last words stand below an emoji with no state, on no card: it files none of them' },
  'src/core/org/turn-arrivals.ts:afterTheLines': { why: 'where the last line of each card stands in the turn, against when his messages came; reads no words' },
  'src/core/org/reply-card-earlier.ts:wordsToTell': { why: 'what the turn said on no card, for its agent to be told: it files none of it' },
  'src/core/org/reply-card-earlier.ts:earlierLines': { why: 'the state and latest of the newest line per thread; its caller joins the words (reply-card-merged.ts turnWordsNow)' },
  'src/core/org/reply-card-apart.ts:apartFirst': { why: 'renames the thread each message\'s lines speak for after his tangent left for its own card (threads_apart_own_card); reads no words' },
  'src/core/org/turn-words.ts:withGivenWords': { why: 'adds a message of words with no line of its own as one more line; the readers of the lines join them' },
  'src/core/org/turn-words.ts:saysOfAll': { why: 'the state a line says once it holds the turn\'s words (an answer before a working line is news): states alone; cardsWithWords joins the words' },
  'src/core/org/turn-words.ts:saidOfRequests': { why: 'the Requests the lines name (continues, replaces, same, follows, request): numbers and titles, never words' },
  'src/core/org/turn-words.ts:byRequest': { why: 'sorts the turn\'s pieces by the Request each line names; cardsWithWords joins each group\'s words' },
  'src/core/org/turn-questions.ts:askedBefore': { why: 'the decisions a later line of their card came after: their question alone, never their words' },
  'src/core/org/turn-words.ts:answerLast': { why: 'the order of those groups where owed words came after the answer; cardsWithWords joins each group\'s words' },
  'src/core/org/turn-words.ts:ownPieces': { why: 'the pieces a thread\'s own line holds; its caller joins them (answered-in-turn.ts)' },
  'src/core/org/answered-in-turn.ts:turnAnswered': { why: 'hands the turn\'s lines to answeredInTurn, which joins their words by the turn\'s rule' },
  'src/core/org/turn-words.ts:withPlace': { why: 'the Request a group\'s own line names, put on the card\'s line; its caller joins the words' },
  'src/core/org/turn-words.ts:linesByMessage': { why: 'gives each line its place in the turn, its words as read' },
  'src/core/org/turn-words.ts:turnPieces': { why: 'the join\'s own input: each line\'s words and the thread they land on, which joined joins' },
  'src/core/org/reply-card.ts:applyReplyCards': { handsTo: 'src/core/org/reply-card-merged.ts:turnWordsNow', why: 'its lines come back with the turn\'s words (turn-words.ts cardsWithWords)' },
  'src/core/org/reply-card-merged.ts:afterMerges': { handsTo: 'src/core/org/reply-card-merged.ts:linesAfterMerges', why: 'its lines come back with the turn\'s words once the merges are written' },
  'src/core/org/turn-words.ts:turnLines': { why: 'gives each line its place in the turn, its words as read; the readers of the lines join them' },
  'src/core/org/reply-card-told.ts:readRefusals': { why: 'reads each message\'s read errors to tell them, no thread\'s words' },
  'src/core/org/reply-card-stop.ts:turnLinesSoFar': { why: 'the Stop check\'s lines of the turn so far, for the threads they place or name (decision B): thread ids and placing attributes, never words' },
  'src/core/org/reply-card-stop.ts:check': { why: 'the Stop check of one message: which lines it holds, read with no words (their part is dropped)' },
  'src/core/org/reply-held-decision.ts:askHeldDecisions': { why: 'the decision one held reply asks, stored before the turn\'s end, whose write joins the turn\'s words' },
  'src/core/org/thread-chat-first.ts:placementLines': { why: 'names each message\'s lines as the threads are now for where his chat-only messages go (threads_chat_first): thread ids and placing attributes, never words' },
  'src/core/org/thread-chat-first.ts:withChatPlaced': { why: 'the threads as they read once his chat-only messages are on them, for the reader that joins the words (turn-words.ts byRequest): thread ids and placing attributes, never a card\'s words' },
  'src/core/org/thread-chat-first.ts:joinBeforeLines': { why: 'joins his chat-only messages to the one thread the turn\'s lines write, before those lines are written (placeTurn): thread ids and a line\'s state only, never a card\'s words' },
  'src/core/org/thread-chat-back.ts:chatLinesBack': { why: 'which chat lines of his an earlier turn left on no thread the turn\'s lines name by continues: no words of the reply read' },
  'src/core/org/thread-chat-back.ts:backOn': { why: 'chatLinesBack\'s and chatAsFiled\'s own look for those chat lines, by the numbers and ids the lines name: no words of the reply read' },
  'src/core/org/thread-chat-back.ts:chatAsFiled': { why: 'the same, and the threads as they read once his chat lines are on them, for the reader that joins the words: thread ids, numbers and states, never a card\'s words' },
  'src/core/org/reply-card-named-chat.ts:namedChat': { why: 'which chat-only messages of his the turn\'s lines name by continues: no words read' },
  'src/core/org/reply-card-named-chat.ts:linesNamingChat': { why: 'takes a number off a line whose message stands elsewhere: no words read' },
  'src/core/org/thread-chat-first.ts:settleChatFirst': { why: 'places his chat-only messages by which threads the turn\'s lines write (placeTurn): thread ids only, never a card\'s words' },
  'src/core/org/thread-for-now.ts:settleForNow': { why: 'places his messages\' threads Walnut opened by the turn\'s lines, read as the turn end\'s write reads them (merge, apart, under and which threads they write): thread ids and placing attributes, never a card\'s words' },
  'src/core/org/turn-words.ts:withRequest': { why: 'a Request\'s title an earlier line of the turn gave, kept on the card\'s last line: a title and its about, never a card\'s words' },
  'src/core/org/reply-card.ts:writeCards': { handsTo: 'src/core/org/reply-part-answers.ts:filePartAnswers', why: 'hands the turn\'s lines to the per-question split; the cards it writes come joined (turn-words.ts)' },
  'src/core/org/reply-part-answers.ts:filePartAnswers': { handsTo: 'src/core/org/reply-part-answers.ts:partAnswers', why: 'files what partAnswers gives' },
  'src/core/org/reply-part-answers.ts:partAnswers': { handsTo: 'src/core/org/reply-part-answers.ts:partByMessage', why: 'its lines come joined; after a merge each question\'s words come from partByMessage' },
}

interface Reader { id: string; calls: Set<string> }

/** The readers of a turn's lines in one source file, by function. */
function readersIn(file: string, text: string): Reader[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const out: Reader[] = []
  const visit = (n: ts.Node, owner: string) => {
    let name = owner
    if (ts.isFunctionDeclaration(n) && n.name) name = n.name.text
    else if (ts.isMethodDeclaration(n) && ts.isIdentifier(n.name)) name = n.name.text
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) name = n.name.text
    if (ts.isFunctionLike(n) && 'body' in n && n.body) {
      const calls = new Set<string>()
      // A call by name or through a module (`(await import(...)).filePartAnswers(...)`).
      const walk = (m: ts.Node) => {
        if (ts.isCallExpression(m)) {
          if (ts.isIdentifier(m.expression)) calls.add(m.expression.text)
          else if (ts.isPropertyAccessExpression(m.expression)) calls.add(m.expression.name.text)
        }
        ts.forEachChild(m, walk)
      }
      walk(n.body)
      const typed = n.parameters.some((p) => p.type && TURN_TYPE.test(p.type.getText(sf)))
      // An inner function is its outer one's: one reader per named function.
      const reads = typed || calls.has('readCardTurn') || calls.has('readTurnBlocks')
      if (reads && !out.some((r) => r.id === `${file}:${name}`)) out.push({ id: `${file}:${name}`, calls })
      else if (reads) for (const c of calls) out.find((r) => r.id === `${file}:${name}`)!.calls.add(c)
    }
    ts.forEachChild(n, (c) => visit(c, name))
  }
  visit(sf, '<top>')
  return out
}

function files(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'dist' ? [] : files(rel)
    return /\.(ts|tsx)$/u.test(e.name) && !/\.d\.ts$|\.test\.|\.spec\./u.test(e.name) ? [rel] : []
  })
}

const sources = new Map(DIRS.flatMap(files).map((f) => [f, fs.readFileSync(path.join(ROOT, f), 'utf8')] as const))
const scan = (src: ReadonlyMap<string, string>): Reader[] => [...src].filter(([, t]) => /CardRead|CardTag\[\]|readCardTurn|readTurnBlocks/u.test(t)).flatMap(([f, t]) => readersIn(f, t))

/** Readers that neither join nor are listed, nor hand on to one that does. */
function lost(readers: readonly Reader[]): string[] {
  const byId = new Map(readers.map((r) => [r.id, r]))
  return readers.filter((r) => {
    if ([...r.calls].some((c) => RULE.has(c))) return false
    const l = LISTED[r.id]
    if (!l) return true
    if (!('handsTo' in l)) return false
    // It hands the lines on: it calls that function, which is a reader.
    return !r.calls.has(l.handsTo.split(':')[1]!) || !byId.has(l.handsTo)
  }).map((r) => r.id)
}

const readers = scan(sources)

describe('the readers of a turn\'s words for a card', () => {
  it('are found where they are known to be (the scan works)', () => {
    const ids = readers.map((r) => r.id)
    for (const known of ['src/lib/card-stream.ts:cardStreamParts', 'src/core/org/reply-card.ts:applyReplyCards', 'src/core/org/reply-card-earlier.ts:partsFromTurn', 'src/core/org/reply-part-answers.ts:partByMessage', 'src/core/org/turn-words.ts:cardsWithWords']) expect(ids).toContain(known)
  })

  it('each joins a thread\'s words by the turn\'s rule, or is listed with why not', () => {
    expect(lost(readers), 'a reader that picks one message\'s words by itself: join them with core/org/turn-words.ts or lib/card-turn.ts turnWordsOf, or list it with why').toEqual([])
  })

  it('lists no function that is no reader any more', () => {
    const ids = new Set(readers.map((r) => r.id))
    for (const id of Object.keys(LISTED)) expect(ids.has(id), id).toBe(true)
  })

  // The reviewer's mutations: a new reader in a file that already joins (reply-card.ts), one typed by its parameter only.
  it('fails for a new reader in a file that already calls the rule', () => {
    const f = 'src/core/org/reply-card.ts'
    const mutant = new Map(sources).set(f, `${sources.get(f)}\nfunction newestWords(messages: string[]) { return readCardTurn(messages, { reply: true }).at(-1)!.cards }\n`)
    expect(lost(scan(mutant))).toEqual([`${f}:newestWords`])
  })
  it('fails for a reader that takes the lines by message without reading them itself', () => {
    const f = 'src/core/org/reply-card-earlier.ts'
    for (const param of ['reads: CardRead[]', 'blocks: CardTag[][]', 'reads: readonly Pick<CardRead, \'cards\'>[]', 'lines: Array<{ cards: CardTag[] }>', 'lines: { cards: CardTag[] }[]', 'blocks: ReadonlyArray<readonly CardTag[]>']) {
      const mutant = new Map(sources).set(f, `${sources.get(f)}\nconst lastPart = (${param}) => ''\n`)
      expect(lost(scan(mutant)), param).toEqual([`${f}:lastPart`])
    }
  })
})
