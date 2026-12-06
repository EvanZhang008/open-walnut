/**
 * Every browser spec on the shared fixture server that starts a session asking for a
 * permission (the mock CLI's `status-permission-test:<tool>`, directly or through a helper
 * such as board-kanban-fixture.ts) stops what it started when it is done: an afterAll or
 * afterEach that terminates the session or force-deletes its task. One left asking stays in
 * the feed's Needs Action for the rest of the run, so every later spec that opens the bell
 * finds Needs Action instead of All (2026-11-30: mention-palette-tasks-only.spec.ts had no
 * cleanup, and host-problems-settings.spec.ts failed after it in the same leg).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const DIR = path.resolve(__dirname, '../e2e/browser')
const ASKS = /status-permission-test:/
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts'))
const textOf = (f: string) => fs.readFileSync(path.join(DIR, f), 'utf8')

/** Helpers (not specs) that start asking sessions, by the module name a spec imports. */
const askingHelpers = files.filter((f) => !f.endsWith('.spec.ts') && ASKS.test(textOf(f))).map((f) => f.replace(/\.ts$/, ''))

function startsAskingSessions(text: string): boolean {
  if (ASKS.test(text)) return true
  return askingHelpers.some((h) => new RegExp(`from ['"]\\./${h}(?:\\.js)?['"]`).test(text))
}

/** A helper a teardown calls that force-deletes the tasks it is given (checked below). */
const CLEANERS = /\bcleanKanbanTeam\(/

/** A teardown hook, and a stop of a session or a forced delete of its task (itself or through a cleaner). */
function stopsWhatItStarted(text: string): boolean {
  return /\btest\.after(?:All|Each)\(/.test(text) && (/\/terminate\b|[?&]force=true/.test(text) || CLEANERS.test(text))
}

describe('asking sessions on the shared fixture server', () => {
  it('finds the specs that start them, through a helper too', () => {
    expect(askingHelpers).toContain('board-kanban-fixture')
    const asking = files.filter((f) => f.endsWith('.spec.ts') && startsAskingSessions(textOf(f)))
    expect(asking).toContain('mention-palette-tasks-only.spec.ts')
    expect(asking).toContain('board-kanban-dnd.spec.ts')
  })

  it('every spec that starts one stops it when it is done', () => {
    const offenders = files.filter((f) => f.endsWith('.spec.ts'))
      .filter((f) => { const t = textOf(f); return startsAskingSessions(t) && !stopsWhatItStarted(t) })
    expect(offenders, 'these specs leave a session asking on the shared fixture server: add a test.afterAll that terminates its sessions or deletes its tasks with ?force=true').toEqual([])
  })

  it('a cleaner it accepts force-deletes what it is given', () => {
    // cleanKanbanTeam (board-kanban-ticket-link.ts) deletes the team's tasks with ?force=true.
    const src = textOf('board-kanban-ticket-link.ts')
    const body = src.slice(src.indexOf('export async function cleanKanbanTeam('))
    expect(body).toMatch(/\/api\/tasks\/\$\{id\}\?force=true/)
    expect(stopsWhatItStarted('test.afterAll(() => cleanKanbanTeam(api, litter))')).toBe(true)
  })

  it('reads a teardown only with a stop in it', () => {
    expect(stopsWhatItStarted("test.afterAll(async ({ request }) => { await request.delete(`/api/tasks/${id}?force=true`) })")).toBe(true)
    expect(stopsWhatItStarted("test.afterAll(async ({ request }) => { await request.post(`/api/v1/sessions/${sid}/terminate`) })")).toBe(true)
    expect(stopsWhatItStarted("test.afterAll(async () => { await closeTheBrowser() })")).toBe(false)
    expect(stopsWhatItStarted("await request.delete(`/api/tasks/${id}?force=true`)")).toBe(false)
  })
})
