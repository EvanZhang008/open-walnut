/**
 * Whether this process is a Walnut server (server.ts startServer), asked by every copy of a store's module in it.
 * A plugin's bundle holds copies of the core modules it imports (integration-loader.ts), each with a state of its own,
 * and nobody puts those in server mode: on 2026-12-28 and 12-29 a plugin's copy of the task store scanned every task
 * row at its open and read them all on the server's loop, up to 0.8 s at a time. The mark is the process's, so such a
 * copy reads off the loop as the server's own does.
 */
const MARK = Symbol.for('open-walnut.serverProcess')
const marks = globalThis as { [MARK]?: true }

/** A server's start says so (the stores' enter...ServerMode). */
export function markServerProcess(): void { marks[MARK] = true }

/** A server started in this process, whichever copy of a module asks. */
export function inServerProcess(): boolean { return marks[MARK] === true }

/** Tests: the process is no server again. */
export function _resetServerProcessForTesting(): void { delete marks[MARK] }
