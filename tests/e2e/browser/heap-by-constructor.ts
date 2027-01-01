/**
 * What grew on a Chromium page's JS heap between two snapshots, by constructor (CDP heap snapshots),
 * so a memory spec's failure names its cause: page-memory-soak.spec.ts (PW_SOAK_HEAP_DIFF=1) and
 * hidden-page-work.spec.ts (PW_HIDDEN_HEAP_DIFF=1). A snapshot of these pages is over 100 MB of JSON.
 */
import fs from 'node:fs/promises'
import type { CDPSession } from '@playwright/test'

export async function heapByConstructor(cdp: CDPSession, keepAs?: string): Promise<Map<string, { count: number; size: number }>> {
  const chunks: string[] = []
  const onChunk = (e: { chunk: string }) => { chunks.push(e.chunk) }
  cdp.on('HeapProfiler.addHeapSnapshotChunk', onChunk)
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
  cdp.off('HeapProfiler.addHeapSnapshotChunk', onChunk)
  // The raw snapshot, for a reading offline (who holds what grew).
  if (keepAs) await fs.writeFile(keepAs, chunks.join(''))
  const snap = JSON.parse(chunks.join('')) as {
    snapshot: { meta: { node_fields: string[]; node_types: [string[]] } }; nodes: number[]; strings: string[]
  }
  const fields = snap.snapshot.meta.node_fields
  const stride = fields.length
  const [typeAt, nameAt, sizeAt] = [fields.indexOf('type'), fields.indexOf('name'), fields.indexOf('self_size')]
  const types = snap.snapshot.meta.node_types[0]
  const out = new Map<string, { count: number; size: number }>()
  for (let i = 0; i < snap.nodes.length; i += stride) {
    const type = types[snap.nodes[i + typeAt]!]!
    const key = type === 'object' || type === 'closure' ? `${type}:${snap.strings[snap.nodes[i + nameAt]!]}` : type
    const row = out.get(key) ?? { count: 0, size: 0 }
    row.count += 1
    row.size += snap.nodes[i + sizeAt]!
    out.set(key, row)
  }
  return out
}

export function heapGrowth(before: Map<string, { count: number; size: number }>, after: Map<string, { count: number; size: number }>): string {
  return [...after.entries()]
    .map(([key, row]) => ({ key, size: row.size - (before.get(key)?.size ?? 0), count: row.count - (before.get(key)?.count ?? 0) }))
    .sort((a, b) => b.size - a.size)
    .slice(0, 20)
    .map((r) => `${r.key} ${(r.size / 1024).toFixed(0)} KB (+${r.count})`)
    .join('\n')
}
