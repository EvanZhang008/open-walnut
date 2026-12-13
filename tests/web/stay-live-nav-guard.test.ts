/**
 * Guard: on a thread card or box greyed in place, a key that ONLY goes somewhere (opens a task, a
 * thread, a letter, a file, a chat: nothing written to the server, nothing changed on the card)
 * stays live, by the same mark the words carry (web/src/utils/stay-live.ts STAY_LIVE); a key that
 * writes or changes the card (Acknowledge, a choice, the menu, the x, Snooze, a send) stays quiet
 * (2026-12-13: the owner link in a greyed card's head took no click, while the chat card's title and
 * Parent link did; the user asked that links on an acknowledged card stay clickable).
 *
 * Read from the source with its comments left out, over the files that draw a greyable card or box
 * (tests/helpers/greyable-files.ts, the set the words guard walks):
 *  - the navigation functions are what each file binds from the openers it imports (NAV_HOOKS,
 *    NAV_FUNCTIONS), and every local const built on one of them (`const jump = () => openThread(...)`);
 *  - every JSX element whose click prop (onClick, or onOpen / onShow handed to a key component) calls
 *    or passes one of them spreads STAY_LIVE on itself (or carries data-stay-live), or its direct
 *    parent does (a key drawn by a shared component that takes no attributes), or it is listed in
 *    NOT_MARKED with the reason it stays quiet or is never inside a greyed card.
 * A new navigation key added without a mark or a listing fails here.
 */
import { describe, expect, it } from 'vitest'
import { codeOf, greyableFiles, openingTags } from '../helpers/greyable-files'
import { STAY_LIVE } from '../../web/src/utils/stay-live'

const LIVE_ATTR = Object.keys(STAY_LIVE)[0]!

/** Hooks that return a navigation function: `const x = useOpenTask()` binds x. */
const NAV_HOOKS = ['useOpenTask', 'useOpenThread', 'useStableNavigate', 'useNavigate']
/** Navigation functions taken by name from the opener modules. */
const NAV_FUNCTIONS = ['openTaskHere', 'openSessionOnHome', 'locateTaskOnHome', 'navigateToTarget', 'openFileAnywhere', 'openTaskInApp']

/**
 * Navigation keys left unmarked, by `file#data-testid` (or `file#<Tag>` when it has none), with why.
 * Each either is never drawn inside a greyed card or box, or hands its opener to a component whose
 * own key is marked.
 */
const NOT_MARKED: Record<string, string> = {
  'web/src/components/org/AgentMemoryPanel.tsx#<WalnutMemory>': 'a node\'s memory panel: a page of its own, no thread card',
  'web/src/components/org/OrgChartProject.tsx#org-chart-task': 'a task on the org chart, no thread card',
  'web/src/components/org/OrgRouterOverview.tsx#org-router-overview-open-mail': 'the router overview\'s Open Mail, no thread card',
  'web/src/components/org/OrgSettingsMenu.tsx#org-settings-all': 'the Org settings menu, no thread card',
  'web/src/components/org/OrgSidePanel.tsx#org-side-home': 'the side panel\'s header key, no thread card',
  'web/src/components/org/OrgSidePanel.tsx#org-side-find': 'the side panel\'s Find on Home, no thread card',
  'web/src/components/org/OrgTaskRail.tsx#<TaskTabRow>': 'a row of the task rail, no thread card',
  'web/src/components/org/OrgTaskRail.tsx#org-task-row': 'a row of the task rail, no thread card',
  'web/src/components/org/OrgTaskRail.tsx#org-alert-link': 'an alert row of the task rail, no thread card',
  'web/src/components/org/OrgTaskRail.tsx#org-ask-via': 'an ask row of the task rail, no thread card (the thread card it may hold is ThreadAskCard\'s)',
  'web/src/components/org/OrgTaskRail.tsx#<AskRow>': 'an ask row of the task rail, no thread card',
  'web/src/components/org/ThreadDupRecord.tsx#<CardName>': 'hands its opener to CardName, whose link (thread-dup-card-link) is marked; the record sits under the list, in no card',
  'web/src/components/org/TopThread.tsx#<FoldedLine>': 'the top\'s own folded line above the chat, never inside a card',
}

const markRe = new RegExp(`\\.\\.\\.STAY_LIVE\\b|\\b${LIVE_ATTR}=`, 'g')
const words = (names: Iterable<string>) => new RegExp(`\\b(?:${[...names].join('|')})\\b`)

/** The navigation names a file binds: from the hooks and openers it imports, then every const built on them. */
function navNames(code: string): Set<string> {
  const names = new Set<string>()
  for (const f of NAV_FUNCTIONS) if (new RegExp(`import[^;]*\\b${f}\\b[^;]*from`).test(code)) names.add(f)
  for (const m of code.matchAll(new RegExp(`const (\\w+) = (?:${NAV_HOOKS.join('|')})\\(`, 'g'))) names.add(m[1]!)
  if (!names.size) return names
  // Local consts whose value calls or passes one (to a fixpoint): `const openWorking = () => ...openThread(...)`.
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
  for (let grew = true; grew;) {
    grew = false
    const re = words(names)
    for (const c of consts) if (!names.has(c.name) && re.test(c.body)) { names.add(c.name); grew = true }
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

/** The value of each click prop of a tag's own: `onClick={...}`, `onOpen={...}`, `onShow={...}`. */
function clickProps(tag: string): string[] {
  const out: string[] = []
  const top = topLevel(tag)
  for (const m of tag.matchAll(/\bon(?:Click|Open|Show)=\{/g)) {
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

function navKeys(): NavKey[] {
  const out: NavKey[] = []
  for (const file of greyableFiles()) {
    const code = codeOf(file)
    const names = navNames(code)
    if (!names.size) continue
    const re = words(names)
    const tags = openingTags(code, '[A-Za-z][\\w.]*')
    for (const t of tags) {
      if (!clickProps(t.text).some((v) => re.test(v))) continue
      const top = topLevel(t.text)
      const id = [...t.text.matchAll(/data-testid="([^"]+)"/g)].find((m) => top[m.index!])?.[1] ?? `<${/^<([\w.]+)/.exec(t.text)![1]}>`
      const parent = parentTag(code, tags, t.at)
      out.push({ key: `${file}#${id}`, marked: ownMark(t.text) || (!!parent && ownMark(parent)), line: code.slice(0, t.at).split('\n').length })
    }
  }
  return out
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
