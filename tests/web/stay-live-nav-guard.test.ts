/**
 * Guard: on a thread card or box greyed in place, a key that ONLY goes somewhere (opens a task, a
 * thread, a letter, a file, a chat: nothing written to the server, nothing changed on the card)
 * stays live, by the same mark the words carry (web/src/utils/stay-live.ts STAY_LIVE); a key that
 * writes or changes the card (Acknowledge, a choice, the menu, the x, Snooze, a send) stays quiet
 * . Links on an acknowledged card stay clickable because greying marks the card as handled, not its
 * destinations as unreachable; every card kind (owner link in the head, title, Parent link) agrees.
 *
 * Read from the source with its comments left out, over the files that draw a greyable card or box
 * (tests/helpers/greyable-files.ts, the set the words guard walks):
 *  - the navigation functions are what each file binds from the openers: every function and hook the
 *    opener modules export (OPENER_MODULES) and every hook named useOpen..., imported under any name
 *    (`openTaskHere as go`), and every local helper built on one of them, a const or a function
 *    (`const jump = () => openThread(...)`, `function go() { openTask(id) }`);
 *  - every JSX element whose handler prop (any on[A-Z]...: onClick, or onOpen / onSelect handed to a
 *    key component) calls or passes one of them, and every link that moves within the app with no
 *    handler (an `<a href>` to `/`, `#` or an expression, a router Link), spreads STAY_LIVE on itself
 *    (or carries data-stay-live), or its direct parent does (a key drawn by a shared component that
 *    takes no attributes), or it is listed in NOT_MARKED with the reason it stays quiet or is never
 *    inside a greyed card.
 * A new navigation key added without a mark or a listing fails here.
 */
import { describe, expect, it } from 'vitest'
import { codeOf, greyableFiles, openingTags } from '../helpers/greyable-files'
import { STAY_LIVE } from '../../web/src/utils/stay-live'

const LIVE_ATTR = Object.keys(STAY_LIVE)[0]!

/**
 * The opener modules: every function they export is a navigation function (`openTaskHere`), every
 * hook they export returns one (`useOpenTask`), read from their source so a new opener counts at once.
 */
const OPENER_MODULES = [
  'web/src/utils/open-session.ts',
  'web/src/utils/open-anywhere.ts',
  'web/src/popout/openPopout.ts',
  'web/src/components/org/open-thread.ts',
  'web/src/hooks/useOpenTask.ts',
  'web/src/hooks/useStableNavigate.ts',
]
/** Hooks from outside the app that return a navigation function. */
const ROUTER_HOOKS = ['useNavigate']
/** Any hook named so returns an opener, wherever it is written (`useOpenReplyThread`). */
const OPEN_HOOK = 'useOpen[A-Z]\\w*'

interface Openers { functions: Set<string>; hooks: Set<string> }

