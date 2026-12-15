/**
 * The page's hold on his send, for the chat card specs (chat-thread-card-grey-now.spec.ts,
 * chat-thread-card-moved-on.spec.ts). Registered after mockSession's socket patch, so it wraps it:
 * while `__gnHold.ms` is set, a `session:send` waits that long before it leaves the page; while
 * `__gnHold.refuse` is set, the page answers it itself with a refusal after `ms` and nothing reaches
 * the server. `__gnHold.left`: when the held send left the page (performance.now()).
 */
import type { Page } from '@playwright/test'

export async function holdSends(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __gnHold: { ms: number; refuse: string; left: number }; WebSocket: typeof WebSocket }
    w.__gnHold = { ms: 0, refuse: '', left: Number.NaN }
    const Base = w.WebSocket
    w.WebSocket = class HeldWebSocket extends Base {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        if (new URL(String(url), window.location.href).pathname !== '/ws') return
        const inner = this.send.bind(this)
        this.send = (data: string | ArrayBufferLike | Blob | ArrayBufferView) => {
          let req: { type?: string; method?: string; id?: string } | null = null
          try { req = JSON.parse(data as string) } catch { /* not JSON */ }
          if (req?.type === 'req' && req.method === 'session:send') {
            const hold = w.__gnHold
            if (hold.refuse) {
              const id = req.id
              setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'res', id, ok: false, error: hold.refuse }) })), hold.ms)
              return
            }
            if (hold.ms) { setTimeout(() => { hold.left = performance.now(); inner(data) }, hold.ms); return }
          }
          inner(data)
        }
      }
    } as unknown as typeof WebSocket
    for (const key of Object.getOwnPropertyNames(Base)) {
      if (key !== 'prototype' && key !== 'length' && key !== 'name') {
        try { (w.WebSocket as unknown as Record<string, unknown>)[key] = (Base as unknown as Record<string, unknown>)[key] } catch { /* read-only */ }
      }
    }
  })
}

/** Holds the page's next sends by `ms`, refused with `refuse` when given (nothing then reaches the server). */
export async function armHold(page: Page, ms: number, refuse = ''): Promise<void> {
  await page.evaluate(([m, r]) => { (window as unknown as { __gnHold: { ms: number; refuse: string; left: number } }).__gnHold = { ms: m as number, refuse: r as string, left: Number.NaN } }, [ms, refuse] as const)
}
