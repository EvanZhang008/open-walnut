/**
 * Guards: a browser spec or helper that changes a server-wide setting on the ONE fixture server
 * every spec file shares puts it back, so the next spec file sees the fixture's own state.
 *
 * The incident (2026-12-05, one CI run, two browser legs):
 * - recent-opened-tab took its page's ui-prefs stub off (`page.unroute` of isolateUiPrefs's
 *   route) to see the real round trip, and its page wrote View: Recent, its folds and its Recent
 *   opens to the server. session-voice-selection, later in the leg, booted on View: Recent and
 *   never found its task.
 * - The kanban fixture set a `ticket:*` link rule (PUT /api/v1/tasks/meta/tag-display) that
 *   nothing removed, and task-tag-pills, later in its leg, read its ticket chip's title as a link.
 * Each passed alone and failed after the other file.
 *
 * What a file must do:
 * 1. A tag display rule or link it sets (`{ pattern, display | link }` to a value) it also
 *    removes (the same pattern, or the file's own list of patterns, to null).
 * 2. A file that takes the ui-prefs stub off reads the server's prefs first and puts them back
 *    (snapshotUiPrefs, restoreUiPrefs: ui-prefs-restore.ts).
 * 3. A file that cuts its page off with isolateUiPrefs and drops the page's routes
 *    (`unrouteAll`) puts the cut back right after, as the page still writes after it.
 * 4. A file that seeds the kanban team (which holds the ticket link rule) cleans it with
 *    cleanKanbanTeam, which lets go of the rule (board-kanban-ticket-link.ts).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(import.meta.dirname, '../e2e/browser')
const sources = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts'))
const read = (f: string) => fs.readFileSync(path.join(DIR, f), 'utf-8')

/** A string, template or identifier: a pattern or a value as written in the source. */
const TOKEN = String.raw`'[^'\n]*'|"[^"\n]*"|\x60[^\x60\n]*\x60|[\w.]+`
/** `{ pattern: P, display: V }` or `{ pattern, link }` (shorthand on either side). */
const RULE = new RegExp(String.raw`\{\s*pattern(?:\s*:\s*(${TOKEN}))?\s*,\s*(display|link)(?:\s*:\s*(${TOKEN}))?\s*\}`, 'g')

/** The tag display rules a source sets and never removes, as `kind pattern`. */
export function unremovedTagRules(src: string): string[] {
  if (!src.includes('tag-display')) return []
  const sets: Array<{ kind: string; pattern: string }> = []
  const removed = new Set<string>()
  const removedByList = new Set<string>()
  for (const m of src.matchAll(RULE)) {
    const pattern = m[1]
    const kind = m[2]
    const value = m[3] ?? kind
    if (value !== 'null') { sets.push({ kind, pattern: pattern ?? 'pattern' }); continue }
    // A removal over a variable pattern is a loop over the file's own list of patterns.
    if (pattern === undefined || /^[\w.]+$/.test(pattern)) removedByList.add(kind)
    if (pattern !== undefined) removed.add(`${kind} ${pattern}`)
  }
  return sets.filter((s) => !removed.has(`${s.kind} ${s.pattern}`) && !removedByList.has(s.kind))
    .map((s) => `${s.kind} ${s.pattern}`)
}

/**
 * Rules set and never removed on purpose, each checked harmless. task-tags-key-value's keys are
 * its own (`tkt`, `tkt-id`): only its tasks and its fixture task pw-task-tags carry them, and the
 * two other specs that use pw-task-tags (session-transfer, turn-fold-matrix) read no tag pill.
 * The chromium and webkit runs of that file share the server, so neither may take the rules from
 * the other mid-run. Shrink only.
 */
const KEPT_RULES = [
  "task-tags-key-value.spec.ts: display 'tkt:*'",
  "task-tags-key-value.spec.ts: display 'tkt-id:*'",
  "task-tags-key-value.spec.ts: link 'tkt:*'",
]

const UNROUTES_PREFS = /\.unroute\([^)\n]*ui-prefs/

