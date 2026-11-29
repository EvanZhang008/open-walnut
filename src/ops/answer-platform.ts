/**
 * The platform of the server that answers an op call, for the words an op writes about that
 * server's own machine ("this Mac", "this computer": core/own-machine.ts).
 *
 * An op's answer is shaped where the op runs: in the CLI or MCP server of the caller, often on
 * another machine than the server. That process's own platform says nothing about the server's,
 * so the executor opens a scope per op call (withAnswerPlatform) and notes the platform each
 * answer names (x-walnut-platform; a Mac when it names none, as every older server is). Outside an
 * op call (the server's own code, a test) it is this process's.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { ownPlatform, SERVER_PLATFORM_HEADER } from '../core/own-machine.js'

interface Box { platform?: string; parent?: Box }
const scope = new AsyncLocalStorage<Box>()

/** Run one op call with a scope of its own (a nested call gets its own, under its caller's). */
export function withAnswerPlatform<T>(run: () => T): T {
  return scope.run({ parent: scope.getStore() }, run)
}

/**
 * Note the platform an answer of this op call names: for this call and every call it runs inside,
 * so an op that reaches the server only through the ops it calls words it the same way (the
 * executor's keepScope carries an answer's notKept up the same chain).
 */
export function noteAnswerPlatform(headers: { get(name: string): string | null }): void {
  const platform = headers.get(SERVER_PLATFORM_HEADER)?.trim() || 'darwin'
  for (let box = scope.getStore(); box; box = box.parent) box.platform = platform
}

/**
 * The answering server's platform inside an op call: the nearest answer of this call or one it runs
 * inside (a Mac before any); this process's outside one.
 */
export function answerPlatform(): string {
  const box = scope.getStore()
  if (!box) return ownPlatform()
  for (let b: Box | undefined = box; b; b = b.parent) if (b.platform) return b.platform
  return 'darwin'
}
