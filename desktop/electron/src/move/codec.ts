/**
 * A stored value as JSON and back, exactly: what IndexedDB can hold that JSON cannot (files, bytes,
 * dates, maps) gets a tag. The same code runs in the old app's WebKit, which writes the export, and
 * in Chromium, which reads it and compares what it wrote. A kind it does not know throws, so
 * nothing is moved half.
 */
export type Encoded = string | number | boolean | null | [string, ...unknown[]]

const VIEWS = { Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array, DataView } as const

function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const s = atob(text)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

export async function encode(value: unknown, above: unknown[] = []): Promise<Encoded> {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (value === undefined) return ['undefined']
  if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0) ? value : ['number', Object.is(value, -0) ? '-0' : String(value)]
  if (typeof value === 'bigint') return ['bigint', String(value)]
  if (typeof value !== 'object') throw new Error(`cannot move a ${typeof value}`)
  if (above.includes(value)) throw new Error('cannot move a value that holds itself')
  const inside = [...above, value]
  const each = async (list: unknown[]): Promise<Encoded[]> => {
    const out: Encoded[] = []
    for (const v of list) out.push(await encode(v, inside))
    return out
  }
  // Node calls a File a Blob by its tag.
  const kind = value instanceof File ? 'File' : Object.prototype.toString.call(value).slice(8, -1)
  switch (kind) {
    case 'Array': return ['array', await each(Array.from(value as unknown[]))]
    case 'Object': return ['object', await Promise.all(Object.keys(value).map(async (k) => [k, await encode((value as Record<string, unknown>)[k], inside)]))]
    case 'Date': return ['date', Number.isNaN((value as Date).getTime()) ? null : (value as Date).getTime()]
    case 'RegExp': return ['regexp', (value as RegExp).source, (value as RegExp).flags]
    case 'Map': return ['map', await each([...(value as Map<unknown, unknown>)].flat())]
    case 'Set': return ['set', await each([...(value as Set<unknown>)])]
    case 'ArrayBuffer': return ['bytes', toBase64(new Uint8Array(value as ArrayBuffer))]
    case 'File': case 'Blob': {
      const b = value as File
      const data = toBase64(new Uint8Array(await b.arrayBuffer()))
      return kind === 'File' ? ['file', b.name, b.type, b.lastModified, data] : ['blob', b.type, data]
    }
  }
  if (kind in VIEWS) {
    const v = value as ArrayBufferView
    return ['view', kind, toBase64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength))]
  }
  throw new Error(`cannot move a ${kind}`)
}

export function decode(e: Encoded): unknown {
  if (!Array.isArray(e)) return e
  const [kind, a, b, c, d] = e as [string, never, never, never, never]
  const list = (): unknown[] => (a as Encoded[]).map(decode)
  switch (kind) {
    case 'undefined': return undefined
    case 'number': return Number(a)
    case 'bigint': return BigInt(a)
    case 'array': return list()
    case 'object': {
      const out: Record<string, unknown> = {}
      // Defined, not assigned: a field named __proto__ stays a field.
      for (const [k, v] of a as Array<[string, Encoded]>) Object.defineProperty(out, k, { value: decode(v), enumerable: true, configurable: true, writable: true })
      return out
    }
    case 'date': return new Date(a ?? NaN)
    case 'regexp': return new RegExp(a, b)
    case 'map': { const flat = list(); return new Map(flat.flatMap((k, i) => i % 2 ? [] : [[k, flat[i + 1]] as [unknown, unknown]])) }
    case 'set': return new Set(list())
    case 'bytes': return fromBase64(a).buffer
    case 'blob': return new Blob([fromBase64(b)], { type: a })
    case 'file': return new File([fromBase64(d)], a, { type: b, lastModified: c })
    case 'view': return new (VIEWS[a as keyof typeof VIEWS] as new (b: ArrayBuffer) => unknown)(fromBase64(b).buffer)
  }
  throw new Error(`unknown kind ${String(kind)}`)
}

/** JSON in ASCII only: half of a surrogate pair, which a page may hold, survives every program between. */
export const line = (value: unknown): string => JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
