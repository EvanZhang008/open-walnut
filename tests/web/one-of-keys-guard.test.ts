/**
 * One of a few values, picked in a toolbar or a row, is the shared segmented control (standard.md,
 * "Choice controls": `SegmentedControl`, a radiogroup; chips with role="radio" when they wrap),
 * never a set of pressed keys.
 *
 * 2026-12-10 UI audit: the Inbox drew its layout (Cards, Split) and its density (Compact, Roomy) as
 * two pairs of `.btn` keys with aria-pressed, six look-alike capsules in one row with Unread and
 * Archived; the vault's sort order (Name, Changed, Used) as three keys whose picked one was a solid
 * black pill. A screen reader heard toggles, where exactly one is always on.
 *
 * The class, in web/src and the plugins: hand-written `<button>`s that say aria-pressed by
 * comparing one state with a value. Either the value is not a literal (`aria-pressed={sort === k}`:
 * a key per value of a list), or two keys of a file compare the same state
 * (`density === 'compact'`, `density === 'roomy'`), or two keys are a pair on one flag
 * (`aria-pressed={split}` beside `aria-pressed={!split}`). The drawing pad's Pen / Eraser / Text were the
 * last such set converted (the segmented control in its toolbar). Each set left is listed below with what
 * it is; a new one fails here: render the segmented control, or say what kind it is.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { openingTags } from './choice-controls-scan'
import { keyFiles } from './ui-standard-scan'

const ROOT = path.join(__dirname, '..', '..')
const STAND_IN = 'the plugin adapter’s stand-in on a host without the segmented view'

/** Sets of pressed keys that compare one state, each with what it is. `file | the state compared`. */
const KNOWN: Record<string, string> = {
  // Not drawn in the web console: the create form this set stands in opens only from a letter's create_task
  // action, which a letter's row no longer shows (shownItemActions, item-receipt-model.ts, 2026-11-02).
  // If the form comes back: chips with role="radio" in a radiogroup (they wrap), with their phone floor.
  'web/src/components/inbox/ItemConfirmation.tsx | project': 'one project among those a letter suggests, in a form the web console no longer opens',
  // Other kinds.
  'web/src/components/chat/AskWalnutDrawer.tsx | a.id': 'rows of a list (the agents): a picked row, counted by the choice-controls ratchet',
  'web/src/components/inbox/ItemTaskSelector.tsx | selected?.id': 'rows of a list (the tasks a letter may belong to): a picked row',
  'web/src/components/tasks/DisplaySections.tsx | v.id': 'rows of a menu (the saved views): the shared picked row',
  'web/src/components/sessions/SessionKebabSection.tsx | activeView': 'menu rows that each open a pane beside the chat, or none: the shared picked row',
  'web/src/components/sessions/SessionPanel.tsx | activeView': 'header keys that each open a pane beside the chat, or none',
  'web/src/components/sessions/DraftSessionPanel.tsx | isWalnut': 'two option cards (.wn-option-card), which the standard draws with aria-pressed',
  'web/src/components/common/MonthGrid.tsx | day': 'the days of a month grid: the picked day',
  'web/src/components/org/OrgAvatarDialog.tsx | character': 'a grid of pictures to pick an avatar from',
  'web/src/components/topics/MemberPicker.tsx | host': 'the host mark on each member of a topic',
  'web/src/components/board/kanban/KanbanCard.tsx | ctx.projectFilter': 'a card’s project tag: a press filters the board by it, a second press clears it',
  'web/src/components/board/kanban/KanbanRollup.tsx | filter.chip': 'the board’s filters: one or none is on',
  'plugin-store/walnut-rhythm/src/web/host-controls.tsx | o.value': STAND_IN,
  'plugin-store/notes-import/src/web/host-controls.tsx | o.value': STAND_IN,
  'examples/plugins/walnut-time/src/web/host-controls.tsx | o.value': STAND_IN,
  'examples/plugins/walnut-demo/src/web/host-controls.tsx | o.value': STAND_IN,
}

/** The value of one attribute written as `name={...}`, braces balanced; undefined when it is not there. */
function braced(attrs: string, name: string): string | undefined {
  const at = attrs.search(new RegExp(`\\b${name}=\\{`))
  if (at < 0) return undefined
  let depth = 0
  const start = attrs.indexOf('{', at)
  for (let i = start; i < attrs.length; i++) {
    if (attrs[i] === '{') depth++
    else if (attrs[i] === '}' && --depth === 0) return attrs.slice(start + 1, i).trim()
  }
  return undefined
}

