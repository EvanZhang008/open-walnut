/**
 * The scan of tests/core/org/old-text-places-ratchet.test.ts: with the TypeScript checker over src and web/src, how often each
 * file reads or writes a node's words in one of the two places they stood in before every message was a stored message with its
 * own id: the answer kept on a message of the user's (`answer`, a ThreadAnswer) and the card's summary (`reply`).
 *
 * An answer is counted where it is taken off his message: its words read there, or handed on whole (whoever gets it reads them). A mark of it
 * (`.at`, `.interim`) or whether there is one is no read of its words, and what thread-said.ts gave is counted nowhere.
 *
 * Told by type, never by name alone: `answer` and `reply` are words of many other shapes too. In a module of its own so the test
 * runs it in a worker thread (tests/helpers/jsx-spread-key-scan.ts says why). `bun tests/helpers/old-text-places-scan.ts --write`
 * writes the list again after readers went, and refuses to write one that grew.
 */
import fs from 'node:fs'
import path from 'node:path'
import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import ts from 'typescript'

export const PLACES = ['answer_read', 'answer_written', 'summary_read', 'summary_written'] as const
export type Place = (typeof PLACES)[number]
/** By file: how often it does each, those it never does left out. */
export type Pins = Record<string, Partial<Record<Place, number>>>
export interface PlacesScan { places: Pins; /** The lines, by `<file> <place>`. */ lines: Record<string, number[]>; files: number }
export const PINS = 'tests/core/org/old-text-places.json'

const NAMES: ReadonlySet<string> = new Set(['answer', 'text', 'reply', 'replyWhole'])
/** The one module that knows where the words are kept: what it reads is counted nowhere, nor is asking it. */
const MODULE = 'src/core/org/thread-said.ts'
/**
 * Where a field or function of one of these names is declared that is not a card's: a Board's choice, a question's answer, the copies a reflection
 * works on, a tool's own arguments. Each by name: a type written by hand anywhere else for a card (`{ reply?, replyAt? }`, `{ answer?: { text, at } }`) still counts, or its reader
 * would lose the words in silence the day the copies go. One with the words alone (`{ reply?: string }`) is told from nothing else and is not seen.
 */
const OTHERS = ['src/core/boards/', 'src/core/org/reflection/', 'src/core/same-ask.ts', 'src/ops/arg-hints.ts'] as const

export function oldTextPlaces(repoRoot: string): PlacesScan {
  const out: PlacesScan = { places: {}, lines: {}, files: 0 }
  for (const [project, under] of [['tsconfig.json', 'src/'], ['web/tsconfig.json', 'web/src/']] as const) scanProject(repoRoot, project, under, out)
  out.places = Object.fromEntries(Object.entries(out.places).sort(([a], [b]) => (a < b ? -1 : 1)))
  return out
}

