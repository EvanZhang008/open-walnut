import { describe, it, expect } from 'vitest'
import { compileExtracted, missingNames, offPath } from './extracted-free-names'

describe('compileExtracted runs extracted source only with every name it reads handed in', () => {
  const SOURCE = 'function stop(fail) { if (fail) return standbyWatch.stop(); return done(); }\nreturn stop;'

  it('fails by name before it runs, the name read on a branch the run never takes included', () => {
    expect(() => compileExtracted(SOURCE, { done: () => 0 })).toThrow(/standbyWatch/)
  })

  it('runs the source with its environment once every name is there', () => {
    const stop = compileExtracted<(fail: boolean) => number>(SOURCE, { done: () => 7, standbyWatch: { stop: () => 1 } })
    expect(stop(false)).toBe(7)
    expect(stop(true)).toBe(1)
  })

  it('checks only the part named, with the names the rest declares', () => {
    const source = 'function drive() { return route() }\nfunction route() { return everyHandler }\nreturn drive;'
    expect(missingNames(source, [])).toEqual(['everyHandler'])
    const drive = compileExtracted<() => unknown>(source, {}, { text: 'function drive() { return route() }', declared: ['route'] })
    expect(() => drive()).toThrow(ReferenceError)
  })
})

describe('offPath', () => {
  it('throws by name when reached, and lists the reach even where the code swallows it', () => {
    const off = offPath(['hostBatch', 'wsId'])
    const run = compileExtracted<() => string>('return () => { try { hostBatch.mark() } catch {} try { wsId(1) } catch {} return "ran" }', off.env)
    expect(run()).toBe('ran')
    expect(off.reached).toEqual(['hostBatch.mark', 'wsId'])
    expect(() => (off.env.wsId as () => void)()).toThrow("wsId: not on this run's path")
  })
})
