/**
 * A heavily loaded page for the timing budgets (app-responsiveness-budget.spec.ts).
 *
 * The load: a large, mostly complete task list under Main and several VPs; Home with several session
 * panels; /org with Home hidden behind it and more panels (Home's, the node's chat and 2 pinned
 * beside it). HEAVY_PAGE floors below set the minimum DOM nodes, panels and message rows.
 * A light fixture (few nodes, 1 or 2 panels) can pass on code that is slow under heavy use, so the
 * budgets need a page of this weight to guard responsiveness.
 *
 * The chats are heavy-page-fixture.ts's working sessions (tool cards, code, tables, thread cards);
 * the census reads the page the way the app's own log does (web/src/utils/page-vitals.ts).
 */
import { expect, type Page } from '@playwright/test'
import { HEAVY_MAIN_SESSION, HEAVY_PIN_SESSIONS, heavyTaskOf } from './heavy-page-fixture'

/** The floors the census must reach for the page to count as heavy. */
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

/**
 * Every chat on the page read up to the first row of its window and back to its newest message. An
 * open draws only the rows near the reader (web/src/components/sessions/older-rows-rest.ts), so a
 * page just opened is light however long it is left alone; one that was read in carries every row
 * that went by, and is the heavy page the budgets are for. Ends once a whole pass drew nothing more.
 * A chat that shows no message yet is waited for; a page hidden behind another is left as it stands.
 */
export async function drawWholeChats(page: Page): Promise<void> {
  let last = -1
  await expect.poll(async () => {
    const empty = await page.evaluate(() => new Promise<number>((done) => {
      const boxes = () => [...document.querySelectorAll<HTMLElement>('.session-panel .session-history')]
        .filter((b) => b.clientHeight > 0 && !b.closest('.main-page-wrapper-hidden'))
      const until = performance.now() + 30_000
      let was = '', same = 0
      const frame = () => {
        for (const b of boxes()) if (b.scrollTop > 0) b.scrollTop = 0
        const is = boxes().map((b) => `${b.scrollHeight}/${b.scrollTop}`).join(' ')
        same = is === was ? same + 1 : 0
        was = is
        if (same < 60 && performance.now() < until) { requestAnimationFrame(frame); return }
        for (const b of boxes()) b.scrollTop = b.scrollHeight
        done(boxes().length ? boxes().filter((b) => !b.querySelector('.session-msg')).length : -1)
      }
      requestAnimationFrame(frame)
    }))
    const { nodes } = await census(page)
    const same = nodes === last
    last = nodes
    return { empty, same }
  }, { timeout: 150_000, intervals: [500], message: 'every chat drew the rows of its window' }).toEqual({ empty: 0, same: true })
}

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

/** Two working chats pinned beside Main on the Org page (the layout is saved before load). */
export async function pinBesideMain(page: Page): Promise<void> {
  const value = HEAVY_PIN_SESSIONS.map((sid) => ({ id: `task:${heavyTaskOf(sid)}`, locked: true, node: 'main' }))
  await page.addInitScript((v) => {
    if (sessionStorage.getItem('pw-heavy-pins')) return
    sessionStorage.setItem('pw-heavy-pins', '1')
    localStorage.setItem('open-walnut-layout:org-columns', JSON.stringify({ v: 1, value: v }))
  }, value)
}
