/**
 * The forced-layout guard of a task:updated push on Home, in the engine of the project that runs it
 * (CI's: Chromium; PW_WEBKIT=1 --project webkit for WebKit). What it counts and why:
 * tests/e2e/browser/home-task-push-reads.ts.
 */
import { defineTaskPushReadsTest } from './home-task-push-reads'

defineTaskPushReadsTest()
