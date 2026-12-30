// Makes the one script the Swift app takes the Electron app's words in with (WordsBack.swift):
//   bun desktop/build-words-back.mjs <file to write>
// The rules are desktop/electron/src/move, the ones of the move the other way: the steps, which run in the
// app itself, and the page's half as text (`walnutPage`), which runs in a web view. Needs only bun.
import fs from 'node:fs'
import path from 'node:path'

const MOVE = path.join(import.meta.dirname, 'electron/src/move')
const out = process.argv[2]
if (!out) throw new Error('usage: bun desktop/build-words-back.mjs <file to write>')

async function bundle(entry, plugins = []) {
  const made = await Bun.build({ entrypoints: [path.join(MOVE, entry)], target: 'browser', format: 'iife', plugins })
  if (!made.success) throw new AggregateError(made.logs, `${entry} was not built`)
  return made.outputs[0].text()
}

/** No Node there: what the move asks of it, the app has (src/move/swift/host.ts). */
const node = {
  name: 'the app instead of Node',
  setup(build) {
    build.onResolve({ filter: /^node:/ }, ({ path: name }) => {
      const file = path.join(MOVE, 'swift', `${name.slice('node:'.length)}.ts`)
      if (!fs.existsSync(file)) throw new Error(`the Swift app has no ${name}: add ${file}`)
      return { path: file }
    })
  },
}
const page = await bundle('page.ts')
const steps = await bundle('swift/app.ts', [node])
fs.writeFileSync(out, `globalThis.walnutPage = ${JSON.stringify(page)};\n${steps}`)
console.log(`${out}: ${fs.statSync(out).size} bytes`)
