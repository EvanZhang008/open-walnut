/**
 * Every setting's help line, as the page draws it, is one short line (standard.md, "Words", rule 8).
 *
 * The source ratchet (tests/web/ui-words-ratchet.test.ts, longHelp) reads `help="..."` literals; a
 * help built by a function, a constant from another file or a registry (the Experimental page's
 * forty descriptions, 2026-11-22 audit) only shows its length once drawn. So this walks every
 * Settings pane by its nav and measures each `.settings-row-help` the fixture shows. A longer text
 * goes on the row's hover (its `title`) or the docs.
 *
 * Suggestion Accuracy's "Recent guesses" rows are records, not settings: the label is when the
 * guess was made and the line is the guess itself (a project and a folder path), shown whole. This
 * spec answers that pane's read with records of its own, so what it measures never depends on what
 * a spec before it on the same fixture server launched (2026-12-16, main CI run 49742568419: a
 * draft spec's record, labelled "Today 7:49 AM", reached this spec when the shards were laid out
 * anew). Their labels come from the formatter the pane draws them with, so "Today 7:49 AM",
 * "Yesterday ..." and "Nov 3, ..." are all the same rule here.
 */
import { test, expect, type Page } from '@playwright/test'
import { lineStart, pointInTime } from '../../../src/core/time-words'

test.setTimeout(240_000)

/** The help line's cap, the source ratchet's own (tests/web/ui-words-scan.ts HELP_MAX). */
const HELP_MAX = 120

/**
 * Rows whose line is their content, not an explanation, by label: the extension's numbered install
 * steps. An error message (a line with "Error:") is also shown whole: it says what went wrong.
 */
const SHOWN_WHOLE = new Set(['Chrome, Edge, Brave or Arc'])

const MIN = 60_000
const DAY = 24 * 60 * MIN
const LONG_FOLDER = '/tmp/settings-help-short/projects/a-folder-path-long-enough-that-the-record-runs-past-the-help-cap'

/**
 * The records this spec's Suggestion Accuracy pane shows: one from today, one from yesterday and one
 * from weeks ago, each line longer than HELP_MAX, so the record rule is met in every form its label
 * takes. Today's is at most 2 minutes old and never before midnight; yesterday's is at its noon.
 */
function ownRecords(now: number) {
  const midnight = new Date(now).setHours(0, 0, 0, 0)
  const yesterdayNoon = new Date(midnight - 12 * 60 * MIN).getTime()
  return [now - Math.min(2 * MIN, now - midnight), yesterdayNoon, now - 40 * DAY].map((at) => ({
    at: new Date(at).toISOString(),
    surface: 'draft',
    entries: [
      { field: 'project', suggested: 'HelpShortProj', verdict: 'dropped' },
      { field: 'cwd', suggested: LONG_FOLDER, chosen: `${LONG_FOLDER}-other`, verdict: 'changed' },
    ],
  }))
}

const stats = (kept: number, changed: number, dropped: number) => {
  const total = kept + changed + dropped
  return { kept, changed, dropped, total, accuracy: total ? kept / total : null }
}

/** Suggestion Accuracy's read answers with this spec's records only (GET /api/tasks/suggest-accuracy). */
async function answerAccuracyWithOwnRecords(page: Page, records: ReturnType<typeof ownRecords>): Promise<void> {
  await page.route((url) => url.pathname === '/api/tasks/suggest-accuracy', (route) => route.fulfill({
    json: {
      commits: records.length,
      fields: { project: stats(0, 0, records.length), cwd: stats(0, records.length, 0) },
      overall: stats(0, records.length, records.length),
      recent: records,
      since: records[records.length - 1]!.at,
      until: records[0]!.at,
    },
  }))
}

/** The panes of Settings: its nav entries, minus the ones that are links to another page (Agents). */
async function navIds(page: Page): Promise<string[]> {
  return page.$$eval('.settings-nav [data-testid^="settings-nav-"]', (els) => els
    .filter((e) => !(e instanceof HTMLAnchorElement && !new URL(e.href).pathname.startsWith('/settings')))
    .map((e) => e.getAttribute('data-testid')!.slice('settings-nav-'.length)))
}

test('every help line in Settings is 120 characters or less', async ({ page }) => {
  const startedAt = Date.now()
  const records = ownRecords(startedAt)
  // A record's label as the pane writes it (SuggestAccuracyPanel: lineStart(pointInTime(at))). Both
  // ends of the walk count, so a walk across midnight still knows its own records.
  const labelsAt = (now: number) => records.map((r) => lineStart(pointInTime(r.at, { now })))
  const isOwnRecord = (label: string) => [startedAt, Date.now()].some((now) => labelsAt(now).includes(label))
  // The three forms the pane writes, the one that went red first ("Today 7:49 AM", run 49742568419).
  expect(labelsAt(startedAt).map((l) => l.replace(/\d{1,2}:\d{2}\s[AP]M$/, 'CLOCK').replace(/^[A-Z][a-z]{2} \d{1,2}(, \d{4})?,/, 'DATE,'))).toEqual(['Today CLOCK', 'Yesterday CLOCK', 'DATE, CLOCK'])
  await answerAccuracyWithOwnRecords(page, records)

  await page.goto('/settings')
  await expect(page.locator('.settings-nav')).toBeVisible({ timeout: 30_000 })
  const ids = await navIds(page)
  expect(ids.length).toBeGreaterThan(10)
  expect(ids, 'the pane that shows records is walked').toContain('suggest-accuracy')
  const long: string[] = []
  const recordRows: Array<{ label: string; length: number }> = []
  for (const id of ids) {
    const item = page.getByTestId(`settings-nav-${id}`)
    if (!(await item.isVisible())) continue
    await item.click()
    await expect(item).toHaveAttribute('aria-current', 'page')
    if (id === 'suggest-accuracy') await expect(page.locator('.settings-pane .suggest-accuracy-record')).toHaveCount(records.length)
    await page.waitForTimeout(800)
    const rows = await page.$$eval('.settings-pane p.settings-row-help', (els) => els.map((el) => ({
      label: el.closest('.settings-row')?.querySelector('.settings-row-label')?.textContent?.trim() ?? '',
      text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
      record: !!el.closest('.suggest-accuracy-record'),
    })))
    for (const r of rows) {
      if (r.record) recordRows.push({ label: r.label, length: r.text.length })
      // This spec's own records are shown whole: their line is the record itself.
      if (r.text.length > HELP_MAX && !SHOWN_WHOLE.has(r.label) && !/\bError:/.test(r.text) && !(r.record && isOwnRecord(r.label))) long.push(`${id} > ${r.label}: ${r.text.length} chars: ${r.text.slice(0, 90)}...`)
    }
  }
  expect(long, 'help lines over 120 characters: shorten each, the rest goes on the row\'s hover').toEqual([])
  // The record rule was really used: each of this spec's records was drawn, labelled as the pane's
  // formatter writes it, with a line past the cap.
  expect(recordRows.map((r) => isOwnRecord(r.label)), JSON.stringify(recordRows)).toEqual(records.map(() => true))
  expect(recordRows.every((r) => r.length > HELP_MAX), JSON.stringify(recordRows)).toBe(true)
})
