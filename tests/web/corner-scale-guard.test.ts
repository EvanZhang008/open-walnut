/**
 * A corner comes from the scale: `--radius-xs` 4 px (a key cap, inline code, a long label), `--radius-sm`
 * 8 px (a row of a list, a small box), `--radius-md` 12 px (a menu or popover, `--overlay-radius`),
 * `--radius-lg` 16 px (a card, a dialog), `--radius-full` (every key, chip, count and thin bar), and a
 * field's own `--field-radius`. No stylesheet writes a corner of its own between two steps
 * (standard.md, "Only tokens" and "One shape family": "a row of a list (8 px)", "Never a corner between
 * the two (6 px, 10 px, 4 px) on a key").
 *
 * 2026-12-11 UI audit: 153 rules drew a 6 px corner: the rows of Home's lists, a tool step in a chat, the
 * notes tree, command and mention lists, notes and error boxes, code blocks, beside the same kinds of
 * rows at 8 px. Each is the token now (rows and boxes 8 px; three thin bars, a count and five keys
 * round; inline code and a key cap 4 px).
 *
 * 2026-12-12: 14 of the 70 rules at 10 px were a row (the quick bar's rows, a phone's rows, an asked
 * question's row: 8 px), a popover (12 px), a 20 px key (already round at 10 px) or a field (its own
 * 10 px token). The other 56 are cards, panels and boxes: a card is 16 px in the standard, and which of
 * 12 or 16 px they take is the user's pick, so they are listed below. The list only gets shorter.
 *
 * The class, in web/src and the shipped plugins: a `border-radius` whose value holds a raw `6px` or
 * `10px`. One corner written alone (`border-top-left-radius`, a bubble's tail) is not read. The other
 * raw corners are counted by ui-standard-ratchet.test.ts (radiusNotToken).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { walk, scanCss } from './css-scan'
import { WEB_SRC, pluginStyles } from './ui-standard-scan'

/** `file:line selector` of every rule whose corner holds the raw length `px` (6 or 10). */
export function rawCorners(sheets: [string, string][], px: number): string[] {
  const raw = new RegExp(`(?<![\\w.-])${px}px\\b`)
  const out: string[] = []
  for (const [rel, text] of sheets) {
    for (const d of scanCss(rel, text)) {
      if (d.prop === 'border-radius' && raw.test(d.value)) out.push(`${rel}:${d.line} ${d.selectors.join(', ')}`)
    }
  }
  return out
}

/** `file:line selector` of every rule whose corner is a raw 6 px. */
export const sixPxCorners = (sheets: [string, string][]): string[] => rawCorners(sheets, 6)

/**
 * The cards, panels and boxes still at 10 px, as `file selector`: they wait for the user's pick of a
 * card's corner. Never add a line: a new rule takes a token. Delete a line when its rule takes one.
 */
const CARDS_AT_10PX = new Set<string>([
  'apps/mail/mail-compose.css .mail-compose-quote',
  'apps/mail/mail-reader.css .mail-reader-detail-rows',
  'apps/mail/mail-reader.css .mail-invite',
  'apps/mail/mail-router-settings.css .mail-router-settings .mail-router-block',
  'components/drawing/drawing-workspace.css .drawing-diagram-note, .drawing-text-diagram',
  'popout/ext-panel.css .ext-approval',
  'popout/ext-panel.css .ext-ask-approval',
  'popout/ext-panel.css .ext-relay-strip',
  'styles/apps-page.css .plugin-icon.plugin-icon--lg',
  'styles/apps-page.css .apps-note',
  'styles/apps-page.css .apps-quick-tile',
  'styles/attachments.css .file-card',
  'styles/board-kanban-controls.css .kanban-skeleton-lane',
  'styles/board-kanban.css .board-kanban .kanban-lanes-wide .kanban-lane',
  'styles/board-kanban.css .board-kanban .kanban-lanes-wide .kanban-lane-head-wrap',
  'styles/board-kanban.css .board-kanban .kanban-lanes-narrow .kanban-lane',
  'styles/board-kanban.css .board-kanban .kanban-lane-head-wrap[data-flash="true"]',
  'styles/board-kanban.css .board-kanban .kanban-done-rail',
  'styles/change-card.css .change-card .change-card-now',
  'styles/devices-ways.css .devices-now',
  'styles/file-doc-bar.css .sfe-recent-list',
  'styles/first-run.css .fr-hosts',
  'styles/globals.css .task-selection-bar',
  'styles/globals.css .devices-target',
  'styles/globals.css .cloud-provider-card',
  'styles/globals.css .cloud-whathappens',
  'styles/globals.css .cloud-fieldset',
  'styles/globals.css .cloud-manual',
  'styles/globals.css .cloud-pair-card',
  'styles/host-fleet.css .hf-panel',
  'styles/host-fleet.css .hf-dash .hf-stat, .hf-dash .hf-panel, .hf-dash .hf-card',
  'styles/org-chart.css .oc-vp',
  'styles/org-chart.css .oc-own',
  'styles/org-page.css .org-team-col',
  'styles/passage-comments.css .pending-comments',
  'styles/passwords.css .pw-secret-key',
  'styles/passwords.css .pw-import-stats > div',
  'styles/passwords.css .pw-side-warn',
  'styles/remote-hosts.css .hf-topo-node:focus-visible',
  "styles/remote-hosts.css .settings-fold[data-testid='remote-hosts-more'][data-open='true']",
  "styles/remote-hosts.css .settings-fold[data-testid='remote-hosts-more'][data-open='true'] > .settings-fold-head",
  'styles/session-browser-card.css .session-browser-shot',
  'styles/session-servers.css .session-servers-rows',
  'styles/settings-fold.css .settings-fold-head',
  'styles/settings-fold.css .settings-fold-group',
  'styles/settings-fold.css .settings-fold-group-head:focus-visible',
  'styles/settings-rows.css .settings-group.settings-subcard, .settings-group',
  'styles/settings-shell.css .settings-skeleton-group',
  'styles/thread-stack-chrome.css .thread-strip',
  'styles/walnut-agent.css .ask-walnut-agent-list',
  'styles/workspaces.css .project-scripts-form',
  '../../examples/plugins/walnut-time/src/web/styles-views.ts .wt-tt:focus-visible',
  '../../examples/plugins/walnut-time/src/web/styles-views.ts .wt-tt-scroll',
  '../../examples/plugins/walnut-time/src/web/styles-views.ts .wt-tp-ribbon',
  '../../plugin-store/notes-import/src/web/styles.ts .ni-group',
  '../../plugin-store/walnut-rhythm/src/web/styles.ts .rhythm-group',
])

