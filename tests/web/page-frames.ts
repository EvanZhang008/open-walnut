/**
 * The frames of a made-up page on a fake clock: what the page does a frame later (the list hears of his press, a write goes out
 * after paint, write-after-paint.ts; the page's one clock tells a line, working-clock.ts) comes as the fake time moves.
 */
import { vi } from 'vitest'
import { act } from '../../web/node_modules/react/index.js'

export function pageFrames(g: Record<string, unknown>): void {
  g.requestAnimationFrame = (f: (at: number) => void) => setTimeout(() => f(Date.now()), 16)
  g.cancelAnimationFrame = (n: ReturnType<typeof setTimeout>) => clearTimeout(n)
}
/** His press, and the frame it is painted in. */
export const pressed = (press: () => unknown): Promise<void> => act(async () => { const sent = press(); await vi.advanceTimersByTimeAsync(40); await sent })
