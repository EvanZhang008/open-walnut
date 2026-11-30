/**
 * Guard: a plugin's page has ONE "Runs on" row (2026-11-29, the design the user picked, option A:
 * "one Runs on row only"). With the experiment plugin_backend_on_host on, it is the Machine group's
 * (PluginRunsOnGroup), for the plugin's backend and its jobs alike; off, it is the jobs' row of today
 * (PluginJobsControls). The two never show together: the jobs' row steps aside exactly when the
 * Machine group shows, by the one flag PluginDetail computes for both.
 *
 * The class: any control labelled "Runs on" in web/src. Every file that has one is listed below
 * with the surface it is on; a new one fails here until someone says where it shows, and a second
 * one on the plugin page fails outright. The browser spec (plugin-runs-on.spec.ts) counts the rows
 * on the real page with the flag on and off.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = join(__dirname, '../..')
const WEB_SRC = join(ROOT, 'web/src')

/** A label, heading or menu title that reads "Runs on". */
const RUNS_ON_CONTROL = /(?:label|aria-label|heading|ariaLabel)=(?:"Runs on"|\{'Runs on'\}|\{<[^>]+>Runs on<)|>Runs on</

/** Every file with a "Runs on" control, and the surface it is on. */
const KNOWN: Record<string, 'plugin page' | string> = {
  'components/apps-page/PluginRunsOnGroup.tsx': 'plugin page',
  'components/settings/PluginJobsControls.tsx': 'plugin page',
  'components/sessions/DraftWhereRow.tsx': 'a new session draft: where it starts',
  'components/settings/sections/cloud/BrowserAccessGroup.tsx': 'Settings > Cloud: where the browser relay runs',
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

const read = (rel: string) => readFileSync(join(WEB_SRC, rel), 'utf8')

describe('a plugin page has one Runs on row', () => {
  it('every Runs on control in web/src is known, and only two are on the plugin page', () => {
    const found = walk(WEB_SRC).filter((f) => RUNS_ON_CONTROL.test(readFileSync(f, 'utf8'))).map((f) => relative(WEB_SRC, f)).sort()
    expect(found, 'a new "Runs on" control: add it to KNOWN with the surface it is on (one per plugin page)').toEqual(Object.keys(KNOWN).sort())
    expect(Object.entries(KNOWN).filter(([, where]) => where === 'plugin page').map(([f]) => f)).toHaveLength(2)
  })

  it('the jobs row steps aside exactly when the Machine group shows', () => {
    const jobs = read('components/settings/PluginJobsControls.tsx')
    // Its one "Runs on" row is inside the `!runsOnElsewhere` branch.
    const at = jobs.search(RUNS_ON_CONTROL)
    const guard = jobs.lastIndexOf('{!runsOnElsewhere && <SettingsRow', at)
    expect(guard, 'PluginJobsControls renders its Runs on row only when the Machine group does not').toBeGreaterThan(-1)
    expect(jobs.slice(guard, at)).not.toMatch(/<\/SettingsRow>|\/>\s*\}/)
    expect(jobs.match(new RegExp(RUNS_ON_CONTROL.source, 'g'))).toHaveLength(1)

    const page = read('components/apps-page/PluginDetail.tsx')
    // The new row replaces the old one only once it can show something (a view, or a failing read).
    expect(page).toMatch(/const runsOnShown = runsOnRead\.status === 'view' \|\| runsOnRead\.status === 'failed'/)
    expect(page).toMatch(/<PluginJobsControls pluginId=\{row\.id\} \{\.\.\.\(runsOnShown \? \{ runsOnElsewhere: true,/)
    expect(page).toMatch(/const machineGroup = runsOnShown && row\.installed && /)
    expect(page).toMatch(/\{machineGroup && <PluginRunsOnGroup /)
    // Rendered once each, and nowhere else.
    expect(page.match(/<PluginRunsOnGroup /g)).toHaveLength(1)
    expect(page.match(/<PluginJobsControls /g)).toHaveLength(1)
    const users = walk(WEB_SRC).filter((f) => /<PluginRunsOnGroup |<PluginJobsControls /.test(readFileSync(f, 'utf8'))).map((f) => relative(WEB_SRC, f))
    expect(users).toEqual(['components/apps-page/PluginDetail.tsx'])
  })

  it('the Machine group holds one Runs on row', () => {
    const group = read('components/apps-page/PluginRunsOnGroup.tsx')
    expect(group.match(/<SettingsRow\b/g)).toHaveLength(1)
    expect(group.match(/<MachinePicker\b/g)).toHaveLength(1)
  })

  // Review of the Runs on row, blocker 1: a plugin held here because another machine runs it is on.
  // The class: any view that reads a plugin row's `disabled` as off. Every such read goes through
  // readsOff (plugin-store-model.ts), and the app gate lets a held plugin's app stay; a new bare read
  // of a registry row's status in the Apps views fails here.
  it('every Apps view reads "off" through readsOff, so a plugin another machine runs reads on', () => {
    const files = walk(WEB_SRC).filter((f) => /\/(components\/apps-page|pages)\/[^/]+\.tsx?$/.test(f))
    const bare = files.flatMap((f) => {
      const rel = relative(WEB_SRC, f)
      if (rel === 'components/apps-page/plugin-store-model.ts') return []
      return readFileSync(f, 'utf8').split('\n').flatMap((line, i) => (/\.status\s*[!=]==\s*'disabled'/.test(line) ? [`${rel}:${i + 1}`] : []))
    })
    expect(bare, "read it with readsOff(row): a held plugin's status is 'disabled' too").toEqual([])
    expect(read('components/apps-page/plugin-store-model.ts')).toMatch(/export const readsOff = .*row\.status === 'disabled' && !row\.heldElsewhere/)
    expect(read('apps/registry.ts')).toMatch(/plugin\.state === 'active' \|\| plugin\.heldElsewhere === true/)
  })
})
