/**
 * A plugin's App under the notice stack (web/src/components/common/corner-stack-room.ts).
 *
 * What is in an App's box is the App's, not Walnut's, so Walnut cannot know its shape from a CSS
 * rule. An App that scrolls in its box takes the stack's room after its own end, like any page. An
 * App that fills its box and scrolls inside itself must get none: a spacer after it only adds its
 * own height of scroll to a box that had none, so a wheel push moves the whole App up and the
 * page's ground shows under it (2026-12-01, the user, a notice up over a chat App: "the bottom has
 * some big white"; the same on four more Apps that fill their box). corner-stack-room.ts reads the
 * App's shape at every look and leaves a filled box without a spacer.
 *
 * This fails when:
 *  - the maths of "fills its box" changes (an App that ends inside the stack's height, or scrolls
 *    in its box, must keep the room);
 *  - a box that draws a plugin (PluginBounds) takes the room as bottom padding (ROOM_BOXES: padding
 *    squeezes an App that fills its box), or takes a spacer without being an App box (APP_BOXES),
 *    so a new plugin box cannot get the room without the shape check;
 *  - giving the room stops asking the shape first.
 * In a real page: tests/e2e/browser/corner-stack-room-plugin.spec.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { APP_BOXES, FILL_SLACK_PX, fillsBox, ROOM_BOXES, SPACER_BOXES } from '../../web/src/components/common/corner-stack-room'

const ROOT = path.resolve(import.meta.dirname, '../..')
const WEB_SRC = 'web/src'

/** The component's own file: the one place that names it without drawing a plugin. */
const BOUNDS_FILE = 'web/src/plugins/PluginBounds.tsx'

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...sourceFiles(rel))
    else if (/\.tsx?$/.test(e.name)) out.push(rel)
  }
  return out
}

/** The last class of a selector (`.a .b:not(.c)` -> `b`). */
const lastClass = (selector: string) => selector.match(/\.([\w-]+)(?::not\([^)]*\))?$/)?.[1] ?? ''

/**
 * What is wrong with the plugin boxes one source draws, against the lists of boxes that take the
 * stack's room; empty when nothing is. A plugin box is a <PluginBounds className="...">.
 */
export function pluginBoxProblems(
  file: string, src: string,
  lists: { room: readonly string[]; spacer: readonly string[]; app: readonly string[] },
): string[] {
  const problems: string[] = []
  // Drawn only as <PluginBounds ...>: under another name, or made in code, its class goes unread.
  const named = src.split('\n').filter((line) => /\bPluginBounds\b/.test(line.replace(/<\/?PluginBounds\b/g, ''))
    && !/^\s*import \{ PluginBounds \} from /.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line))
  for (const line of named) problems.push(`${file}: PluginBounds used other than as <PluginBounds className="...">: ${line.trim().slice(0, 100)}`)
  for (const use of src.matchAll(/<PluginBounds\b([^>]*)>/g)) {
    const classes = use[1]!.match(/\bclassName="([^"]+)"/)?.[1]
    // A class built in code is one this cannot read: the box's rule could take the room unseen.
    if (!classes) { problems.push(`${file}: a <PluginBounds> without a literal className`); continue }
    for (const name of classes.split(/\s+/)) {
      for (const selector of lists.room) {
        if (lastClass(selector) === name) problems.push(`${file}: plugin box .${name} takes the stack's room as padding (${selector}): an App that fills it is squeezed; use a spacer and list it in APP_BOXES`)
      }
      for (const selector of lists.spacer) {
        if (lastClass(selector) === name && !lists.app.includes(selector)) problems.push(`${file}: plugin box .${name} takes a spacer (${selector}) without the shape check: list it in APP_BOXES`)
      }
    }
  }
  return problems
}

describe("a plugin App's box and the notice stack's room", () => {
  const lists = { room: ROOM_BOXES, spacer: SPACER_BOXES, app: APP_BOXES }

  it('an App fills its box only when it ends where the box ends', () => {
    // The measured Apps, in a box 850px tall: four that fill it, two that scroll in it, a short one.
    expect(fillsBox(850, 850)).toBe(true)
    expect(fillsBox(1340, 850)).toBe(false)
    expect(fillsBox(3547, 850)).toBe(false)
    expect(fillsBox(185, 850)).toBe(false)
    // Ends inside the stack's height: its end must still scroll clear, so it keeps the room.
    expect(fillsBox(820, 850)).toBe(false)
    // A rounded half pixel either way is the same place; two pixels are not.
    expect(fillsBox(850 - FILL_SLACK_PX, 850)).toBe(true)
    expect(fillsBox(850 + FILL_SLACK_PX, 850)).toBe(true)
    expect(fillsBox(852, 850)).toBe(false)
    expect(fillsBox(848, 850)).toBe(false)
    expect(FILL_SLACK_PX).toBeLessThanOrEqual(1)
  })

  it('every App box is a spacer box, never a padded one', () => {
    expect(APP_BOXES.length).toBeGreaterThan(0)
    expect(APP_BOXES.filter((box) => !(SPACER_BOXES as readonly string[]).includes(box))).toEqual([])
    expect(APP_BOXES.filter((box) => (ROOM_BOXES as readonly string[]).includes(box))).toEqual([])
  })

  it('every box that draws a plugin takes the room only as an App box', () => {
    const files = sourceFiles(WEB_SRC).filter((f) => f !== BOUNDS_FILE && /\bPluginBounds\b/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')))
    // The App's page is one of them (a plugin's page and a session's App pane are the others today).
    expect(files).toContain('web/src/apps/AppHostPage.tsx')
    expect(files.flatMap((f) => pluginBoxProblems(f, fs.readFileSync(path.join(ROOT, f), 'utf8'), lists))).toEqual([])
  })

  it('the room is given only after the shape of each App is read', () => {
    const src = fs.readFileSync(path.join(ROOT, 'web/src/components/common/corner-stack-room.ts'), 'utf8')
    expect(src).toMatch(/boxesOf\(selectors, kind\)\.filter\(\(el\) => !appFillsBox\(el\)\)/)
    // Read from the App's own elements, never from how far the box scrolls (that changes with the
    // spacer, and the answer would flip each look): no line of code there reads a scroll height.
    const code = src.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n')
    expect(code).toMatch(/fillsBox\(flowEnd\(box, top\), box\.clientHeight/)
    expect(code).not.toMatch(/scrollHeight/)
  })

  it('fails on a plugin box that takes the room unchecked', () => {
    const fake = { room: ['.pane-a'], spacer: ['.pane-b', '.pane-c'], app: ['.pane-c'] }
    expect(pluginBoxProblems('x.tsx', '<PluginBounds className="pane-a">', fake)).toHaveLength(1)
    expect(pluginBoxProblems('x.tsx', '<PluginBounds\n  className="pane-b"\n  data-x="1">', fake)).toHaveLength(1)
    expect(pluginBoxProblems('x.tsx', '<PluginBounds className={name}>', fake)).toHaveLength(1)
    expect(pluginBoxProblems('x.tsx', 'const Box = PluginBounds', fake)).toHaveLength(1)
    expect(pluginBoxProblems('x.tsx', "import { PluginBounds as Box } from '@/plugins/PluginBounds'", fake)).toHaveLength(1)
    expect(pluginBoxProblems('x.tsx', "import { PluginBounds } from '@/plugins/PluginBounds'", fake)).toEqual([])
    expect(pluginBoxProblems('x.tsx', '<PluginBounds className="pane-c">', fake)).toEqual([])
    expect(pluginBoxProblems('x.tsx', '<PluginBounds className="pane-d">', fake)).toEqual([])
  })
})
