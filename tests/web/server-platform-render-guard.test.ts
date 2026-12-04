/**
 * Guard: every component that shows the words for the server's own machine draws again when the
 * server names its platform.
 *
 * The console calls the machine Walnut's server runs on "this Mac" until the first GET /api/config
 * answer names its platform, then "this computer" on any other (web/src/utils/host-display-label.ts
 * noteServerPlatform). A component that read `localHostWords()` / `localHostLabel()` during render
 * without subscribing kept "this Mac" on a Linux server until something else drew it again
 * (2026-11-29 review: the engine switch line's "moving this task to this Mac"; about 56 files call
 * the words). The subscription is ONE hook, `useServerPlatform` (web/src/hooks/useHostDisplayLabel.ts);
 * a hook that calls it subscribes too (`useHostDisplayLabel`, `useHostDisplayLabels`, ...).
 *
 * Enumerated from the source over the static import graph of web/src (tests/web/agent-guard-ast.ts):
 *  - the words are `localHostWords`, `localHostLabel` and `getServerPlatform`. A top-level function
 *    or value that reads one (a copy function, a model, `hostDisplayLabel`, whose empty or
 *    `__local__` alias is the server's machine), in any file, reads them too, to a fixed point. A
 *    function that returns nothing or a promise (a toast, a fetch) is not followed: it reads them
 *    when it runs, and what it keeps no subscription changes;
 *  - a component (a capitalised top-level binding of a .tsx file) or a hook (`use...`) that reads
 *    them calls a subscribing hook itself: a parent that draws again is not enough when the child
 *    is memoized, so the hook sits where the text is made;
 *  - in such a component or hook, a `useMemo` / `useCallback` / `useLeanCallback` / effect whose
 *    callback reads the words lists the subscribed value (`const platform = useServerPlatform()`)
 *    in its deps;
 *  - no top-level value evaluates the words while its module loads (it would keep that answer);
 *  - an object's getter that reads the words (`get description()`, read when shown) hands them to
 *    whoever reads that property, which no import follows: GETTER_READERS names the components that
 *    draw each one, and each subscribes. A new getter fails until its readers are named.
 *
 * Words passed on as a prop or a context value are drawn again with the parent that made them, so
 * only the producer needs the hook. ALLOWED lists the components and hooks that read the words
 * only where no render does (an event handler, a failure kept in state), each with its reason; a
 * stale entry fails too, so the list only shrinks.
 */
import { describe, expect, it } from 'vitest'
import path from 'node:path'
import ts from 'typescript'
import { ModuleGraph, isReference, readSources, stripExt } from './agent-guard-ast'

const ROOT = path.resolve(__dirname, '../..')
const WEB = path.join(ROOT, 'web/src')

/** `web/src/<file>|<component or hook>` → why no render of it reads the words. */
const ALLOWED: Record<string, string> = {
  'web/src/hooks/useLiveEdit.ts|useLiveEdit':
    'names the hop a failed save could not reach in the save\'s failure handler, kept in state as it was then; no render reads the words',
}

/** `web/src/<file>|<getter>` → how its words reach a render, and the components that draw them (each subscribes). */
const GETTER_READERS: Record<string, { how: string; readers: string[] }> = {
  'web/src/components/settings/core-settings-registry.tsx|description': {
    how: 'a pane\'s description: `meta.description` through the nav model\'s metaFor (SettingsNav.tsx coreMeta), and a filter hint through its `descriptions` (settings-routing.ts corePaneFilterEntry)',
    readers: [
      'web/src/components/settings/SettingsSection.tsx|PaneHeader',
      'web/src/components/settings/settings-pane-context.tsx|SettingsPaneSkeleton',
      'web/src/components/settings/SettingsNav.tsx|SettingsNav',
    ],
  },
}

type Binding = { name: string; node: ts.Node; file: string; key: string }
type Found = {
  members: string[]; offenders: string[]; staleDeps: string[]; loadTime: string[]
  getters: string[]; subscribing: Set<string>; bindings: Map<string, Binding>
}

const isFn = (n: ts.Node): n is ts.FunctionLikeDeclaration => ts.isArrowFunction(n) || ts.isFunctionExpression(n)
  || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n)
