/**
 * What thread-reply-card.spec.ts measures and writes with: the server calls it makes, the cropped
 * screenshots, where a card's buttons sit, and the contrast of its grey words.
 */
import fs from 'node:fs'
import { expect, type APIRequestContext, type Locator } from '@playwright/test'
import { withCssColor } from './css-color'

export async function send<R>(request: APIRequestContext, method: 'post' | 'patch' | 'put', url: string, data: unknown): Promise<R> {
  const res = await request[method](url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as R
}

export async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  const task = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
  if (task?.session_id) await request.post(`/api/v1/sessions/${task.session_id}/terminate`, { data: { force: true } })
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

/**
 * A screenshot of `target` alone into `dir`, at most 1280 wide (the user's rule for pictures): the
 * part of it in the viewport, so a list taller than the page is cut at the page's edges.
 */
export function shotTo(dir: string) {
  return async (target: Locator, name: string): Promise<void> => {
    fs.mkdirSync(dir, { recursive: true })
    const box = await target.boundingBox()
    expect(box).toBeTruthy()
    const view = target.page().viewportSize() ?? { width: 1440, height: 900 }
    const x = Math.max(0, box!.x)
    const y = Math.max(0, box!.y)
    const width = Math.min(box!.x + box!.width, view.width) - x
    const height = Math.min(box!.y + box!.height, view.height, y + 1400) - y
    expect(width > 0 && height > 0, `${name}: the target is out of view`).toBe(true)
    await target.page().screenshot({ path: `${dir}/${name}.png`, clip: { x, y, width: Math.min(width, 1280), height } })
  }
}

/** Where the card's answer row (its buttons) and its Follow up box sit, on the page and in the card. */
export async function actionsAt(card: Locator): Promise<{ y: number; inCard: number; box: number | null }> {
  return card.evaluate((el) => {
    const row = el.querySelector<HTMLElement>('.org-thread-actions')!
    const box = row.querySelector<HTMLElement>('[data-testid="org-thread-follow"]')
    const top = el.getBoundingClientRect().top
    return { y: Math.round(row.getBoundingClientRect().top), inCard: Math.round(row.getBoundingClientRect().top - top), box: box ? Math.round(box.getBoundingClientRect().top - top) : null }
  })
}

/** The contrast of an element's words over the first solid ground behind them (WCAG), read in the page (css-color.ts). */
export async function contrastOf(el: Locator): Promise<number> {
  return el.evaluate(withCssColor((toRgba) => (node: Element) => {
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }
      return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!)
    }
    const fg = toRgba(getComputedStyle(node).color)
    let bg: number[] | null = null
    for (let p: Element | null = node; p && !bg; p = p.parentElement) {
      const c = toRgba(getComputedStyle(p).backgroundColor)
      if (c[3] > 0.95) bg = c
    }
    bg ??= [255, 255, 255, 1]
    const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x)
    return Math.round(((hi! + 0.05) / (lo! + 0.05)) * 100) / 100
  }))
}
