/** The `client budgets` lines a page wrote into the fixture server's log, for the specs that read what real use recorded. */
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'

export type BudgetLine = Record<string, unknown> & { message: string; tab?: string }

/** Every `client budgets` line this tab's page wrote into the fixture server's log (its daemon dir: LOG_DIR). */
export function budgetLines(walnutHome: string, tab: string): BudgetLine[] {
  const dir = path.join(walnutHome, 'daemon')
  const out: BudgetLine[] = []
  for (const f of fs.readdirSync(dir).filter((n) => n.startsWith('open-walnut-') && n.endsWith('.log'))) {
    for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) {
      if (!line.includes('"client budgets"') || !line.includes(tab)) continue
      try { const e = JSON.parse(line) as BudgetLine; if (e.message === 'client budgets' && e.tab === tab) out.push(e) } catch { /* a line being written */ }
    }
  }
  return out
}

/** The tab's name in the log. */
export async function tabOf(page: Page): Promise<string> {
  return page.evaluate(() => sessionStorage.getItem('walnut-log-tab') ?? '')
}