const isHookName = (name: string) => /^use[A-Z0-9]/.test(name)
/** A capitalised name with a lower-case letter (`EngineSwitchLine`, not `CORE_PANES`) in a .tsx file. */
const isComponent = (b: Binding) => b.file.endsWith('.tsx') && /^[A-Z]/.test(b.name) && /[a-z]/.test(b.name)
const MEMO_HOOKS = new Set(['useMemo', 'useCallback', 'useLeanCallback', 'useEffect', 'useLayoutEffect'])
/** Array methods that call their callback right away (at module load, for a top-level value). */
const ARRAY_NOW = new Set(['map', 'flatMap', 'filter', 'reduce', 'forEach', 'find', 'findIndex', 'some', 'every', 'sort'])

const NO_TEXT_KINDS = new Set([ts.SyntaxKind.BooleanKeyword, ts.SyntaxKind.NumberKeyword, ts.SyntaxKind.VoidKeyword,
  ts.SyntaxKind.UndefinedKeyword, ts.SyntaxKind.NeverKeyword])
/** A declared return type that carries no text: `boolean`, `void`, `Promise<...>`, `x is T`, a union of those. */
function noTextType(t: ts.TypeNode): boolean {
  if (NO_TEXT_KINDS.has(t.kind) || ts.isTypePredicateNode(t)) return true
  if (ts.isLiteralTypeNode(t)) return t.literal.kind !== ts.SyntaxKind.StringLiteral && !ts.isNoSubstitutionTemplateLiteral(t.literal)
  if (ts.isTypeReferenceNode(t)) return ts.isIdentifier(t.typeName) && t.typeName.text === 'Promise'
  if (ts.isUnionTypeNode(t)) return t.types.every(noTextType)
  return ts.isParenthesizedTypeNode(t) && noTextType(t.type)
}

/**
 * Whether a function can hand a render its words: it returns a value, synchronously, of a type
 * that may hold text. One that returns nothing (a toast, a store write) or a promise (a fetch)
 * reads them when it runs, at a click or an answer.
 */
function mayReturnText(fn: ts.FunctionLikeDeclaration): boolean {
  if ((ts.getModifiers(fn) ?? []).some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return false
  if (fn.type && noTextType(fn.type)) return false
  if (!fn.body) return false
  if (!ts.isBlock(fn.body)) return true
  let returns = false
  const walk = (n: ts.Node) => {
    if (returns || (n !== fn.body && isFn(n))) return
    if (ts.isReturnStatement(n) && n.expression) returns = true
    ts.forEachChild(n, walk)
  }
  walk(fn.body)
  return returns
}
const asFunction = (n: ts.Node): ts.FunctionLikeDeclaration | null =>
  ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) ? n : null

/** Every top-level function, class or value of one file. */
function bindingsOf(graph: ModuleGraph, file: string): Binding[] {
  const sf = graph.sources.get(file)!
  const fileKey = graph.keyOf(file)
  const out: Binding[] = []
  const add = (name: string, node: ts.Node) => out.push({ name, node, file, key: `${fileKey}#${name}` })
  const names = (n: ts.BindingName, init: ts.Node) => {
    if (ts.isIdentifier(n)) add(n.text, init)
    else for (const el of n.elements) if (!ts.isOmittedExpression(el)) names(el.name, init)
  }
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && !st.body) continue // an overload's signature: the body follows
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) add(st.name.text, st)
    if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) if (d.initializer) names(d.name, d.initializer)
  }
  return out
}

/** Every definition key referenced inside `node`. A getter's body is its own reader (GETTER_READERS), skipped. */
function refsIn(graph: ModuleGraph, fileKey: string, node: ts.Node): Set<string> {
  const out = new Set<string>()
  const walk = (n: ts.Node) => {
    if (n !== node && ts.isGetAccessorDeclaration(n)) return
    if (ts.isIdentifier(n) && isReference(n)) out.add(graph.resolveBinding(fileKey, n.text))
    ts.forEachChild(n, walk)
  }
  walk(node)
  return out
}

const lineOf = (n: ts.Node) => n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1
const calleeName = (call: ts.CallExpression) =>
  ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : ts.isIdentifier(call.expression) ? call.expression.text : ''

