/**
 * What the files of a plugin's bundle import, and the bundle's gate file
 * (src/core/plugins/plugin-bundle-gate.ts): the text Bun writes read for its static imports,
 * its dynamic imports sent through the gate, the order the packages behind a file come in,
 * and the graph the gate holds. When the packages are evaluated: plugin-bundle-warm.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { bundleFileImports, bundleWarmUp, gateDynamicImports, packagesBehind, type BundleGraph } from '../../src/core/plugins/plugin-bundle-gate.js'


describe('bundleFileImports', () => {
  it('reads the static imports Bun writes, packages and files of the bundle, and only those', () => {
    const code = [
      '// @bun',
      'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);',
      'import"./plug-p1-x-96xfhyce.mjs";',
      'import {',
      '  shared2,',
      '  deep',
      '} from "./plug-p1-x-ch21qnb4.mjs";',
      '',
      '// src/a.ts',
      'import"side-effect-pkg";',
      'import express from "express";',
      'import {',
      '  load,',
      '  dump as dumpYaml',
      '} from "js-yaml";',
      'import * as zod from "zod";',
      'import sub from "@scope/pkg/sub/path.js";',
      'import fs from "fs";',
      'import express2 from "express";',
      'import "spaced-effect-pkg";',
      'import"both-ways";',
      'import { one } from "both-ways";',
      'var later = () => import("./plug-p1-x-fm34ve7m.mjs");',
      'var lib = __require("required-pkg");',
      'var dyn = await import("dynamic-pkg");',
      'const s = `',
      'import nope from "not-at-line-start-of-code"`;',
      '  import indented from "indented";',
      'var url = import.meta.url;',
      'export {',
      '  later',
      '};',
    ].join('\n')
    expect(bundleFileImports(code)).toEqual({
      packages: ['side-effect-pkg', 'express', 'js-yaml', 'zod', '@scope/pkg/sub/path.js', 'spaced-effect-pkg', 'both-ways'],
      // Imported for what evaluating them does, with or without a space: no statement takes a binding.
      effectOnly: ['side-effect-pkg', 'spaced-effect-pkg'],
      files: ['plug-p1-x-96xfhyce.mjs', 'plug-p1-x-ch21qnb4.mjs'],
    })
    expect(bundleFileImports('import"first-line-pkg";\nvar x = 1;\n')).toEqual({ packages: ['first-line-pkg'], effectOnly: ['first-line-pkg'], files: [] })
    expect(bundleFileImports('import "@scope/side-effect";\nimport x from "bound";\n')).toEqual({ packages: ['@scope/side-effect', 'bound'], effectOnly: ['@scope/side-effect'], files: [] })
    expect(bundleFileImports('var x = 1;\n')).toEqual({ packages: [], effectOnly: [], files: [] })
  })
})

describe('gateDynamicImports', () => {
  const stem = 'plug-p1-1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed'
  const gated = (key: string) => `import("./${stem}-warm.mjs").then((g) => g.before("${key}")).catch(() => {}).then(() => import("./${stem}-${key}.mjs"))`

  it('sends every dynamic import of a file of the bundle through the gate, wherever it stands', () => {
    const code = [
      `const b = await import("./${stem}-ch21qnb4.mjs");`,
      `const [c, d] = await Promise.all([import("./${stem}-fm34ve7m.mjs"), import("./${stem}-1cmy2gyb.mjs")]);`,
      `var lazy = () => import("./${stem}-ch21qnb4.mjs").then((m) => m.b);`,
    ].join('\n')
    expect(gateDynamicImports(code, stem)).toEqual({
      code: [
        `const b = await ${gated('ch21qnb4')};`,
        `const [c, d] = await Promise.all([${gated('fm34ve7m')}, ${gated('1cmy2gyb')}]);`,
        `var lazy = () => ${gated('ch21qnb4')}.then((m) => m.b);`,
      ].join('\n'),
      sites: 4,
      mentions: 4,
    })
  })

  it('leaves everything else as it was', () => {
    const code = [
      `import"./${stem}-96xfhyce.mjs";`,
      `import { a } from "./${stem}-96xfhyce.mjs";`,
      'var pkg = await import("express");',
      'var other = import("./other-p1-1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed-ch21qnb4.mjs");',
      `var own = import("./${stem}.mjs");`,
      `var gate = import("./${stem}-warm.mjs");`,
      `var method = loader.import("./${stem}-ch21qnb4.mjs");`,
      `var text = 'import("./${stem}-not a chunk")';`,
      // Forms it does not gate: each stays a mention, which the bundle counts as unread.
      `var asset = import("./${stem}-ch21qnb4.mjs", { with: { type: "json" } });`,
      `var single = import('./${stem}-ch21qnb4.mjs');`,
      `var cut = import("./${stem}-`,
    ].join('\n')
    expect(gateDynamicImports(code, stem)).toEqual({ code, sites: 0, mentions: 8 })
  })

  it('reads a name where it stands: a form it does not gate costs no search of the rest of the file', () => {
    // 2,000 imports with attributes, then one it gates: each looked at once (a search from each for
    // the next `.mjs")` anywhere would read the file 2,000 times over).
    const odd = `import("./${stem}-ch21qnb4.mjs", { with: { type: "json" } });\n`.repeat(2_000)
    const found = gateDynamicImports(`${odd}${'x'.repeat(2_000_000)}\nimport("./${stem}-fm34ve7m.mjs")`, stem)
    expect([found.sites, found.mentions]).toEqual([1, 2_001])
    expect(found.code.endsWith(gated('fm34ve7m'))).toBe(true)
  })
})

describe('packagesBehind', () => {
  // 0 (the entry) -> 1 -> 3, 0 -> 2 -> 3; 4 -> 5 -> 4 (a circle) -> 3; 6 imports nothing.
  const graph: BundleGraph = {
    names: ['a', 'b', 'c', 'd', 'e', 'f'],
    keys: ['', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6'],
    uses: [[0], [1], [2, 1], [3], [4], [5, 0], []],
    imports: [[1, 2], [3], [3], [], [5, 3], [4], []],
    unread: 0,
    effectOnly: [],
  }
  const names = (from: number, cleared?: Uint8Array) => packagesBehind(graph, from, cleared).packages.map((n) => graph.names[n])

  it('answers what a file\'s static graph reaches, imported files first, each package once', () => {
    expect(names(0)).toEqual(['d', 'b', 'c', 'a'])
    expect(names(3)).toEqual(['d'])
    expect(names(6)).toEqual([])
    expect(packagesBehind(graph, 0).files).toEqual([3, 1, 2, 0])
  })

  it('walks files that import each other in a circle once', () => {
    expect(names(4)).toEqual(['f', 'a', 'd', 'e'])
    expect(names(5)).toEqual(['d', 'e', 'f', 'a'])
  })

  it('does not enter a file whose packages were all evaluated', () => {
    const cleared = new Uint8Array(graph.keys.length)
    for (const file of packagesBehind(graph, 1).files) cleared[file] = 1
    expect(names(0, cleared)).toEqual(['c', 'b', 'a'])
    expect(names(1, cleared)).toEqual([])
    expect(packagesBehind(graph, 99).packages).toEqual([])
  })
})

describe('bundleWarmUp: the graph the gate holds', () => {
  let dir: string
  beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'plugin-bundle-gate-')) })
  afterEach(async () => { await fsp.rm(dir, { recursive: true, force: true }) })

  it('holds each file\'s packages and files in order, and the packages some file imports only for its effect', async () => {
    const stem = 'plug-p1-1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed'
    const file = (key: string) => path.join(dir, key ? `${stem}-${key}.mjs` : `${stem}.mjs`)
    const warmUp = bundleWarmUp(file(''))
    const texts: { [key: string]: string } = {
      '': `import"pkg-effect-entry";\nimport a from "pkg-a";\nexport const x = () => import("./${stem}-chunkx01.mjs");\n`,
      chunkx01: `import"./${stem}-shared01.mjs";\nimport"pkg-effect";\nimport"pkg-both";\nimport a from "pkg-a";\n`,
      // The same package with a binding: in this file it is no import for its effect.
      shared01: 'import both from "pkg-both";\nimport b from "pkg-b";\nexport { both, b };\n',
    }
    const written = Object.fromEntries(Object.entries(texts).map(([key, code]) => [key, warmUp.transform(code, file(key))]))
    const gate = (await warmUp.finish())!

    expect(path.basename(gate)).toBe(`${stem}-warm.mjs`)
    const { graph } = await import(gate) as { graph: BundleGraph }
    expect(graph.names).toEqual(['pkg-effect-entry', 'pkg-a', 'pkg-effect', 'pkg-both', 'pkg-b'])
    expect(graph.keys).toEqual(['', 'chunkx01', 'shared01'])
    expect(graph.uses).toEqual([[0, 1], [2, 3, 1], [3, 4]])
    expect(graph.imports).toEqual([[], [2], []])
    expect(graph.unread).toBe(0)
    // One file's import for its effect is enough: what evaluating it does may be what another package needs.
    expect(graph.effectOnly.map((n) => graph.names[n])).toEqual(['pkg-effect-entry', 'pkg-effect', 'pkg-both'])
    // The entry's dynamic import asks the gate; a file that has none is written as it was.
    expect(written['']).toContain(`import("./${stem}-warm.mjs").then((g) => g.before("chunkx01"))`)
    expect(written.shared01).toBe(texts.shared01)
  })
})
