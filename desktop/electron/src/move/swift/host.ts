/**
 * What the Swift app gives the move besides its rules (desktop/WordsBack.swift): files, a hash, and one web
 * view. This code runs there in a bare JavaScript context, with no page, no Node and no timers. Each
 * call answers with its value or its error, so an error keeps its code on the way.
 */
export interface FileFacts { size: number; mtimeMs: number }
type Answer<T> = { value: T } | { error: string; code?: string }
export interface Native {
  read(path: string, latin1: boolean): Answer<string>
  /** On the disk when it returns, readable by this person only. */
  write(path: string, text: string, append: boolean): Answer<null>
  rename(from: string, to: string): Answer<null>
  remove(path: string): Answer<null>
  makeFolder(path: string): Answer<null>
  list(path: string): Answer<string[]>
  facts(path: string): Answer<FileFacts>
  sha256(text: string): string
  uuid(): string
  /** An empty page at this address, with page.ts in it. */
  open(origin: string, done: (error: string | null) => void): void
  /** JSON of what the script comes to. */
  call(script: string, done: (error: string | null, json: string | null) => void): void
  close(): void
  log(event: string, json: string): void
  /** Where things stand (app.ts), after each thing the app asked for. */
  said(json: string): void
}
export const native = (): Native => (globalThis as unknown as { walnutHost: Native }).walnutHost

export function valueOf<T>(answer: Answer<T>): T {
  if ('value' in answer) return answer.value
  throw Object.assign(new Error(answer.error), { code: answer.code })
}