function analyze(graph: ModuleGraph, relTo: string, words: string[], baseHook: string): Found {
  const rel = (file: string) => path.relative(relTo, file).split(path.sep).join('/')
  const all: Binding[] = []
  for (const file of graph.sources.keys()) all.push(...bindingsOf(graph, file))
  const refs = new Map(all.map((b) => [b.key, refsIn(graph, graph.keyOf(b.file), b.node)]))
  const hits = (b: Binding, set: Set<string>) => [...refs.get(b.key)!].some((r) => set.has(r))
  const isReader = (b: Binding) => isComponent(b) || isHookName(b.name)

  // The hooks that subscribe: the one hook, then every hook that calls one, to a fixed point.
  const subscribing = new Set([baseHook])
  for (let grew = true; grew;) {
    grew = false
    for (const b of all) if (isHookName(b.name) && !subscribing.has(b.key) && hits(b, subscribing)) { subscribing.add(b.key); grew = true }
  }
  // What reads the words: the words, then every plain function or value that reads them. A
  // component or a hook subscribes itself, so it is checked below, never followed.
  const tainted = new Set(words)
  for (let grew = true; grew;) {
    grew = false
    for (const b of all) {
      if (isReader(b) || tainted.has(b.key)) continue
      const fn = asFunction(b.node)
      if (fn && !mayReturnText(fn)) continue
      if (hits(b, tainted)) { tainted.add(b.key); grew = true }
    }
  }

  const members: string[] = []
  const offenders: string[] = []
  const staleDeps: string[] = []
  for (const b of all) {
    if (!isReader(b) || b.key === baseHook || !hits(b, tainted)) continue
    const id = `${rel(b.file)}|${b.name}`
    members.push(id)
    if (!subscribing.has(b.key) && !hits(b, subscribing)) { offenders.push(id); continue }
    // The values it subscribed to (`const platform = useServerPlatform()`), and its memos.
    const fileKey = graph.keyOf(b.file)
    const subscribed = new Set<string>()
    const memos: ts.CallExpression[] = []
    const walk = (n: ts.Node) => {
      if (ts.isVariableDeclaration(n) && n.initializer && ts.isCallExpression(n.initializer) && ts.isIdentifier(n.initializer.expression)
        && subscribing.has(graph.resolveBinding(fileKey, n.initializer.expression.text))) {
        if (ts.isIdentifier(n.name)) subscribed.add(n.name.text)
        else for (const el of n.name.elements) if (!ts.isOmittedExpression(el) && ts.isIdentifier(el.name)) subscribed.add(el.name.text)
      }
      if (ts.isCallExpression(n) && MEMO_HOOKS.has(calleeName(n)) && n.arguments.length >= 2) memos.push(n)
      ts.forEachChild(n, walk)
    }
    walk(b.node)
    for (const call of memos) {
      if (![...refsIn(graph, fileKey, call.arguments[0])].some((r) => tainted.has(r))) continue
      const deps = call.arguments[1]
      const listed = ts.isArrayLiteralExpression(deps) && deps.elements.some((e) => ts.isIdentifier(e) && subscribed.has(e.text))
      if (!listed) staleDeps.push(`${id}|${calleeName(call)}@${lineOf(call)}`)
    }
  }

  // A top-level value that evaluates the words while its module loads keeps that first answer;
  // a getter that reads them is enumerated for GETTER_READERS.
  const loadTime: string[] = []
  const getters = new Set<string>()
  for (const [file, sf] of graph.sources) {
    const fileKey = graph.keyOf(file)
    const readsWords = (n: ts.Node) => [...refsIn(graph, fileKey, n)].some((r) => tainted.has(r))
    const atLoad = (n: ts.Node) => {
      // A function runs later, unless it is the callback of an array method that runs it now.
      if (isFn(n) && !(ts.isCallExpression(n.parent) && ts.isPropertyAccessExpression(n.parent.expression)
        && ARRAY_NOW.has(n.parent.expression.name.text))) return
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && tainted.has(graph.resolveBinding(fileKey, n.expression.text))) {
        loadTime.push(`${rel(file)}:${lineOf(n)}`)
      }
      ts.forEachChild(n, atLoad)
    }
    for (const st of sf.statements) if (!ts.isImportDeclaration(st) && !isFn(st) && !ts.isClassDeclaration(st)) atLoad(st)
    const findGetters = (n: ts.Node) => {
      if (ts.isGetAccessorDeclaration(n) && n.body && readsWords(n.body)) getters.add(`${rel(file)}|${n.name.getText()}`)
      ts.forEachChild(n, findGetters)
    }
    findGetters(sf)
  }

  return {
    members: members.sort(), offenders: offenders.sort(), staleDeps: staleDeps.sort(), loadTime: loadTime.sort(),
    getters: [...getters].sort(), subscribing, bindings: new Map(all.map((b) => [`${rel(b.file)}|${b.name}`, b])),
  }
}