function openersOf(sources: string[]): Openers {
  const functions = new Set<string>()
  const hooks = new Set<string>(ROUTER_HOOKS)
  for (const code of sources) {
    for (const m of code.matchAll(/\bexport\s+(?:async\s+)?function\s+(\w+)|\bexport\s+const\s+(\w+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*(?::[^=]+)?=>/g)) {
      const name = (m[1] ?? m[2])!
      ;(/^use[A-Z]/.test(name) ? hooks : functions).add(name)
    }
  }
  return { functions, hooks }
}

/**
 * Navigation keys left unmarked, by `file#data-testid` (or `file#<Tag>` when it has none), with why.
 * Each either is never drawn inside a greyed card or box, or hands its opener to a component whose
 * own key is marked.
 */
const NOT_MARKED: Record<string, string> = {
  'web/src/components/org/stay-label.tsx#thread-stay-gone-key': 'the key of a card another task took (Show, Reopen, Unsnooze): it sits in the stay label, whose own keys work',
  'web/src/components/org/TopThread.tsx#<WaitsKey>': 'the bar over the card above a chat: outside the card a press greys',
  'web/src/components/org/ThreadAskCard.tsx#<WaitsKey>': 'the bar over the card above a chat: outside the card a press greys',
  'web/src/components/sessions/chat-thread-card.tsx#<LighterChatCard>': 'hands its opener to the lighter card, whose two keys that use it (its title and "Newer reply") are marked there',
  'web/src/components/org/AgentMemoryPanel.tsx#<WalnutMemory>': 'a node\'s memory panel: a page of its own, no thread card',
  'web/src/components/org/OrgChartProject.tsx#org-chart-task': 'a task on the org chart, no thread card',
  'web/src/components/org/OrgNodeDetail.tsx#<TeamBoard>': 'the team board of a node\'s page, no thread card',
  'web/src/components/org/OrgNodeDetail.tsx#<OrgTaskRail>': 'hands its alert opener to the task rail, whose rows are listed here; no thread card',
  'web/src/components/org/OrgRouterOverview.tsx#org-router-overview-open-mail': 'the router overview\'s Open Mail, no thread card',
  'web/src/components/org/OrgSettingsMenu.tsx#org-settings-all': 'the Org settings menu, no thread card',
  'web/src/components/org/OrgSidePanel.tsx#org-side-home': 'the side panel\'s header key, no thread card',
  'web/src/components/org/OrgSidePanel.tsx#org-side-find': 'the side panel\'s Find on Home, no thread card',
  'web/src/components/org/OrgSidePanel.tsx#<SessionPanel>': 'the side panel\'s chat (Find on Home), no thread card',
  'web/src/components/org/OrgTaskRail.tsx#<TaskTabRow>': 'a row of the task rail, no thread card',
  'web/src/components/org/OrgTaskRail.tsx#org-task-row': 'a row of the task rail, no thread card',
  'web/src/components/org/OrgTaskRail.tsx#org-alert-link': 'an alert row of the task rail, no thread card',
  'web/src/components/org/OrgTaskRail.tsx#org-ask-via': 'an ask row of the task rail, no thread card (the thread card it may hold is ThreadAskCard\'s)',
  'web/src/components/org/OrgTaskRail.tsx#<AskRow>': 'an ask row of the task rail, no thread card',
  'web/src/components/sessions/chat-thread-card.tsx#<CardFoot>': 'hands its opener to CardFoot, whose links (chat-thread-card-line-link, chat-thread-card-foot.tsx) are marked',
}

const markRe = new RegExp(`\\.\\.\\.STAY_LIVE\\b|\\b${LIVE_ATTR}=`, 'g')
const words = (names: Iterable<string>) => new RegExp(`\\b(?:${[...names].join('|')})\\b`)

/** From `at` (an opening bracket), the index just past its matching close. */
function closeOf(code: string, at: number): number {
  let depth = 0
  for (let i = at; i < code.length; i++) {
    const c = code[i]
    if (c === '{' || c === '(' || c === '[') depth++
    else if (c === '}' || c === ')' || c === ']') { depth--; if (depth === 0) return i + 1 }
  }
  return code.length
}

/** Each local helper's name and body: `const go = () => ...` and `function go() { ... }`. */
function helpersOf(code: string): Array<{ name: string; body: string }> {
  const consts = [...code.matchAll(/\bconst (\w+) = /g)].map((m) => {
    let depth = 0
    let i = m.index! + m[0].length
    for (; i < code.length; i++) {
      const c = code[i]
      if (c === '{' || c === '(' || c === '[') depth++
      else if (c === '}' || c === ')' || c === ']') { if (depth === 0) break; depth-- }
      else if (c === ';' && depth === 0) break
    }
    return { name: m[1]!, body: code.slice(m.index! + m[0].length, i) }
  })
    // A helper is a function (an arrow, a function, one a hook wraps: useLeanCallback(() => ...)); a const
    // holding JSX or a value is not, nor a component (a capitalised name).
    .filter((c) => !/^[A-Z]/.test(c.name) && /^(?:async\s*)?(?:\([^)=]*\)|\w+)\s*(?::[^=]*)?=>|^(?:async\s+)?function\b|^use[A-Z]\w*\(/.test(c.body))
  // A function's body runs from its first brace after the parameters to that brace's close. A
  // component (a capitalised name) is no helper: its body is the card itself.
  const functions = [...code.matchAll(/\bfunction\s+([a-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/g)].map((m) => {
    const params = closeOf(code, m.index! + m[0].length - 1)
    const open = code.indexOf('{', params)
    return { name: m[1]!, body: open < 0 ? '' : code.slice(open, closeOf(code, open)) }
  })
  return [...consts, ...functions]
}

/** The navigation names a file binds: openers it imports (aliases followed), hooks' results, then every helper built on them. */
function navNames(code: string, op: Openers): Set<string> {
  const names = new Set<string>()
  const hooks = new Set(op.hooks)
  // Import lists, `X as Y` read as Y.
  for (const m of code.matchAll(/\bimport\s+(?:type\s+)?(?:\w+\s*,\s*)?\{([^}]*)\}\s*from\b/g)) {
    for (const part of m[1]!.split(',')) {
      const e = /^\s*(?:type\s+)?(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(part)
      if (!e) continue
      const local = e[2] ?? e[1]!
      if (op.functions.has(e[1]!)) names.add(local)
      if (op.hooks.has(e[1]!) || new RegExp(`^${OPEN_HOOK}$`).test(e[1]!)) hooks.add(local)
    }
  }
  for (const m of code.matchAll(new RegExp(`\\bconst (\\w+) = (?:${[...hooks, OPEN_HOOK].join('|')})\\(`, 'g'))) names.add(m[1]!)
  if (!names.size) return names
  // Local helpers whose body calls or passes one (to a fixpoint): `const openWorking = () => ...openThread(...)`.
  const helpers = helpersOf(code)
  for (let grew = true; grew;) {
    grew = false
    const re = words(names)
    for (const c of helpers) if (!names.has(c.name) && re.test(c.body)) { names.add(c.name); grew = true }
  }
  return names
}

/** Each position of `tag` at brace depth 0: its own props, not JSX nested in one of them. */
function topLevel(tag: string): boolean[] {
  const out: boolean[] = []
  let depth = 0
  for (const c of tag) {
    if (c === '}') depth--
    out.push(depth === 0)
    if (c === '{') depth++
  }
  return out
}

/** The value of each handler prop of a tag's own (`onClick`, `onOpen`, `onSelect`, any `on[A-Z]...`). */
function handlerProps(tag: string): string[] {
  const out: string[] = []
  const top = topLevel(tag)
  for (const m of tag.matchAll(/\bon[A-Z]\w*=\{/g)) {
    if (!top[m.index!]) continue
    let depth = 1
    let i = m.index! + m[0].length
    for (; i < tag.length && depth > 0; i++) {
      if (tag[i] === '{') depth++
      else if (tag[i] === '}') depth--
    }
    out.push(tag.slice(m.index! + m[0].length, i - 1))
  }
  return out
}

/**
 * A link that moves within the app with no handler: `<a href>` whose value starts with `/` or `#` or
 * is an expression, or a router link (`<Link to>`, `<NavLink to>`). A plain `https://` literal is a
 * link in words only when a words renderer drew it, and those are the words guard's.
 */
function movesInApp(tag: string): boolean {
  const name = /^<([\w.]+)/.exec(tag)![1]!
  const top = topLevel(tag)
  const prop = (re: RegExp) => [...tag.matchAll(re)].some((m) => top[m.index!])
  if (name === 'a') return prop(/\shref=(?:\{|["'][/#])/g)
  if (name === 'Link' || name === 'NavLink') return prop(/\sto=/g)
  return false
}

/** The element whose children `at` sits among: the nearest opening tag before it not closed by then. */
function parentTag(code: string, tags: Array<{ at: number; text: string }>, at: number): string | undefined {
  for (let k = tags.length - 1; k >= 0; k--) {
    const t = tags[k]!
    if (t.at >= at || t.text.endsWith('/>')) continue
    const name = /^<([\w.]+)/.exec(t.text)![1]!
    const close = code.indexOf(`</${name}>`, t.at + t.text.length)
    if (close > at) return t.text
  }
  return undefined
}

/** The tag carries the live mark among its own props (not on JSX nested in one of them). */
function ownMark(tag: string): boolean {
  const top = topLevel(tag)
  // A spread is judged by its own `{`, the brace that opens it among the tag's props.
  return [...tag.matchAll(markRe)].some((m) => top[m[0].startsWith('...') ? m.index! - 1 : m.index!])
}

interface NavKey { key: string; marked: boolean; line: number }

/** The navigation keys of one file's source (comments already blanked). */
function navKeysOf(file: string, code: string, op: Openers): NavKey[] {
  const out: NavKey[] = []
  const names = navNames(code, op)
  const re = names.size ? words(names) : null
  const tags = openingTags(code, '[A-Za-z][\\w.]*')
  for (const t of tags) {
    if (!movesInApp(t.text) && !(re && handlerProps(t.text).some((v) => re.test(v)))) continue
    const top = topLevel(t.text)
    const id = [...t.text.matchAll(/data-testid="([^"]+)"/g)].find((m) => top[m.index!])?.[1] ?? `<${/^<([\w.]+)/.exec(t.text)![1]}>`
    const parent = parentTag(code, tags, t.at)
    out.push({ key: `${file}#${id}`, marked: ownMark(t.text) || (!!parent && ownMark(parent)), line: code.slice(0, t.at).split('\n').length })
  }
  return out
}

const OPENERS = openersOf(OPENER_MODULES.map(codeOf))

function navKeys(): NavKey[] {
  return greyableFiles().flatMap((file) => navKeysOf(file, codeOf(file), OPENERS))
}

describe('a key on a greyed card that only goes somewhere stays live', () => {
  const keys = navKeys()

  it('finds the navigation keys of the greyable cards', () => {
    // The ones the walk on real data met: the owner link in a greyed card's head and a task chip.
    expect(keys.map((k) => k.key)).toContain('web/src/components/org/PoppedThreadCard.tsx#org-thread-owner')
    expect(keys.map((k) => k.key)).toContain('web/src/components/org/ThreadTaskChips.tsx#org-thread-task')
  })

  it('every navigation key is marked live, or listed with why it is not', () => {
    const bare = keys.filter((k) => !k.marked && !NOT_MARKED[k.key]).map((k) => `${k.key.split('#')[0]}:${k.line} (${k.key.split('#')[1]})`)
    expect(bare, 'each of these only goes somewhere: spread {...STAY_LIVE} on it (web/src/utils/stay-live.ts), or list it in NOT_MARKED with why it stays quiet or is never in a greyed card').toEqual([])
  })

  it('NOT_MARKED lists only keys still unmarked', () => {
    const unmarked = new Set(keys.filter((k) => !k.marked).map((k) => k.key))
    for (const k of Object.keys(NOT_MARKED)) expect(unmarked, `${k} is no longer an unmarked navigation key: drop it from NOT_MARKED`).toContain(k)
  })
})

describe('the finder sees a navigation key however it is written', () => {
  const keysOf = (src: string) => navKeysOf('card.tsx', src, OPENERS)
  const bare = (src: string) => keysOf(src).filter((k) => !k.marked).map((k) => k.key)

  it('reads the opener modules: their functions and hooks, useOpenReplyThread among the hooks too', () => {
    expect([...OPENERS.functions]).toEqual(expect.arrayContaining(['openTaskHere', 'openFileAnywhere', 'openLetterAnywhere', 'openTaskInApp']))
    expect([...OPENERS.hooks]).toEqual(expect.arrayContaining(['useOpenTask', 'useOpenThread', 'useStableNavigate']))
    expect(bare(`import { useOpenReplyThread } from './reply-thread-line'
      function Title({ t }) { const open = useOpenReplyThread(); return <button data-testid="t" onClick={() => open(t)}>x</button> }`)).toEqual(['card.tsx#t'])
  })

  it('follows an opener imported under another name', () => {
    expect(bare(`import { openTaskHere as go } from '@/utils/open-session'
      const A = ({ id, nav }) => <button data-testid="a" onClick={() => go(id, nav)}>x</button>`)).toEqual(['card.tsx#a'])
    expect(bare(`import { useOpenTask as useOT } from '@/hooks/useOpenTask'
      function A({ id }) { const o = useOT(); return <button data-testid="a" onClick={() => o(id)}>x</button> }`)).toEqual(['card.tsx#a'])
  })

  it('reads every handler prop, not only onClick', () => {
    for (const prop of ['onSelect', 'onPick', 'onNavigate']) {
      expect(bare(`import { useOpenTask } from '@/hooks/useOpenTask'
        function A({ id }) { const openTask = useOpenTask(); return <Chip data-testid="c" ${prop}={() => openTask(id)} /> }`), prop).toEqual(['card.tsx#c'])
    }
  })

  it('follows a helper written as a function', () => {
    expect(bare(`import { useOpenTask } from '@/hooks/useOpenTask'
      function A({ id }) { const openTask = useOpenTask(); function go() { openTask(id) } return <button data-testid="g" onClick={go}>x</button> }`)).toEqual(['card.tsx#g'])
  })

  it('counts a link that moves within the app with no handler, and leaves a plain external one to the words guard', () => {
    expect(bare('const A = () => <a data-testid="h" href="/tasks/plot">x</a>')).toEqual(['card.tsx#h'])
    expect(bare('const A = () => <a data-testid="s" href="#beans">x</a>')).toEqual(['card.tsx#s'])
    expect(bare('const A = ({ to }) => <a data-testid="e" href={to}>x</a>')).toEqual(['card.tsx#e'])
    expect(bare('const A = () => <Link data-testid="r" to="/threads">x</Link>')).toEqual(['card.tsx#r'])
    expect(bare('const A = () => <a data-testid="w" href="https://garden.example/beds">x</a>')).toEqual([])
  })

  it('takes a key marked live as marked', () => {
    expect(keysOf(`import { STAY_LIVE } from '@/utils/stay-live'
      const A = () => <a data-testid="h" href="/tasks/plot" {...STAY_LIVE}>x</a>`)).toEqual([{ key: 'card.tsx#h', marked: true, line: 2 }])
  })
})
