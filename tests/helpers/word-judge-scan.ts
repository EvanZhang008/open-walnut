/**
 * Finds, in the syntax tree of one source file, the three shapes a rule takes that judges meaning from
 * words: a list of everyday words (a regex, a Set, an array) in any language, a floor on how long a text is, and
 * a folded text compared with another or looked up in it. Used by tests/core/no-word-judging-ratchet.test.ts.
 * It sees shapes, not intent: a format, a search index and a safety gate have them too, and are listed
 * there with their reason.
 */
import ts from 'typescript'

export type WordJudgeKind = 'words' | 'floor' | 'same'
export interface WordJudgeHit { owner: string; kind: WordJudgeKind; line: number; code: string }

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/
/** Words only prose holds: two of them in one list tell everyday language from the values of a type. */
const EVERYDAY = new Set(('the and you your yours not no yes yep ok okay thanks thank please what why how who should again never '
  + 'sorry need needs want i me my we it this that he his can could would did does do is are was').split(' '))
/** What a text of a person or an agent is called where its length is read. */
const TEXT_NAME = /text|words?\b|said|body|reason|answer|reply|title|quote|line|sentence|summary|prose|trim\(\)|norm|clean|bare/i
/** A function that folds a text before it is compared. */
const FOLDS = /^(?:\w+\.)?(?:\w*(?:norm|flat|fold|squash|collapse|tidy|bare|plain|clean|exact)\w*|\w*(?:words|text|ask|title)key|key|askKey|\w*Words(?:Of)?|words)$/i
/** Folding names that hold no prose: a host, an address, a tag, a model id, a stored key; and a fold of the page (open or shut). */
const NOT_PROSE = /(?:hosts?|hostkey|addr|address|engine|tag|catalogid|model|separators|shortcuts|passwords|revision|start|folder\w*)$|fold(?:key|group\w*|panel\w*|isopen|edid|store)$|^isfold$|^path\.|folder(?:key|of|safeid)$/i
/** A function called just key folds words only when the file's own key does. */
const KEY_FOLDS = /\bkey\s*(?:=|\()[^\n]*(?:toLowerCase|\.replace\(|norm|flat|fold)/

const decode = (s: string): string => s.replace(/\\+u\{?([0-9a-fA-F]{4,5})\}?/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))

/** The words a regex source names, a group and an alternation at a time. */
function wordsOf(source: string): string[] {
  const s = decode(source).replace(/\[[^\]]*\]/g, ' ').replace(/\(\?(?:[:=!]|<[=!]|<\w+>)/g, '(').replace(/\\+[bBsSwWdD]/g, ' ')
  if (!s.includes('|') && !CJK.test(s)) return []
  return s.split(/[|()]/).map((w) => w.replace(/[\\^$?*+.{}\d,/`'"]/g, ' ').trim()).filter((w) => /^[a-z][a-z' ]+$/i.test(w) || CJK.test(w))
}
const everyday = (words: readonly string[]): boolean => words.some((w) => CJK.test(w))
  || new Set(words.flatMap((w) => w.toLowerCase().split(/ +/)).filter((w) => EVERYDAY.has(w))).size >= 2

/** A list of short entries, everyday words among them: sentences of a page are no word list. */
const shortWords = (list: readonly string[]): boolean => list.length > 1 && list.every((w) => w.length <= 24 && w.split(' ').length <= 3) && everyday(list)
const COMPARES = new Set([ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken])
const LOOKS_UP = /^(?:includes|startsWith|endsWith|indexOf|has|get)$/
/** A value the code itself writes (a literal, undefined, null): the folded text is read as a format's own word. */
const isWritten = (x: ts.Node): boolean => ts.isStringLiteralLike(x) || ts.isNumericLiteral(x) || x.kind === ts.SyntaxKind.NullKeyword
  || x.kind === ts.SyntaxKind.TrueKeyword || x.kind === ts.SyntaxKind.FalseKeyword || (ts.isIdentifier(x) && x.text === 'undefined')

/**
 * A look at the text first, for time: parsing the whole tree takes half a minute of CPU. It may pass a file
 * with none of the shapes, and never drops one that has them: each test asks for less than the scan does.
 */
const EVERY = [...EVERYDAY].join('|')
/** An entry of a list: after its bracket or a comma, a comment between them or not. */
const IN_QUOTES = new RegExp(`[[,]\\s*(?:(?://[^\\n]*|/\\*[^*]*\\*/)\\s*)*['"\`](?:[\\w']+ ){0,2}(${EVERY})(?=(?: [\\w']+){0,2}['"\`]\\s*(?:[,\\]]|/[/*]))`, 'gi')
const IN_LINE = new RegExp(`(?<![a-z])(?:${EVERY})(?![a-z])`, 'gi')
const MAY_FLOOR = new RegExp(String.raw`\.length\s*(?:(?:<(?!=)|>=)\s*(?:[4-9]|\d[\d_]|[A-Z])|<=\s*(?:[89]|\d[\d_]|(?:[A-Z\d]+_)*MIN)|>\s*(?:[A-Z\d]+_)*MIN)`
  + String.raw`|(?<![\w$.])(?:(?:[4-9]|\d[\d_]+|[A-Z][A-Z\d_]*)\s*(?:>(?!=)|<=)|(?:[89]|\d[\d_]+)\s*>=|(?:[A-Z\d]+_)*MIN(?:_[A-Z]+)?\s*[<>]=?)\s*[^;]{1,120}?\.length\b`)
const MAY_FOLD = /(?:norm|flat|fold|squash|collapse|tidy|bare|plain|clean|exact|words|key)\w*\s*\(/gi
const twoOf = (found: Iterable<string>): boolean => new Set([...found].map((w) => w.toLowerCase())).size >= 2
/** Whether a folding call stands in a comparison or a lookup: right after it, or before it once its brackets close. */
function comparesFolded(text: string): boolean {
  for (const m of text.matchAll(MAY_FOLD)) {
    const before = /^([^]*?)\.?([\w.]*)$/.exec(text.slice(Math.max(0, m.index - 80), m.index))!
    if (!isFoldIn(text, before[2]! + m[0].slice(0, -1).trim())) continue
    if (/(?:[=!]==|\.(?:includes|startsWith|endsWith|indexOf|has|get)\()\s*$/.test(before[1]!)) return true
    let at = m.index + m[0].length - 1, depth = 0
    const from = at
    do depth += text[at] === '(' ? 1 : text[at] === ')' ? -1 : 0; while (depth && ++at < text.length)
    // A quote or a slash inside may hold a bracket of its own: then the scan decides.
    const after = text.slice(at + 1, at + 160)
    if (/['"`/]/.test(text.slice(from, at)) ? /[=!]==|\.(?:includes|startsWith|endsWith|indexOf|has|get)\(/.test(text.slice(from, at + 160))
      : /^\s*(?:\.(?:slice|substring|trim)\([^)]*\)\s*)*(?:[=!]==|\??\.(?:includes|startsWith|endsWith|indexOf|has|get)\()/.test(after)) return true
  }
  return false
}
export function mayJudge(text: string): boolean {
  if (MAY_FLOOR.test(text) || CJK.test(text) || /\\u\{?[3-9a-d][0-9a-f]{3}/i.test(text)) return true
  for (const m of text.matchAll(/RegExp\(|new Set(?:<[^\n]*>)?\(\s*\[|['"`]\.split\(/g)) {
    // A regex is looked at a page on, a Set to its end, a split list at the text before it.
    const part = m[0] === 'RegExp(' ? text.slice(m.index, m.index + 3000) : m[0].startsWith('new') ? text.slice(m.index, text.indexOf('])', m.index) + 1 || undefined) : text.slice(Math.max(0, m.index - 3000), m.index)
    if ((m[0] !== 'RegExp(' || part.includes('|')) && twoOf(part.match(IN_LINE) ?? [])) return true
  }
  if (twoOf([...text.matchAll(IN_QUOTES)].map((m) => m[1]!)) || comparesFolded(text) || localFolds(text).length) return true
  return text.split('\n').some((l) => l.includes('|') && l.includes('/') && !/^\s*(?:\*|\/\/)/.test(l) && twoOf(l.match(IN_LINE) ?? []))
}
/** The file's own helpers that fold by another name, one line each: `const said = (t) => flat(ownPart(t))`. One that compares is no text. */
const LOCAL_FOLD = /^\s*(?:export )?(?:const|function) (\w+)\b(?!.*(?:[=!]==|\.(?:includes|startsWith|endsWith|some|every|has|test)\()).*(?:\.replace\(\/\\s\+\/gu?,|\b(?:flat|norm|squash|collapse|plain|bare|tidy)\().*$/gm
const localFolds = (text: string): string[] => [...text.matchAll(LOCAL_FOLD)].filter((m) => /=>|function/.test(m[0])).map((m) => m[1]!)
const isFoldIn = (text: string, name: string): boolean => FOLDS.test(name) && !NOT_PROSE.test(name) && (!/^(?:\w+\.)?key$/i.test(name) || KEY_FOLDS.test(text))

export function wordJudgesIn(file: string, text: string, every = false): WordJudgeHit[] {
  if (!every && !mayJudge(text)) return []
  // Without its doc comments and parent links a file parses faster.
  const sf = ts.createSourceFile(file, text, { languageVersion: ts.ScriptTarget.Latest, jsDocParsingMode: ts.JSDocParsingMode.ParseNone }, false, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const hits: WordJudgeHit[] = []
  /** The top-level name the nodes being visited stand in. */
  let owner = '?'
  const add = (n: ts.Node, kind: WordJudgeKind): void => {
    hits.push({ owner, kind, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, code: decode(n.getText(sf)).replace(/\s+/g, ' ').slice(0, 100) })
  }
  const locals = new Set(localFolds(text))
  /** The arrays already told as their Set's. */
  const counted = new Set<ts.Node>()
  const stringsIn = (list: ts.ArrayLiteralExpression): string[] => list.elements.filter(ts.isStringLiteralLike).map((e) => e.text)
  /** Whether a value is a text just folded: norm(x), and norm(x).slice(0, 60). */
  const folds = (x: ts.Node): boolean => ts.isCallExpression(x) && x.arguments.length > 0 && (isFoldIn(text, x.expression.getText(sf)) || locals.has(x.expression.getText(sf))
    || (ts.isPropertyAccessExpression(x.expression) && /^(?:slice|substring|trim)$/.test(x.expression.name.text) && folds(x.expression.expression)))
  /** `if (body.length < N) body += more`: a buffer filled to its cap, no judgement of what it holds. */
  const fills = new Map<ts.Node, string>()
  const visit = (n: ts.Node): void => {
    const filled = fills.get(n) ?? (ts.isIfStatement(n) ? /^\{?\s*([\w.]+?)(?:\.push\(|\s*\+=)/.exec(n.thenStatement.getText(sf))?.[1] : undefined)
    if (filled) for (const c of ts.isIfStatement(n) ? [n.expression] : n.getChildren(sf)) fills.set(c, filled)
    if (n.kind === ts.SyntaxKind.RegularExpressionLiteral && everyday(wordsOf(n.getText(sf).replace(/[a-z]*$/, '')))) add(n, 'words')
    if (ts.isNewExpression(n) && n.arguments?.[0]) {
      const made = n.expression.getText(sf), arg = n.arguments[0]
      if (made === 'RegExp' && everyday(wordsOf(arg.getText(sf)))) add(n, 'words')
      if (made === 'Set' && ts.isArrayLiteralExpression(arg) && everyday(stringsIn(arg))) { add(n, 'words'); counted.add(arg) }
    }
    if (ts.isArrayLiteralExpression(n) && !counted.has(n) && shortWords(stringsIn(n))) add(n, 'words')
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.arguments[0]) {
      const { name, expression: of } = n.expression
      // 'the and of'.split(' ') is a list too.
      if (name.text === 'split' && ts.isStringLiteralLike(of) && shortWords(of.text.split(/[\s,|]+/))) add(n, 'words')
      // A folded text looked up in another: contained, at its start, in a set of folded texts.
      if (LOOKS_UP.test(name.text) && (folds(n.arguments[0]) || (folds(of) && !isWritten(n.arguments[0])))) add(n, 'same')
    }
    if (ts.isBinaryExpression(n)) {
      const filling = n.operatorToken.kind === ts.SyntaxKind.LessThanToken && n.left.getText(sf) === `${fills.get(n)}.length`
      const op = n.operatorToken.kind
      const K = ts.SyntaxKind
      const isLength = (x: ts.Node): boolean => ts.isPropertyAccessExpression(x) && x.name.text === 'length' && TEXT_NAME.test(x.expression.getText(sf))
      const [len, bound, below] = isLength(n.left) ? [n.left, n.right, op === K.LessThanToken || op === K.GreaterThanEqualsToken] : [n.right, n.left, op === K.GreaterThanToken || op === K.LessThanEqualsToken]
      const lengthOf = (x: ts.Node): boolean => ts.isPropertyAccessExpression(x) && x.name.text === 'length'
      const isMin = (x: ts.Node): boolean => COMPARES.has(op) && ts.isIdentifier(x) && /^(?:[A-Z0-9]+_)*MIN(?:_(?:CHARS|WORDS|LETTERS|LEN|LENGTH))?$/.test(x.text)
      const literal = ts.isNumericLiteral(bound) ? Number(bound.text) : undefined
      const named = ts.isIdentifier(bound) && /^[A-Z][A-Z0-9_]*$/.test(bound.text) ? bound.text : undefined
      // A floor ("under N is not a real one"), or a short text told by a small number; a cap (> MAX) is neither.
      if (filling) { /* a cap, whatever its name */ }
      else if (isLength(len) && ((below && ((literal ?? 0) >= 4 || (named && !/_?MAX/.test(named)))) || (op === K.LessThanEqualsToken && (literal ?? 0) >= 8 && literal! <= 400))) add(n, 'floor')
      // "Shorter than X_MAX is only a note" judges by length too; "fits in X_MAX" is written <=.
      else if (isLength(len) && op === K.LessThanToken && below && named) add(n, 'floor')
      // A minimum by its name (CUT_MIN, RESEND_MIN_CHARS) is a floor whatever the text is called.
      else if (isMin(n.right) && lengthOf(n.left) || isMin(n.left) && lengthOf(n.right)) add(n, 'floor')
      if ((op === K.EqualsEqualsEqualsToken || op === K.ExclamationEqualsEqualsToken)
        && ((folds(n.left) && !isWritten(n.right)) || (folds(n.right) && !isWritten(n.left)))) add(n, 'same')
    }
    ts.forEachChild(n, visit)
  }
  for (const st of sf.statements) {
    owner = (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name ? st.name.text : '?'
    if (!ts.isVariableStatement(st)) { visit(st); continue }
    for (const d of st.declarationList.declarations) { owner = d.name.getText(sf); visit(d) }
  }
  return hits
}
