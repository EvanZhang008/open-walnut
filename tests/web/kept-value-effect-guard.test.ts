/**
 * What useSameSet, useSameByKey or useSameOrder (web/src/hooks/useSameSet.ts) hands back, in the deps of a plain effect, is an effect
 * that can be missed: the value is kept in a ref while drawing, and React drops a draw whose state came out as it was, its effects
 * with it, but keeps the deps that draw noted (web/src/hooks/useCommittedEffect.ts; 2026-12-31: the number on the Threads tab stayed
 * one more than the list beside it). It is safe only where what is kept is made of props, state and stores read through a hook alone,
 * for then React drops no draw it changed in.
 *
 * So each such value is listed here with where it comes from, or its effect is a useCommittedEffect. A name made of the value counts as
 * the value (`const n = ids.size`). Only these hooks: nothing else that is kept while drawing is looked for.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import path from 'node:path'
import ts from 'typescript'
import { loadSources } from '../helpers/source-files'

const ROOT = path.resolve(import.meta.dirname, '../..')
const HOOKS = 'web/src/hooks/useSameSet.ts'
/** `file value = hook`, and what it is made of. */
const LISTED: Record<string, string> = {
  'components/chat/ComposerControlsBar.tsx inline = useSameByKey': 'the row\'s `controls`, a prop',
  'components/tasks/TodoPanel.tsx knownTaskIds = useSameSet': 'the ids of `tasks`, a prop',
  'components/tasks/TodoPanel.tsx liveGroupKeys = useSameSet': 'the projects of `tasks`, a prop, and whether a search is on, a state',
}

const PLAIN_EFFECT = /^(React\.)?use(Layout|Insertion)?Effect$/
/** The values of `text` that one of `hooks` keeps and that a plain effect goes by. */
function keptInEffects(file: string, text: string, hooks: ReadonlySet<string>): string[] {
  const out: string[] = []
  const names = (n: ts.Node, among: ReadonlySet<string>): boolean => !ts.isFunctionLike(n) && ((ts.isIdentifier(n) && among.has(n.text)) || !!ts.forEachChild(n, (c) => names(c, among)))
  const each = (n: ts.Node, visit: (n: ts.Node) => void): void => { visit(n); ts.forEachChild(n, (c) => each(c, visit)) }
  const callee = (n: ts.Node | undefined): string => (n && ts.isCallExpression(n) ? n.expression.getText() : '')
  each(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS), (kept) => {
    if (!ts.isVariableDeclaration(kept) || !hooks.has(callee(kept.initializer))) return
    // The component or hook it is a value of: the block it stands in.
    const body = kept.parent.parent.parent, from = new Set([kept.name.getText()])
    let hit = false
    each(body, (n) => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && !/^(React\.)?use(State|Ref|Reducer)$/.test(callee(n.initializer)) && names(n.initializer, from)) from.add(n.name.text)
      if (ts.isCallExpression(n) && PLAIN_EFFECT.test(n.expression.getText()) && n.arguments[1] && names(n.arguments[1], from)) hit = true
    })
    if (hit) out.push(`${file.replace('web/src/', '')} ${kept.name.getText()} = ${callee(kept.initializer)}`)
  })
  return out
}

let hooks: Set<string>, found: string[]
beforeAll(async () => {
  const s = await loadSources(ROOT, ['web/src'])
  hooks = new Set([...s.text(HOOKS).matchAll(/^export function (use\w+)/gm)].map((m) => m[1]!))
  found = s.filesWith(new RegExp(`\\b(${[...hooks].join('|')})\\(`)).filter((f) => f !== HOOKS).flatMap((f) => keptInEffects(f, s.text(f), hooks))
})

describe('what a hook keeps by its content, in the deps of a plain effect', () => {
  it('is listed with what it is made of, or its effect is a useCommittedEffect; and nothing else is listed', () => {
    expect([...hooks]).toEqual(expect.arrayContaining(['useSameSet', 'useSameByKey', 'useSameOrder']))
    expect(found.sort()).toEqual(Object.keys(LISTED).sort())
  })
  it.each([
    ['the value', 'const ids = useSameSet(count(rows)); useEffect(() => { say(ids) }, [ids])', 1],
    ['a name made of it', 'const kept = useSameSet(count(rows)), n = kept.size; useLayoutEffect(() => { say(n) }, [node, n])', 1],
    ['a memo of it', 'const kept = useSameSet(count(rows)); const n = useMemo(() => total(kept), [kept]); useEffect(() => { say(n) }, [n])', 1],
    ['a useCommittedEffect', 'const ids = useSameSet(count(rows)); useCommittedEffect(() => { say(ids) }, [ids])', 0],
    ['an effect that goes by something else', 'const ids = useSameSet(count(rows)); useEffect(() => { say(rows) }, [rows]); return ids', 0],
  ])('reads %s', (_name, body, n) => {
    expect(keptInEffects('web/src/x.tsx', `function Count({ rows }: P) {\n${body}\n}`, hooks)).toHaveLength(n)
  })
})
