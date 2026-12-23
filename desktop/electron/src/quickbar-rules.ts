/**
 * The quick bar panel's plain rules, those of desktop/QuickBarPanel.swift: where the panel sits, and
 * which link an `open` message becomes. No Electron in here (tests/desktop/electron-shell-rules.test.ts).
 */
import { buildOpenTargetLink } from '../../../src/core/open-target-link'
import type { Rect } from './policy'

export const BAR_WIDTH = 680
export const RECEIPTS_WIDTH = 360

export type PanelMode = 'bar' | 'receipts' | 'hidden'

export const panelMode = (value: unknown): PanelMode => (value === 'bar' || value === 'receipts' ? value : 'hidden')

const within = (height: unknown, least: number, most: number): number => Math.round(Math.max(least, Math.min(typeof height === 'number' && Number.isFinite(height) ? height : 72, most)))

/**
 * `area` is the screen less its menu bar and Dock. A bar that is open already (`open`) keeps its top
 * left corner as it grows, so the people list opens downward; the receipts stand in the bottom left.
 */
export function panelRect(mode: 'bar' | 'receipts', height: unknown, area: Rect, open?: { x: number; y: number }): Rect {
  if (mode === 'receipts') {
    const h = within(height, 40, area.height * 0.8)
    return { x: area.x + 16, y: area.y + area.height - 16 - h, width: RECEIPTS_WIDTH, height: h }
  }
  return {
    x: open?.x ?? Math.round(area.x + (area.width - BAR_WIDTH) / 2),
    y: open?.y ?? Math.round(area.y + area.height * 0.18),
    width: BAR_WIDTH,
    height: within(height, 56, area.height * 0.7),
  }
}

/** A path the page names, else the chat of the task it names. */
export function openLinkOf(msg: Record<string, unknown>): string | null {
  if (typeof msg.to === 'string' && msg.to.startsWith('/')) return buildOpenTargetLink(msg.to)
  return typeof msg.taskId === 'string' && msg.taskId ? buildOpenTargetLink(`/tasks/${msg.taskId}`) : null
}
