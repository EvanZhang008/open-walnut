/**
 * A walk of a chat page (the two switches of Settings flipped, the page left and come back to, a
 * passage selected): at rest after every step the page holds few state updates React has not
 * rendered, and the chat shows what the switches say. In the engine of the project that runs it
 * (CI's: Chromium). What it holds and why: tests/e2e/browser/page-held-at-rest.ts. Its WebKit twin,
 * page-held-at-rest.webkit.spec.ts, runs in WebKit in every project.
 */
import { defineHeldAtRestWalk } from './page-held-at-rest'

defineHeldAtRestWalk({ steps: 30, seed: 20261222 })