function shippedSheets(): [string, string][] {
  return [
    ...walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')] as [string, string]),
    ...pluginStyles().map(([f, text]) => [path.relative(WEB_SRC, f), text] as [string, string]),
  ]
}

describe('a corner comes from the scale', () => {
  it('finds a 6 px corner, alone or among others, and passes the tokens', () => {
    expect(sixPxCorners([['a.css', '.row { border-radius: 6px; }']])).toEqual(['a.css:1 .row'])
    expect(sixPxCorners([['a.css', '.tab { border-radius: 0 6px 6px 0; }']])).toEqual(['a.css:1 .tab'])
    expect(sixPxCorners([['a.css', '.row { border-radius: var(--radius-sm); }\n.tab { border-radius: 0 var(--radius-sm) var(--radius-sm) 0; }']])).toEqual([])
    // Another length that only ends in 6, a token's fallback step and one corner alone are not it.
    expect(sixPxCorners([['a.css', '.card { border-radius: 16px; }\n.bubble { border-top-left-radius: 6px; }\n.pad { padding: 6px; }']])).toEqual([])
  })

  it('finds a 10 px corner and passes a token, a longer length and one corner alone', () => {
    expect(rawCorners([['a.css', '.row { border-radius: 10px; }']], 10)).toEqual(['a.css:1 .row'])
    expect(rawCorners([['a.css', '.head { border-radius: 10px 10px 0 0; }']], 10)).toEqual(['a.css:1 .head'])
    expect(rawCorners([['a.css', '.row { border-radius: var(--radius-sm); }\n.field { border-radius: var(--field-radius); }\n.pop { border-radius: var(--overlay-radius); }']], 10)).toEqual([])
    expect(rawCorners([['a.css', '.card { border-radius: 110px; }\n.pad { padding: 10px; }\n.tail { border-top-left-radius: 10px; }']], 10)).toEqual([])
  })

  it('no stylesheet writes a 6 px corner', () => {
    const sheets = shippedSheets()
    expect(sheets.length).toBeGreaterThan(100)
    expect(sixPxCorners(sheets), 'write `border-radius: var(--radius-sm)` for a row or a small box (`--radius-full` for a key or a thin bar, `--radius-xs` for inline code)').toEqual([])
  })

  it('no new 10 px corner: only the cards that wait for the pick, and their list only gets shorter', () => {
    const found = rawCorners(shippedSheets(), 10)
    const names = found.map((f) => f.replace(/^(\S+?):\d+ /, '$1 '))
    const added = found.filter((_, i) => !CARDS_AT_10PX.has(names[i]!))
    expect(added, 'write a token: `--radius-sm` for a row or a small box, `--overlay-radius` for a menu or popover, `--radius-lg` for a card, `--radius-full` for a key, `--field-radius` for a field').toEqual([])
    const gone = [...CARDS_AT_10PX].filter((k) => !names.includes(k))
    expect(gone, 'these rules no longer draw a 10 px corner: delete their lines from CARDS_AT_10PX').toEqual([])
  })
})
