/**
 * A press in a task's Threads pane draws no message of the long chat beside it, on the heavy page
 * (threads-pane-press-page.ts, which says what is counted and why). The WebKit twin is
 * threads-pane-press-draws.webkit.spec.ts; the count on a DOM without layout is
 * tests/web/threads-pane-press-draws.test.ts.
 */
import { definePanePressDraws } from './threads-pane-press-page'

definePanePressDraws()
