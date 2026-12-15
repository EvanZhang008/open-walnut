// One source module that loads target.ts lazily, as src/ modules load their dependencies,
// for tests/setup/concurrent-mock-import.test.ts.

/** `count` imports of target.ts started in the same tick; each one's `kind`. */
export async function loadTogether(count: number): Promise<string[]> {
  const loads: Promise<{ kind: string }>[] = []
  for (let i = 0; i < count; i++) loads.push(import('./target.js'))
  return (await Promise.all(loads)).map((mod) => mod.kind)
}

/** Two imports of target.ts, the second started `gapMs` after the first; each one's `kind`. */
export async function loadApart(gapMs: number): Promise<string[]> {
  const first = import('./target.js')
  await new Promise((resolve) => setTimeout(resolve, gapMs))
  const second = import('./target.js')
  return (await Promise.all([first, second])).map((mod) => mod.kind)
}
