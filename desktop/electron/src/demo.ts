/** Open Demo and Reset Demo (sendToDemo in desktop/main.swift): the Walnut Demo app that comes with Walnut.app. */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { BACKGROUND, log } from './shell-state'

const run = promisify(execFile)
const DEMO_ID = 'com.local.walnut-demo'
const INSIDE = 'Contents/Helpers/Walnut Demo.app'

/** One that runs already comes first, so another copy cannot replace its open page. */
async function demoApp(ownApp: string): Promise<string | null> {
  try {
    const found = (await run('/usr/bin/lsappinfo', ['find', `bundleid=${DEMO_ID}`], { timeout: 3000 })).stdout.trim()
    const asn = /^(ASN:0x[0-9a-f]+-0x[0-9a-f]+)/i.exec(found)?.[1]
    const at = asn && /"LSBundlePath"="([^"]+)"/.exec((await run('/usr/bin/lsappinfo', ['info', '-only', 'bundlepath', asn], { timeout: 3000 })).stdout)?.[1]
    if (at && fs.existsSync(at)) return at
  } catch { /* none runs */ }
  return [path.join(ownApp, INSIDE), path.join(path.dirname(ownApp), 'Walnut Demo.app'), path.join('/Applications/Walnut.app', INSIDE)].find((p) => fs.existsSync(p)) ?? null
}

/** Null when it opened, else what to tell the person. */
export async function sendToDemo(what: 'open' | 'reset', ownApp: string): Promise<string | null> {
  const demo = await demoApp(ownApp)
  if (!demo) return 'Walnut Demo is missing from this Mac. Install Walnut again to get it. Your real Walnut is unchanged.'
  try {
    await run('/usr/bin/open', [...(BACKGROUND ? ['-g'] : []), '-a', demo, `walnut-demo://${what}`], { timeout: 20_000 })
    return null
  } catch (err) {
    log('demo_not_opened', { error: (err as Error).message })
    return (err as Error).message
  }
}
