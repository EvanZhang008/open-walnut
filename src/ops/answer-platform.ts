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

const scope = new AsyncLocalStorage<{ platform?: string }>()

/** Run one op call with a scope of its own (a nested call gets its own). */
export function withAnswerPlatform<T>(run: () => T): T {
  return scope.run({}, run)
}

/** Note the platform an answer of this op call names. */
export function noteAnswerPlatform(headers: { get(name: string): string | null }): void {
  const box = scope.getStore()
  if (box) box.platform = headers.get(SERVER_PLATFORM_HEADER)?.trim() || 'darwin'
}

/** The answering server's platform inside an op call (a Mac before any answer), this process's outside one. */
export function answerPlatform(): string {
  const box = scope.getStore()
  return box ? box.platform ?? 'darwin' : ownPlatform()
}
