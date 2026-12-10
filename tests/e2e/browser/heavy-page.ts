/**
 * The user's page at its real weight, for the timing budgets (app-responsiveness-budget.spec.ts).
 *
 * His Mac on 2026-12-09 (page-vitals log, 16:43 to 17:08Z): about 1,169 tasks (84% complete) under
 * Main and several VPs; Home with 4 session panels, 180 message rows, 17,200 DOM nodes; /org with
 * Home hidden behind it, 7 panels (Home's 4, the node's chat and 2 pinned beside it), 415 rows,
 * 29,100 nodes. The lighter fixture these budgets ran on before (about 2,700 nodes, 1 or 2 panels)
 * passed on the code he found unusable, so a budget there guarded nothing he feels.
 *
 * The chats are heavy-page-fixture.ts's working sessions (tool cards, code, tables, thread cards);
 * the census reads the page the way the app's own log does (web/src/utils/page-vitals.ts).
 */
import type { Page } from '@playwright/test'
import { HEAVY_MAIN_SESSION, HEAVY_PIN_SESSIONS, heavyTaskOf } from './heavy-page-fixture'

/** What his page held (the floors the census must reach). */
export const USER_PAGE = {
  home: { nodes: 17_200, panels: 4, msgRows: 180 },
  org: { nodes: 29_100, panels: 7, msgRows: 415 },
} as const

export interface Census { nodes: number; panels: number; msgRows: number; anims: number; svgs: number }

/** The page as page-vitals.ts counts it. */
export const census = (page: Page): Promise<Census> => page.evaluate(() => ({
  nodes: document.querySelectorAll('*').length,
  panels: document.querySelectorAll('.session-panel').length,
  msgRows: document.querySelectorAll('.session-msg').length,
  anims: document.getAnimations?.().length ?? 0,
  svgs: document.getElementsByTagName('svg').length,
}))

/** Six VPs over the dense list's first projects, three leading a second one (org_leads). */
const VPS: Array<{ project: string; leads?: string[] }> = [
  { project: 'Project 1', leads: ['Project 7'] }, { project: 'Project 2' }, { project: 'Project 3', leads: ['Project 8'] },
  { project: 'Project 4' }, { project: 'Project 5', leads: ['Project 9'] }, { project: 'Project 6' },
]

/** Main (its chat a heavy working session), the VPs, and the two tasks pinned beside Main. */
export function heavyOrg(): Array<Record<string, unknown>> {
  const at = new Date(Date.now() - 7 * 60_000).toISOString()
  const base = (id: string, title: string, project: string) => ({
    id, title, project, phase: 'IN_PROGRESS', status: 'in_progress', priority: 'none', source: 'local',
    created_at: at, updated_at: at, description: '', summary: '', note: '', subtasks: [], tags: [], session_ids: [] as string[],
  })
  return [
    { ...base('budget-org-main', 'Main', 'Inbox'), org_role: 'main', session_id: HEAVY_MAIN_SESSION, session_ids: [HEAVY_MAIN_SESSION] },
    ...VPS.map((vp) => ({ ...base(`budget-org-vp-${vp.project}`, `${vp.project} VP`, vp.project), org_role: 'lead', ...(vp.leads ? { org_leads: vp.leads } : {}) })),
  ]
}

/** Open work under the VPs: a working status on each (the rows' live dots), every fifth a Director's child. */
export function withOrgWork(tasks: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const heads = new Map<string, string>()
  return tasks.map((t) => {
    // Main and the VPs keep their own shape: only the work under them gets Directors and statuses.
    if (t.org_role || (t.phase !== 'IN_PROGRESS' && t.phase !== 'TODO')) return t
    const project = String(t.project)
    const head = heads.get(project)
    if (!head) { heads.set(project, String(t.id)); return t }
    const n = Number(String(t.id).replace(/\D/g, ''))
    return {
      ...t,
      ...(n % 5 === 0 ? { parent_task_id: head } : {}),
      ...(t.phase === 'IN_PROGRESS' ? { user_status: { state: 'working', now: `Step ${n}`, at: t.updated_at } } : {}),
    }
  })
}

/** Two working chats pinned beside Main on the Org page, as the user keeps them (saved before load). */
export async function pinBesideMain(page: Page): Promise<void> {
  const value = HEAVY_PIN_SESSIONS.map((sid) => ({ id: `task:${heavyTaskOf(sid)}`, locked: true, node: 'main' }))
  await page.addInitScript((v) => {
    if (sessionStorage.getItem('pw-heavy-pins')) return
    sessionStorage.setItem('pw-heavy-pins', '1')
    localStorage.setItem('open-walnut-layout:org-columns', JSON.stringify({ v: 1, value: v }))
  }, value)
}