const NAME = String.raw`[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*`
const TEXT_OR_NUMBER = String.raw`["'\`][^"'\`]*["'\`]|-?\d[\d.]*`
/** `state === value` or `state !== value` and nothing else (a ternary is no plain comparison): the two sides. */
const COMPARES = new RegExp(String.raw`^(${NAME})\s*[!=]==\s*(${NAME}|${TEXT_OR_NUMBER})$`)
const LITERAL = new RegExp(String.raw`^(?:${TEXT_OR_NUMBER}|null|undefined|true|false)$`)
const FLAG = new RegExp(`^!?(${NAME})$`)

/** The states one source's pressed keys compare as one of several, sorted. */
export function oneOfStates(src: string): string[] {
  const said = openingTags(src).filter((t) => t.tag === 'button').map((t) => braced(t.attrs, 'aria-pressed')).filter((v): v is string => v !== undefined)
  const out = new Set<string>()
  const literalSeen = new Map<string, Set<string>>()
  for (const v of said) {
    const m = COMPARES.exec(v)
    if (!m) continue
    if (!LITERAL.test(m[2].trim())) out.add(m[1])
    else {
      const values = literalSeen.get(m[1]) ?? new Set<string>()
      values.add(m[2].trim())
      literalSeen.set(m[1], values)
      if (values.size > 1) out.add(m[1])
    }
  }
  // A pair on one flag: `{split}` beside `{!split}`.
  for (const v of said) {
    const flag = FLAG.exec(v)?.[1]
    if (flag && !v.startsWith('!') && said.includes(`!${flag}`)) out.add(flag)
  }
  return [...out].sort()
}

describe('one of a few values is the segmented control, not a set of pressed keys', () => {
  it('reads each shape of a set', () => {
    // A pair on one flag; two keys on one state; a key per value of a list (with or without a group role).
    expect(oneOfStates('<div role="group">\n<button aria-pressed={!split}>Cards</button><button aria-pressed={split}>Split</button></div>')).toEqual(['split'])
    expect(oneOfStates("<button aria-pressed={density === 'compact'} /><button aria-pressed={density === 'roomy'} />")).toEqual(['density'])
    expect(oneOfStates('<div>{KEYS.map((k) => <button key={k} aria-pressed={sort === k}>{k}</button>)}</div>')).toEqual(['sort'])
    expect(oneOfStates('<button aria-pressed={o.value === value} />')).toEqual(['o.value'])
    expect(oneOfStates('<button aria-pressed={selected?.id !== task.id} />')).toEqual(['selected?.id'])
    // Keys that are on or off each by itself, one key on one literal, a state that is not a plain
    // comparison, the shared control, and a component's own prop.
    expect(oneOfStates('<button aria-pressed={tasksOpen} /><button aria-pressed={chatOpen} />')).toEqual([])
    expect(oneOfStates('<button aria-pressed={zoom === null} />')).toEqual([])
    expect(oneOfStates('<button aria-pressed={on === undefined ? undefined : on} />')).toEqual([])
    expect(oneOfStates('<SegmentedControl value={sort} /><Chip pressed={sort === k} />')).toEqual([])
  })

  it('every set of pressed keys on one state is listed with what it is', () => {
    const files = keyFiles(['.tsx'])
    expect(files.length).toBeGreaterThan(400)
    const found = files.flatMap((f) => oneOfStates(fs.readFileSync(f, 'utf8')).map((state) => `${path.relative(ROOT, f).split(path.sep).join('/')} | ${state}`))
    expect(found.filter((g) => !(g in KNOWN)), 'Keys that pick one of several values by aria-pressed: render SegmentedControl (web/src/components/controls), or chips with role="radio" in a radiogroup when they wrap. If the set is another kind (rows of a list, a grid, keys that open a pane), list it in KNOWN with what it is').toEqual([])
    // The list holds no entry whose set is gone.
    expect(Object.keys(KNOWN).filter((k) => !found.includes(k)), 'a listed set no longer exists: remove its line').toEqual([])
  })
})
