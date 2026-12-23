/**
 * A background task's kind, an agent's type and its model are the console's one label
 * (standard.md, "Status labels": "A count, a tag or a kind ... is the one `.badge`").
 *
 * 2026-12-23, the UI audit: the session's Background tasks panel drew them five ways of its own:
 * `Command` in amber monospace, `Task` in a grey box, `Walnut subagent` in a second amber, bold,
 * the subagent type in a blue box and the model in a violet monospace box, all with 4 px corners,
 * beside the round 18 px labels of every other list. They are `badge()` now: the agent's own
 * (its type, its engine) in the accent tone, the rest neutral.
 *
 * This fails when a label of the panel is drawn without the family class, and when a stylesheet
 * paints or sizes one of their hook classes again (a hook keeps only its place: flex, margin).
 *
 * What it cannot see: a label drawn under a class that names none of kind, type or model.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk } from './css-scan'
import { WEB_SRC, openingTags, paintsLabel } from './ui-standard-scan'

const PANEL = 'components/sessions/BackgroundTasksPanel.tsx'
/** A class of the panel that names a kind, a type or a model: `bg-task-kind--host`, `task-group-agent-type`. */
const LABEL_HOOK = /(?<![\w-])((?:bg-tasks?|task-group)-[a-z-]*(?:kind|type|model)(?:--[a-z-]+)?)(?![\w-])/g
/** What a hook class may not set: the family's look and size. */
const LOOK = /^(padding(-.+)?|height|min-height|line-height|font(-(size|family|weight))?|text-transform|letter-spacing)$/

const hooksOf = (text: string): string[] => [...text.matchAll(LABEL_HOOK)].map((m) => m[1])

describe('a background task\'s kind label is the family label', () => {
  const source = fs.readFileSync(path.join(WEB_SRC, PANEL), 'utf8')
  const tags = openingTags(source, 'span').filter((tag) => hooksOf(tag).length > 0)

  it('finds the panel\'s labels (the scan still sees them)', () => {
    const hooks = new Set(tags.flatMap(hooksOf))
    for (const hook of ['bg-task-kind--command', 'bg-task-kind--task', 'bg-task-kind--walnut', 'bg-task-kind--host', 'task-group-agent-type', 'task-group-model']) {
      expect(hooks, `${hook} is still drawn by ${PANEL}`).toContain(hook)
    }
  })

  it.each(tags.map((tag) => [hooksOf(tag).join(' '), tag] as const))('%s is drawn with badge()', (_hook, tag) => {
    expect(tag, 'a kind, type or model label takes its look from badge() (components/common/badge.ts)').toMatch(/\$\{badge\((?:'accent')?\)\}/)
  })

  it('no stylesheet paints or sizes a label hook: the look is the family\'s', () => {
    const offenders: string[] = []
    for (const file of walk(path.join(WEB_SRC, 'styles'), ['.css'])) {
      const rel = path.relative(WEB_SRC, file)
      for (const d of scanCss(rel, fs.readFileSync(file, 'utf8'))) {
        if (!d.selectors.some((selector) => hooksOf(selector).length > 0)) continue
        if (paintsLabel(d.prop, d.value) || LOOK.test(d.prop)) offenders.push(`${rel}:${d.line} ${d.selectors.join(', ')} { ${d.prop}: ${d.value} }`)
      }
    }
    expect(offenders, 'a hook class keeps only its place (flex, margin, max-width)').toEqual([])
  })
})
