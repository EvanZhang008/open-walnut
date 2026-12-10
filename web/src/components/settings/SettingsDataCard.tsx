/**
 * A table or list of data on a Settings page sits in a white card, like every row of settings
 * (standard.md, "Page grounds": a page made of cards is grey with white cards). It is a group whose
 * one row is as wide as the card. A table that shares its card with other rows is drawn as that
 * group's own stacked row instead (Page Use, Suggestion Accuracy).
 *
 * 2026-12-10, the UI audit: the tables of Walnut Health and Real Use were drawn straight on the grey
 * ground, beside three panes whose tables were in cards. `tests/web/settings-table-card-guard.test.ts`
 * holds it.
 */
import type { ReactNode } from 'react'
import { SettingsGroup } from './SettingsSection'

export function SettingsDataCard({ children, className, 'data-testid': testId }: { children: ReactNode; className?: string; 'data-testid'?: string }) {
  return (
    <SettingsGroup className={className} data-testid={testId}>
      <div className="settings-row settings-row-stacked settings-data-row" data-wide="true">{children}</div>
    </SettingsGroup>
  )
}
