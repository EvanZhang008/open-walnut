/**
 * The words a host replica and its console use for the leader. They were written for a Mac that
 * leads ("Needs your Mac", "Syncs when your Mac is back"); a leader switch can move the leader to
 * a Linux box (docs/reference/leader-switch.md), and then those words are wrong. The leader says
 * which machine it runs on in its config copy (`leader_machine`, replication/config-allowlist.ts),
 * only when that is not a Mac, so a Mac that leads and an older replica see nothing new. Where it
 * is not a Mac, the same sentences say "Walnut's leader".
 *
 * One rewrite for the server's answers (replication/needs-leader.ts leaderWords, at the replica's
 * exits) and the console's own lines (web/src/api/leader-presence.ts). Pure: the browser imports it.
 */

/** Whether a leader whose copy says `m` runs on a Mac: anything but a named other platform is a Mac. */
export function leaderOnMacOf(m: unknown): boolean {
  const platform = m && typeof m === 'object' ? (m as { platform?: unknown }).platform : undefined
  return typeof platform !== 'string' || !platform || platform === 'darwin'
}

// "your Mac", "Your Mac", "the Mac", "The Mac", and their possessive ("your Mac's" reads "the
// leader's"); never a product name ("the Mac app", "the Mac App Store", "the Mac mini").
const MAC_WORDS = /\b(your|Your|the|The) Mac('s)?\b(?! (?:app|App|mini|Mini|Store|store)\b)/g

/**
 * `text` with its Mac words for a leader that is not a Mac (`onMac` false); as it is otherwise.
 * A sentence that quotes a name the person gave (a routine called "Back up the Mac") is rewritten
 * whole too: rare, and only where the leader is not a Mac.
 */
export function leaderWordsFor(text: string, onMac: boolean): string {
  if (onMac || !text.includes('Mac')) return text
  return text.replace(MAC_WORDS, (_whole, w: string, possessive?: string) => {
    if (possessive) return w === 'Your' || w === 'The' ? 'The leader\'s' : 'the leader\'s'
    return w === 'the' ? 'the leader' : w === 'The' ? 'The leader' : 'Walnut\'s leader'
  })
}

/** The fields of an answer body that hold Walnut's own words (never a task's or a note's text). */
const ERROR_FIELDS = ['error', 'message', 'hint'] as const

/**
 * An answer body with its Walnut words rewritten (`onMac` false), the same object when nothing
 * changed. Error answers (status 400 and up): `error` (a string, or an object's message and hint),
 * `message`, `hint`. Any answer: `partial.message` and `visibility_note`, the notes a read that
 * left something out carries. Nothing else: a 200's fields are the user's data.
 */
export function leaderWordsInBody<T>(status: number, body: T, onMac: boolean): T {
  if (onMac || !body || typeof body !== 'object' || Array.isArray(body)) return body
  const b = body as Record<string, unknown>
  let out: Record<string, unknown> | null = null
  const set = (key: string, value: unknown) => { out ??= { ...b }; out[key] = value }
  const words = (v: unknown) => (typeof v === 'string' ? leaderWordsFor(v, false) : v)
  if (status >= 400) {
    for (const key of ERROR_FIELDS) {
      const v = b[key]
      if (typeof v === 'string') { const w = leaderWordsFor(v, false); if (w !== v) set(key, w) }
      else if (key === 'error' && v && typeof v === 'object' && !Array.isArray(v)) {
        const e = v as Record<string, unknown>
        const message = words(e.message)
        const hint = words(e.hint)
        if (message !== e.message || hint !== e.hint) set('error', { ...e, ...(message !== e.message ? { message } : {}), ...(hint !== e.hint ? { hint } : {}) })
      }
    }
  }
  const partial = b.partial
  if (partial && typeof partial === 'object' && !Array.isArray(partial)) {
    const p = partial as Record<string, unknown>
    const message = words(p.message)
    if (message !== p.message) set('partial', { ...p, message })
  }
  const note = words(b.visibility_note)
  if (note !== b.visibility_note) set('visibility_note', note)
  return (out ?? body) as T
}