/** Whether the binding `id` (`file|name`) calls a subscribing hook in its own body. */
function subscribes(graph: ModuleGraph, found: Found, id: string): boolean {
  const b = found.bindings.get(id)
  if (!b) return false
  return [...refsIn(graph, graph.keyOf(b.file), b.node)].some((r) => found.subscribing.has(r))
}

const key = (file: string, name: string) => `${stripExt(path.join(WEB, file))}#${name}`
const WORDS = ['localHostWords', 'localHostLabel', 'getServerPlatform', 'getServerMachine', 'mainMachineWords', 'serverMachineOr', 'serverWordsKey'].map((n) => key('utils/host-display-label.ts', n))
const BASE_HOOK = key('hooks/useHostDisplayLabel.ts', 'useServerPlatform')

describe('the words for the server\'s own machine follow the platform the server names', () => {
  const graph = new ModuleGraph(readSources(WEB), WEB)
  const found = analyze(graph, ROOT, WORDS, BASE_HOOK)

  it('finds the class: the components and hooks that show the words', () => {
    // Guards the guard: a renamed word or hook would leave nothing to check.
    expect(found.members.length).toBeGreaterThan(40)
    expect(found.members).toContain('web/src/components/sessions/EngineSwitch.tsx|EngineSwitchLine')
    expect([...found.subscribing]).toEqual(expect.arrayContaining([key('hooks/useHostDisplayLabel.ts', 'useHostDisplayLabel'), key('hooks/useHostDisplayLabel.ts', 'useHostDisplayLabels')]))
  })

  it('every component or hook that reads the words subscribes (useServerPlatform, or a hook built on it)', () => {
    const offenders = found.offenders.filter((id) => !(id in ALLOWED))
    expect(offenders, `Call useServerPlatform() (web/src/hooks/useHostDisplayLabel.ts) in these, or a hook built on it (useHostDisplayLabel, useHostDisplayLabels): each shows "this Mac" / "this computer" and must draw again when the server names its platform.\n${offenders.join('\n')}`).toEqual([])
  })

  it('every allowed exception still reads the words and still does not subscribe (the list only shrinks)', () => {
    const stale = Object.keys(ALLOWED).filter((id) => !found.offenders.includes(id))
    expect(stale, 'Remove these from ALLOWED: they no longer read the words, or they subscribe now').toEqual([])
  })

  it('a memo or effect that reads the words lists the platform in its deps', () => {
    expect(found.staleDeps, 'Add the subscribed value (`const platform = useServerPlatform()`) to these deps, or the memo keeps the first platform\'s words').toEqual([])
  })

  it('no top-level value evaluates the words while its module loads', () => {
    expect(found.loadTime, 'Read the words when shown (a function, or a getter): a value made at load keeps "this Mac" for the page\'s life').toEqual([])
  })

  it('every getter that reads the words names the components that draw it, and each subscribes', () => {
    expect(found.getters, 'A getter hands its words to whoever reads the property: list its readers in GETTER_READERS').toEqual(Object.keys(GETTER_READERS).sort())
    const readers = Object.values(GETTER_READERS).flatMap((g) => g.readers)
    expect(readers.filter((id) => !subscribes(graph, found, id)), 'These readers of a getter must call useServerPlatform()').toEqual([])
  })

  it('catches the shapes it is meant to (self-check on a fixture)', () => {
    const memo = [
      "import { useMemo } from 'react'",
      "import { sentence, toast, fetchIt } from './copy'",
      "import { useServerPlatform } from '@/hooks/useHostDisplayLabel'",
      'export function Memo() {',
      '  const platform = useServerPlatform()',
      '  const stale = useMemo(() => sentence(), [])',
      '  const fresh = useMemo(() => sentence(), [platform])',
      '  return <p onClick={() => { toast(); void fetchIt() }}>{stale}{fresh}</p>',
      '}',
    ]
    const copy = [
      "import { localHostWords } from '@/utils/host-display-label'",
      'export function sentence() { return `runs on ${localHostWords()}` }',
      'export function toast(): void { console.log(localHostWords()) }',
      'export async function fetchIt() { return localHostWords() }',
      'export const AT_LOAD = sentence()',
      'export const ROWS = [1].map(() => sentence())',
      'export const PANE = { get description() { return sentence() } }',
    ]
    const files: Record<string, string> = {
      '/v/utils/host-display-label.ts': [
        "export function localHostWords() { return 'this Mac' }",
        "export function localHostLabel() { return 'This Mac' }",
        "export function getServerPlatform() { return 'darwin' }",
        'export function subscribeServerPlatform(fn: () => void) { return () => {} }',
        'export function hostDisplayLabel(alias?: string) { return alias || localHostLabel() }',
      ].join('\n'),
      '/v/hooks/useHostDisplayLabel.ts': [
        "import { useSyncExternalStore } from 'react'",
        "import { getServerPlatform, hostDisplayLabel, subscribeServerPlatform } from '@/utils/host-display-label'",
        'export function useServerPlatform() { return useSyncExternalStore(subscribeServerPlatform, getServerPlatform, getServerPlatform) }',
        'export function useHostDisplayLabel(alias?: string) { useServerPlatform(); return hostDisplayLabel(alias) }',
      ].join('\n'),
      '/v/copy.ts': copy.join('\n'),
      // A new component that shows the words and does not subscribe: the class's next member.
      '/v/Fresh.tsx': "import { sentence } from './copy'\nexport function Fresh() { return <p>{sentence()}</p> }",
      '/v/Kept.tsx': "import { sentence } from './copy'\nimport { useServerPlatform } from '@/hooks/useHostDisplayLabel'\nexport function Kept() { useServerPlatform(); return <p>{sentence()}</p> }",
      '/v/Named.tsx': "import { hostDisplayLabel } from '@/utils/host-display-label'\nimport { useHostDisplayLabel } from '@/hooks/useHostDisplayLabel'\nexport function Named({ h }: { h?: string }) { const n = useHostDisplayLabel(h); return <p>{n}{hostDisplayLabel(undefined)}</p> }",
      '/v/Memo.tsx': memo.join('\n'),
      // A click that toasts or fetches reads the words when it runs: not this class.
      '/v/Clicks.tsx': "import { toast, fetchIt } from './copy'\nexport function Clicks() { return <button onClick={() => { toast(); void fetchIt() }}>Go</button> }",
      '/v/useWords.ts': "import { sentence } from './copy'\nexport function useWords() { return sentence() }",
    }
    const g = new ModuleGraph(files, '/v')
    const f = analyze(g, '/v', ['localHostWords', 'localHostLabel', 'getServerPlatform'].map((n) => `/v/utils/host-display-label#${n}`), '/v/hooks/useHostDisplayLabel#useServerPlatform')
    expect(f.offenders).toEqual(['Fresh.tsx|Fresh', 'useWords.ts|useWords'])
    expect(f.members).toEqual(['Fresh.tsx|Fresh', 'Kept.tsx|Kept', 'Memo.tsx|Memo', 'Named.tsx|Named', 'hooks/useHostDisplayLabel.ts|useHostDisplayLabel', 'useWords.ts|useWords'])
    expect(f.staleDeps).toEqual([`Memo.tsx|Memo|useMemo@${memo.findIndex((l) => l.includes('stale')) + 1}`])
    expect(f.loadTime).toEqual([`copy.ts:${copy.findIndex((l) => l.includes('AT_LOAD')) + 1}`, `copy.ts:${copy.findIndex((l) => l.includes('ROWS')) + 1}`])
    expect(f.getters).toEqual(['copy.ts|description'])
    expect(subscribes(g, f, 'Kept.tsx|Kept')).toBe(true)
    expect(subscribes(g, f, 'Fresh.tsx|Fresh')).toBe(false)
  })
})
