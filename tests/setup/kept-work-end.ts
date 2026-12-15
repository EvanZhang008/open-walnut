/**
 * A test ends with nothing it set off and did not wait for still to come (src/lib/kept-work.ts):
 * every kind of kept work has what waits to start cancelled and what runs waited out, in any file,
 * however its server or runner was made.
 *
 * The class (2026-12-15): a turn's chat read (thread-answers.ts, 1.5 s after the result) armed by
 * the last turn of one test ran in the next and filed an answer that test checked was not filed
 * (reply-card-queued-questions-host.test.ts, red in 3 of 9 container batch runs at load 69 to 103);
 * a runner's drain after an ACP attach (claude-code-session.ts) opened sessions.sqlite while the
 * probe harness removed it (host-resume-acp-attach.test.ts, acp-attach-mount-runner.test.ts).
 *
 * It runs after the file's own afterEach hooks (vitest's default hook order "stack" runs this file's
 * hook, registered first, last). A teardown that removes a store first calls endKeptWork itself
 * (tests/helpers/background-work.ts). A test that needs such work waits for it itself.
 *
 * kept-work.ts imports nothing, so loading it here loads nothing of the app.
 */
import { afterEach } from 'vitest'
import { endKeptWork } from '../helpers/end-kept-work.js'

afterEach(async () => { await endKeptWork() })
