/**
 * The reader's place over a round of full screen on the heavy Home, in the engine of the project that
 * runs it (CI's: Chromium). What it checks and why: tests/e2e/browser/fullscreen-reading-place.ts.
 * Its WebKit twin, fullscreen-reading-place.webkit.spec.ts, runs in WebKit in every project.
 */
import { defineReadingPlaceTest } from './fullscreen-reading-place'

defineReadingPlaceTest()
