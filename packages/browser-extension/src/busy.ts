/**
 * The one way a key of the extension shows that it waits for its own answer (the off key standard:
 * busy is not off). The key that started the work, and only that key, keeps its rest look, says in
 * its words what it does ("Filling..."), carries `aria-busy`, and gives its accessible name the same
 * words (a name that stays "Fill" while the key reads "Filling..." says nothing true). A second press
 * while it waits does nothing. It is put back as it was when the work ends, answered or failed.
 * `tests/web/ui-busy-handlers.test.ts` fails a click handler of the extension that waits without it.
 */

interface Rest { nodes: Node[]; name: string | null }
const rest = new WeakMap<HTMLElement, Rest>()

/** Busy on or off. `words` is the key's visible word while it waits, `name` its accessible name (when it had its own). */
export function setBusy(key: HTMLElement, on: boolean, words?: string, name?: string): void {
  const button = key as HTMLButtonElement
  if (on) {
    if (!rest.has(key)) rest.set(key, { nodes: Array.from(key.childNodes), name: key.getAttribute('aria-label') })
    button.disabled = true
    key.setAttribute('aria-busy', 'true')
    if (words !== undefined) key.textContent = words
    if (name !== undefined) key.setAttribute('aria-label', name)
    else if (words !== undefined && rest.get(key)!.name !== null) key.setAttribute('aria-label', words)
    return
  }
  const was = rest.get(key)
  rest.delete(key)
  button.disabled = false
  key.removeAttribute('aria-busy')
  if (!was) return
  key.replaceChildren(...was.nodes)
  if (was.name === null) key.removeAttribute('aria-label')
  else key.setAttribute('aria-label', was.name)
}

/**
 * Runs `work` with `key` busy. The work starts in the same turn as the press (Chrome's permission
 * request needs the click's own turn). Returns what the work returns, or undefined when the key was
 * already busy (the press did nothing); a failure of the work is thrown after the key is put back.
 */
export async function whileBusy<T>(key: HTMLElement, words: string, work: () => Promise<T>, name?: string): Promise<T | undefined> {
  if (key.getAttribute('aria-busy') === 'true') return undefined
  setBusy(key, true, words, name)
  try { return await work() } finally { setBusy(key, false) }
}