/** A source that takes the ui-prefs stub off without putting the server's prefs back. */
export function unroutesPrefsUnrestored(src: string): boolean {
  return UNROUTES_PREFS.test(src) && !(/snapshotUiPrefs\(/.test(src) && /restoreUiPrefs\(/.test(src))
}

/** The lines where a page cut off with isolateUiPrefs drops its routes and stays uncut. */
export function unrouteAllUncut(src: string): number[] {
  if (!/\bisolateUiPrefs\(/.test(src)) return []
  const lines = src.split('\n')
  const out: number[] = []
  lines.forEach((line, i) => {
    const at = line.indexOf('.unrouteAll(')
    if (at < 0) return
    const after = `${line.slice(at)}\n${lines[i + 1] ?? ''}`
    if (!/\bisolateUiPrefs\(/.test(after)) out.push(i + 1)
  })
  return out
}

/** A source that seeds the kanban team and never lets go of its link rule. */
export function seedsKanbanUncleaned(src: string): boolean {
  return /\bseedKanbanTeam\(/.test(src) && !/test\.afterAll\([^\n]*cleanKanbanTeam\(|^\s*await cleanKanbanTeam\(/m.test(src)
}

describe('a browser spec puts the shared server\'s settings back', () => {
  it('catches the shapes it was written for', () => {
    const kanban = "export async function setTicketLinkRule(api) {\n  await call(api, 'PUT', '/api/v1/tasks/meta/tag-display', { pattern: 'ticket:*', link: KANBAN_TICKET_LINK })\n}"
    expect(unremovedTagRules(kanban)).toEqual(["link 'ticket:*'"])
    expect(unremovedTagRules(`${kanban}\nawait put('/api/v1/tasks/meta/tag-display', { pattern: 'ticket:*', link: null })`)).toEqual([])
    // A display rule removed does not remove the link of the same pattern.
    const both = "api('/api/v1/tasks/meta/tag-display', 'PUT', { pattern: 'tkt:*', display: 'value' })\napi('/api/v1/tasks/meta/tag-display', 'PUT', { pattern: 'tkt:*', link: `${ORIGIN}/{value}` })\napi('x/tag-display', 'PUT', { pattern: 'tkt:*', display: null })"
    expect(unremovedTagRules(both)).toEqual(["link 'tkt:*'"])
    // The file's own list, removed in a loop.
    const listed = "litter.push(`${ns}:*`)\nawait api('/api/v1/tasks/meta/tag-display', 'PUT', { pattern: `${ns}:*`, display: 'hidden' })\nfor (const pattern of litter) body: JSON.stringify({ pattern, display: null })"
    expect(unremovedTagRules(listed)).toEqual([])

    const recent = "test('x', async ({ page }) => {\n  await page.unroute(/\\/api\\/ui-prefs(\\?|$)/)\n  await chooseViewOption(page, 'recent')\n})"
    expect(unroutesPrefsUnrestored(recent)).toBe(true)
    expect(unroutesPrefsUnrestored(`const prefs = await snapshotUiPrefs(API)\n${recent}\ntest.afterEach(async ({ context }) => { await restoreUiPrefs(context, prefs) })`)).toBe(false)

    const cut = "test.beforeEach(async ({ page }) => { await isolateUiPrefs(page) })\n  } finally {\n    await page.unrouteAll({ behavior: 'ignoreErrors' })\n    await setGoingOn(page, true)"
    expect(unrouteAllUncut(cut)).toEqual([3])
    expect(unrouteAllUncut(cut.replace("'ignoreErrors' })\n", "'ignoreErrors' })\n    await isolateUiPrefs(page)\n"))).toEqual([])
    expect(unrouteAllUncut(cut.replace('isolateUiPrefs(page)', 'isolateUiPrefsContext(context)'))).toEqual([])

    const seeded = "test.beforeAll(async () => { team = await seedKanbanTeam(api, { engine, litter }) })\ntest.afterAll(async () => {\n  for (const id of litter) await fetch(`${API}/api/tasks/${id}`, { method: 'DELETE' })\n})"
    expect(seedsKanbanUncleaned(seeded)).toBe(true)
    expect(seedsKanbanUncleaned(`${seeded}\ntest.afterAll(() => cleanKanbanTeam(api, litter))`)).toBe(false)
  })

  it('every tag display rule a browser file sets, it removes', () => {
    const writers = sources.filter((f) => read(f).includes('/api/v1/tasks/meta/tag-display'))
    expect(writers.length).toBeGreaterThan(2)
    const left = writers.flatMap((f) => unremovedTagRules(read(f)).map((r) => `${f}: ${r}`))
      .filter((r) => !KEPT_RULES.includes(r))
    expect(left, 'remove it after the test: PUT the same pattern with display: null or link: null').toEqual([])
  })

  it('the rules kept on purpose are still set and kept (the list only shrinks)', () => {
    const kept = sources.flatMap((f) => unremovedTagRules(read(f)).map((r) => `${f}: ${r}`))
    expect(KEPT_RULES.filter((r) => !kept.includes(r)), 'it is removed now: take it off KEPT_RULES').toEqual([])
  })

  it('a file that takes the ui-prefs stub off puts the server\'s prefs back', () => {
    const left = sources.filter((f) => unroutesPrefsUnrestored(read(f)))
    expect(left, 'snapshotUiPrefs before the unroute, restoreUiPrefs after the test (ui-prefs-restore.ts)').toEqual([])
  })

  it('a page cut off with isolateUiPrefs stays cut off after its routes are dropped', () => {
    const left = sources.flatMap((f) => unrouteAllUncut(read(f)).map((line) => `${f}:${line}`))
    expect(left, 'call isolateUiPrefs(page) again right after page.unrouteAll').toEqual([])
  })

  it('every kanban file lets go of the ticket link rule', () => {
    const seeders = sources.filter((f) => /\bseedKanbanTeam\(/.test(read(f)) && f !== 'board-kanban-fixture.ts')
    expect(seeders.length).toBeGreaterThan(10)
    const left = seeders.filter((f) => seedsKanbanUncleaned(read(f)))
    expect(left, 'clean the team with test.afterAll(() => cleanKanbanTeam(api, litter))').toEqual([])
  })
})