function scanProject(repoRoot: string, project: string, under: string, out: PlacesScan): void {
  const config = path.join(repoRoot, project), parsed = ts.parseJsonConfigFileContent(ts.readConfigFile(config, ts.sys.readFile).config, ts.sys, path.dirname(config))
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: { ...parsed.options, noEmit: true } }), checker = program.getTypeChecker()
  /** Some member of the type `t` has every one of these fields. */
  const has = (t: ts.Type | undefined, ...fields: string[]): boolean => {
    if (!t) return false
    const own = checker.getNonNullableType(t)
    return (own.isUnion() ? own.types : [own]).some((m) => fields.every((f) => !!checker.getPropertyOfType(m, f)))
  }
  /** A field or function one of OTHERS declared for itself. */
  const elsewhere = (n: ts.Node, s = checker.getSymbolAtLocation(n)): boolean => {
    const all = (s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s)?.declarations ?? []
    return all.length > 0 && all.every((d) => { const f = path.relative(repoRoot, d.getSourceFile().fileName).split(path.sep).join('/'); return OTHERS.some((o) => f.startsWith(o)) })
  }
  const isAnswer = (t: ts.Type | undefined): boolean => has(t, 'text', 'at')
  const isThread = (t: ts.Type | undefined): boolean => has(t, 'title', 'state') || has(t, 'replyAt') || has(t, 'replyKey')
  /** The field `n` names was declared on a thread, in a type picked from one too. */
  const ofThread = (n: ts.Node): boolean => !!checker.getSymbolAtLocation(n)?.declarations?.some((d) => ts.isPropertySignature(d) && !ts.isTypeLiteralNode(d.parent) && isThread(checker.getTypeAtLocation(d.parent)))
  /** What a write is asked to put (ThreadPatch) is no stored card: a door that looks at it reads none. */
  const isAsked = (t: ts.Type | undefined): boolean => has(t, 'user_words')
  /** Picked from one of a write's fields (`Pick<ThreadPatch, 'reply'>`). */
  const pickedAsked = (n: ts.Node): boolean => !!checker.getSymbolAtLocation(n)?.declarations?.every((d) => ts.isPropertySignature(d) && isAsked(checker.getTypeAtLocation(d.parent)))
  /** The function `n` is handed to takes a `text`, or takes anything. */
  const readsText = (n: ts.Expression): boolean => {
    const takes = checker.getContextualType(n)
    return !takes || !!(checker.getNonNullableType(takes).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)) || has(takes, 'text')
  }
  /** The answer of an exchange (thread-view.ts exchangesOf), which was asked of thread-said.ts when the exchange was made. */
  const ofExchange = (n: ts.Node): boolean => !!checker.getSymbolAtLocation(n)?.declarations?.some((d) => ts.isInterfaceDeclaration(d.parent) && d.parent.name.text === 'ThreadExchange')
  /** The answer `n` names is taken with its words: they are read, or it goes on whole (whoever gets it reads them). Not a mark of it (`.at`, `.interim`), nor whether there is one. */
  const takesWords = (n: ts.Expression): boolean => {
    let at: ts.Node = n
    while (ts.isNonNullExpression(at.parent) || ts.isParenthesizedExpression(at.parent) || ts.isAsExpression(at.parent)) at = at.parent
    const p = at.parent
    if (ts.isPropertyAccessExpression(p)) return p.name.text === 'text'
    if (ts.isPrefixUnaryExpression(p) || ts.isExpressionStatement(p)) return false
    if (ts.isBinaryExpression(p)) {
      const op = p.operatorToken.kind
      // Kept under another name (`a = m.answer`, `a ??= m.answer`), it goes on whole.
      if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment) return p.right === at
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) return p.right === at && !asksOnly(p)
      return op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken ? !asksOnly(p) : false
    }
    if ((ts.isConditionalExpression(p) && p.condition === at) || (ts.isIfStatement(p) && p.expression === at)) return false
    if (asPredicate(at)) return false
    return !ts.isCallExpression(p) || readsText(at as ts.Expression)
  }
  /** `n` is all a `filter`, `find` or `some` asks of an element. */
  const asPredicate = (n: ts.Node): boolean => ts.isArrowFunction(n.parent) && n.parent.body === n && ts.isCallExpression(n.parent.parent) && ts.isPropertyAccessExpression(n.parent.parent.expression) && /^(?:filter|find\w*|some|every)$/.test(n.parent.parent.expression.name.text)
  /** The value of `n` is only asked for being there. */
  const asksOnly = (n: ts.Node): boolean => {
    let at = n
    while (ts.isParenthesizedExpression(at.parent) || (ts.isBinaryExpression(at.parent) && (at.parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || at.parent.operatorToken.kind === ts.SyntaxKind.BarBarToken))) at = at.parent
    const p = at.parent
    return asPredicate(at) || ts.isPrefixUnaryExpression(p) || (ts.isConditionalExpression(p) && p.condition === at) || (ts.isIfStatement(p) && p.expression === at)
  }
  const isSummary = (name: string): boolean => name === 'reply' || name === 'replyWhole'
  const isText = (n: ts.Node): boolean => !!(checker.getNonNullableType(checker.getTypeAtLocation(n)).flags & ts.TypeFlags.StringLike)
  for (const sf of program.getSourceFiles()) {
    const file = path.relative(repoRoot, sf.fileName).split(path.sep).join('/')
    if (sf.isDeclarationFile || !file.startsWith(under) || file === MODULE) continue
    out.files++
    const add = (place: Place, n: ts.Node): void => {
      const of = (out.places[file] ??= {}); of[place] = (of[place] ?? 0) + 1
      ;(out.lines[`${file} ${place}`] ??= []).push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1)
    }
    const visit = (n: ts.Node): void => {
      // The name first: a type is worked out only where it can count.
      if (ts.isPropertyAccessExpression(n) && NAMES.has(n.name.text)) {
        if (elsewhere(n.name)) { ts.forEachChild(n, visit); return }
        const name = n.name.text, written = ts.isBinaryExpression(n.parent) && n.parent.left === n && n.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
        const on = (): ts.Type => checker.getTypeAtLocation(n.expression)
        if (name === 'answer' && written && isAnswer(checker.getTypeAtLocation(n))) add('answer_written', n)
        else if (name === 'answer' && !written && isAnswer(checker.getTypeAtLocation(n)) && !ofExchange(n.name) && takesWords(n)) add('answer_read', n)
        if (isSummary(name) && (isThread(on()) || ofThread(n.name)) && (written || !(isAsked(on()) || pickedAsked(n.name))) && isText(n)) add(written ? 'summary_written' : 'summary_read', n)
      } else if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && NAMES.has(n.argumentExpression.text)) {
        // By a quoted name nobody needs one of these: each is counted, whatever is done with it.
        const name = n.argumentExpression.text, on = checker.getTypeAtLocation(n.expression)
        if (name === 'answer' && isAnswer(checker.getTypeAtLocation(n))) add('answer_read', n)
        if (isSummary(name) && isThread(on) && !isAsked(on)) add('summary_read', n)
      } else if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent) && NAMES.has((n.propertyName ?? n.name).getText(sf))) {
        const name = (n.propertyName ?? n.name).getText(sf), on = checker.getTypeAtLocation(n.parent)
        if (name === 'answer' && isAnswer(checker.getTypeAtLocation(n)) && !ofExchange(n.propertyName ?? n.name)) add('answer_read', n)
        if (isSummary(name) && isThread(on) && !isAsked(on)) add('summary_read', n)
      } else if (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) {
        const name = n.name.getText(sf), given = ts.isPropertyAssignment(n) ? n.initializer : n.name
        const asked = name === 'answer' || name === 'reply' ? checker.getContextualType(n.parent as ts.Expression)?.getProperty(name) : undefined
        if (asked && elsewhere(n, asked)) { ts.forEachChild(n, visit); return }
        if (name === 'answer' && has(checker.getTypeAtLocation(given), 'text', 'at')) add('answer_written', n)
        if (name === 'reply' && isThread(checker.getContextualType(n.parent as ts.Expression))) add('summary_written', n)
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
}

