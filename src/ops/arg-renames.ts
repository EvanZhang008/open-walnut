/**
 * An op's own other names for its keys and the keys it retired (WalnutOp.renamedInput,
 * WalnutOp.retiredInput), applied to a call before validation (executor.ts parseOpArgs).
 * Pure, with no import: the host daemon bundles it to read a call the way the executor does
 * (close-call.ts), so the two never read one call two ways.
 */

/** What of an op this reads: its own other names and the keys it retired. */
export interface OwnNames {
  readonly retiredInput?: readonly string[]
  readonly renamedInput?: readonly { readonly from: string; readonly to: string; readonly max?: number }[]
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/**
 * `raw` with the op's own other names moved to their keys (renamedInput) and the fields it
 * retired dropped (retiredInput); copies only what it changes. `renamed` lists each move for the
 * answer's note.
 */
export function dropRetiredInput(op: OwnNames, raw: Record<string, unknown>): { input: Record<string, unknown>; renamed: [string, string][] } {
  let out = raw
  const renamed: [string, string][] = []
  const own = (o: Record<string, unknown>, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k)
  // Both names given with different values: the other name is kept, so the call is refused for it.
  const conflicting = new Set<string>()
  const carry = (o: Record<string, unknown>, from: string, to: string, max: number | undefined): { o: Record<string, unknown>; moved: boolean } => {
    if (!own(o, from)) return { o, moved: false }
    const value = o[from]
    // Another name for the key (no max): the value as it came, judged by the key's own schema.
    if (max === undefined) {
      const { [from]: _other, ...rest } = o
      if (!own(o, to)) return { o: { ...rest, [to]: value }, moved: true }
      if (JSON.stringify(o[to]) !== JSON.stringify(value)) { conflicting.add(from); return { o, moved: false } }
      return { o: rest, moved: false }
    }
    // A retired field's text an older caller still sends: kept under its new name, cut to fit.
    if (typeof value !== 'string' || !value.trim() || own(o, to)) return { o, moved: false }
    return { o: { ...o, [to]: Array.from(value.trim()).slice(0, max).join('') }, moved: true }
  }
  for (const r of op.renamedInput ?? []) {
    const cut = r.from.indexOf('[].')
    if (cut < 0) {
      const c = carry(out, r.from, r.to, r.max)
      out = c.o
      if (c.moved) renamed.push([r.from, r.to])
      continue
    }
    const list = r.from.slice(0, cut)
    const items = out[list]
    if (!Array.isArray(items)) continue
    const field = r.from.slice(cut + 3)
    const toField = r.to.slice(r.to.indexOf('[].') + 3)
    let moved = false
    out = { ...out, [list]: items.map((i) => {
      if (!isPlainObject(i)) return i
      const c = carry(i, field, toField, r.max)
      moved ||= c.moved
      return c.o
    }) }
    if (moved) renamed.push([r.from, r.to])
  }
  for (const path of op.retiredInput ?? []) {
    const cut = path.indexOf('[].')
    if (cut < 0) {
      if (!own(out, path) || conflicting.has(path)) continue
      if (out === raw) out = { ...raw }
      delete out[path]
      continue
    }
    const list = path.slice(0, cut)
    const field = path.slice(cut + 3)
    const items = out[list]
    if (!Array.isArray(items) || !items.some((i) => isPlainObject(i) && own(i, field))) continue
    if (out === raw) out = { ...raw }
    out[list] = items.map((i) => {
      if (!isPlainObject(i) || !own(i, field)) return i
      const { [field]: _retired, ...rest } = i
      return rest
    })
  }
  return { input: out, renamed }
}
