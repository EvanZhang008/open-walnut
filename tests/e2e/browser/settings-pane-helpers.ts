/**
 * When a Settings pane that a spec walks has its content, so an audit of the pane checks real rows.
 * A pane that reads its rows from the server (Hooks: GET /api/hooks) shows a loading state until
 * they come; audited after a fixed sleep on a slow machine it has no row to fail on, and the audit
 * passes by seeing nothing.
 */
import { expect, type Page } from '@playwright/test'

/**
 * Panes whose content is not settings rows, each with what shows it arrived: Mail rules lists its
 * rules in a list of its own, and Phones & Cloud lands on a tab that, with no phone paired, says so.
 */
export const OWN_CONTENT: Readonly<Record<string, string>> = {
  'mail-rules': '.mail-rules-builtin',
  devices: '.settings-section[id^="devices-"] .empty-state[data-kind="empty"]',
}

/**
 * Waits until the pane now showing has its content: no loading state left in it and at least one
 * row in a group (for a pane of OWN_CONTENT, its own content). A real condition, never a sleep.
 */
export async function waitForPaneContent(page: Page, pane: string, timeout = 20_000) {
  await expect.poll(() => page.evaluate((own) => {
    const shown = (e: Element) => e.getBoundingClientRect().height > 0
    const root = document.querySelector('.settings-pane')
    if (!root) return 'no pane'
    const busy = Array.from(root.querySelectorAll('[aria-busy="true"]')).filter(shown)
    if (busy.length) return `still loading: ${(busy[0]!.textContent ?? '').trim().slice(0, 40)}`
    const rows = own ? `.settings-group .settings-row, ${own}` : '.settings-group .settings-row'
    return Array.from(root.querySelectorAll(rows)).some(shown) ? 'ready' : 'no rows'
  }, OWN_CONTENT[pane] ?? null), { message: `pane ${pane} never showed its rows`, timeout }).toBe('ready')
}