/** What a file does more often than it is pinned for, one line each: where, and what to use instead. */
export function grown(is: PlacesScan, pins: Pins): string[] {
  return Object.entries(is.places).flatMap(([file, of]) => PLACES.flatMap((p) => {
    const n = of[p] ?? 0, had = pins[file]?.[p] ?? 0
    return n > had ? [`${file} (line ${is.lines[`${file} ${p}`]!.join(', ')}): ${p} ${n}, pinned ${had}. ${INSTEAD[p]}`] : []
  }))
}
const READ = 'Ask src/core/org/thread-said.ts (answerTo and cardSays for the words, markedAnswer for an answer with its marks), or requestsOf(thread) (src/core/org/thread-requests.ts) for each message with its id, words and status.'
const WRITE = 'Write through patchThread or setThreadAnswers (src/core/org/threads-store.ts), which file the message.'
const INSTEAD: Record<Place, string> = { answer_read: READ, summary_read: READ, answer_written: WRITE, summary_written: WRITE }

/** One file a line, so two changes to the list meet only where they touch one file. */
export const asText = (pins: Pins): string => `{\n${Object.entries(pins).map(([f, of]) => `  ${JSON.stringify(f)}: ${JSON.stringify(of)}`).join(',\n')}\n}\n`

/** In a worker thread started for it (`workerData.oldTextPlaces`), the scan answers its parent. */
const job = isMainThread ? null : workerData as { oldTextPlaces?: true; repoRoot?: string } | null
if (parentPort && job?.oldTextPlaces && job.repoRoot) parentPort.postMessage(oldTextPlaces(job.repoRoot))
else if (isMainThread && process.argv[1]?.endsWith('old-text-places-scan.ts')) {
  const root = process.cwd(), file = path.join(root, PINS), is = oldTextPlaces(root), more = fs.existsSync(file) ? grown(is, JSON.parse(fs.readFileSync(file, 'utf8')) as Pins) : []
  if (more.length || !process.argv.includes('--write')) { console.log(more.join('\n') || 'No file reads or writes the old places more often than pinned.'); process.exitCode = more.length ? 1 : 0 } else fs.writeFileSync(file, asText(is.places))
}
