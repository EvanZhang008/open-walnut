/**
 * The seeded walk over full screen on the heavy Home, in the engine of the project that runs it (CI's:
 * Chromium). What it checks and why: tests/e2e/browser/fullscreen-reading-place-walk.ts. Its WebKit twin,
 * fullscreen-reading-place-walk.webkit.spec.ts, runs in WebKit in every project.
 */
import { defineReadingPlaceWalk } from './fullscreen-reading-place-walk'

defineReadingPlaceWalk()
