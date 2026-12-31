/**
 * A cluster taken out of the settings still holds pods that cost money (src/core/pods/kept-backends.ts), so
 * what looks after pods finds a pod's cluster through podsConfig. This fails for new code that reads
 * the settings themselves: what it does there would stop for such a cluster.
 * What the passes then do: manager.test.ts, test-pods.test.ts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(__dirname, '../../../src/core/pods')
/** Reads of the settings themselves, and why a cluster taken out does not matter to them. */
const MAY: Record<string, [number, string]> = {
  'kept-backends.ts': [2, 'it adds the kept ones'],
  'checks.ts': [1, 'the host rows, and the one machine the checks of every cluster run on'],
  'host.ts': [1, 'only the host rows'],
  'saved.ts': [1, 'only the host rows'],
  'manager.ts': [1, 'a pod is opened again only while a cluster is set up'],
  'start.ts': [3, 'the repositories, and where a new pod may open'],
  'test-pods.ts': [2, 'a new test pod opens only where the settings say'],
}

describe('the clusters pods are looked after in', () => {
  it('are read through podsConfig', () => {
    const reads = Object.fromEntries(fs.readdirSync(DIR).filter((f) => f.endsWith('.ts')).flatMap((f) => {
      const n = (fs.readFileSync(path.join(DIR, f), 'utf8').match(/\bgetConfig\((?:\{ view: true \})?\)/g) ?? []).length
      return n ? [[f, n]] : []
    }))
    expect(reads, 'a new getConfig() under src/core/pods: use podsConfig() from kept-backends.ts, or say here why not').toEqual(Object.fromEntries(Object.entries(MAY).map(([f, [n]]) => [f, n])))
  })
})
