/**
 * A second that turns while Home > Org renders costs the switch nothing, on the heavy page with its
 * chats working, in the engine of the project that runs it (CI's: Chromium). What it holds and why:
 * tests/e2e/browser/page-switch-working-draws.ts. Its WebKit twin,
 * page-switch-working-draws.webkit.spec.ts, runs in WebKit in every project.
 */
import { defineSwitchWorkingDrawsTest } from './page-switch-working-draws'

defineSwitchWorkingDrawsTest({ times: true })
