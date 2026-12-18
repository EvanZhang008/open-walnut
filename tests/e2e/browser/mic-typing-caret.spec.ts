/**
 * A take that ends without words leaves the box being typed in its caret, in Chromium.
 * Scenarios and why: mic-typing-caret-helpers.ts.
 *
 * A guard against a regression only: on the code before the fix every scenario passed in
 * Chromium, which keeps a text box's caret apart from the page's selection. The engine the words
 * were lost in is WebKit, and its files (mic-typing-caret-refused.webkit.spec.ts and
 * mic-typing-caret.webkit.spec.ts) are the ones that fail on that code.
 */
import { registerRecordedTakeScenarios, registerRefusedTakeScenarios } from './mic-typing-caret-helpers'

registerRefusedTakeScenarios()
registerRecordedTakeScenarios()
