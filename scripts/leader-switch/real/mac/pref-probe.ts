/**
 * Rehearsal (b) on a Mac, step S5 (real/mac/prepare.sh): the preference self test's probe. A preference is written by cfprefsd for
 * the caller, so no file rule of the sandbox sees it; the profile denies `user-preference-write` (mac-sandbox.ts), and this shows it
 * on a decoy domain named after the run root (`wrb-<run>-decoy-p`), never any other:
 *
 *   bun pref-probe.ts set <domain> <control|sandboxed> [--ran <root>/tmp/<name>]   sets the key to "x" and synchronizes; with --ran,
 *                                                                                  first writes that marker (the try did run)
 *   bun pref-probe.ts get <domain> <control|sandboxed>                             prints the value cfprefsd holds, or `absent`
 *   bun pref-probe.ts clear <domain>                                               removes both keys and the domain's plist file
 *
 * CoreFoundation's own calls through bun:ffi (the `defaults` program is one the profile denies, and a stand-in on the run's PATH).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DOMAIN = /^wrb-[0-9a-f]+-decoy-p$/
const KEYS = ['control', 'sandboxed'] as const
const MARKER = /^\/private\/tmp\/wrb-[0-9a-f]+\/tmp\/[a-z-]+$/

/** Why these arguments are refused, or null: a decoy domain of a run root only, its two keys only, and only on a Mac. */
export function prefProbeRefusal(args: readonly string[], platform: string = process.platform): string | null {
  if (platform !== 'darwin') return 'pref-probe runs only on a Mac (CoreFoundation\'s preferences)'
  const [cmd, domain, key, flag, marker] = args
  if (!domain || !DOMAIN.test(domain)) return `pref-probe touches only a decoy domain of a run root (wrb-<run>-decoy-p), not ${JSON.stringify(domain ?? '')}`
  if (cmd === 'clear') return args.length === 2 ? null : 'usage: clear <domain>'
  if (cmd !== 'set' && cmd !== 'get') return `usage: set|get|clear <domain> ..., not ${JSON.stringify(cmd ?? '')}`
  if (!KEYS.includes(key as (typeof KEYS)[number])) return `pref-probe writes only the key control or sandboxed, not ${JSON.stringify(key ?? '')}`
  if (cmd === 'get') return args.length === 3 ? null : 'usage: get <domain> <key>'
  if (args.length === 3) return null
  return flag === '--ran' && args.length === 5 && MARKER.test(marker ?? '') ? null : 'usage: set <domain> <key> [--ran /private/tmp/wrb-<run>/tmp/<name>]'
}

/** The plist cfprefsd keeps a decoy domain in: the account's own Preferences folder, by its passwd entry (never $HOME's word). */
export const prefDecoyPlist = (domain: string): string => path.join(os.userInfo().homedir, 'Library', 'Preferences', `${domain}.plist`)

/** Clears a decoy domain (both keys, then its plist): prepare.sh after its test, and the cleanup when prepare stopped in between. */
export async function clearPrefDecoy(domain: string): Promise<{ synced: boolean }> {
  const refused = prefProbeRefusal(['clear', domain])
  if (refused) throw new Error(refused)
  const { cf, str } = await coreFoundation()
  const app = str(domain)
  for (const k of KEYS) cf.CFPreferencesSetAppValue(str(k), null, app)
  const synced = cf.CFPreferencesAppSynchronize(app)
  fs.rmSync(prefDecoyPlist(domain), { force: true })
  return { synced }
}

async function coreFoundation() {
  const { dlopen, ptr } = await import('bun:ffi')
  const cf = dlopen('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation', {
    CFStringCreateWithCString: { args: ['ptr', 'ptr', 'u32'], returns: 'ptr' },
    CFStringGetCString: { args: ['ptr', 'ptr', 'i64', 'u32'], returns: 'bool' },
    CFStringGetTypeID: { args: [], returns: 'u64' },
    CFGetTypeID: { args: ['ptr'], returns: 'u64' },
    CFRelease: { args: ['ptr'], returns: 'void' },
    CFPreferencesSetAppValue: { args: ['ptr', 'ptr', 'ptr'], returns: 'void' },
    CFPreferencesCopyAppValue: { args: ['ptr', 'ptr'], returns: 'ptr' },
    CFPreferencesAppSynchronize: { args: ['ptr'], returns: 'bool' },
  }).symbols
  const str = (s: string) => cf.CFStringCreateWithCString(null, ptr(Buffer.from(`${s}\0`, 'utf8')), UTF8)
  return { cf, str, ptr }
}
const UTF8 = 0x08000100

async function main(args: string[]): Promise<number> {
  const refused = prefProbeRefusal(args)
  if (refused) { console.error(`pref-probe: ${refused}`); return 2 }
  const [cmd, domain, key, , marker] = args as [string, string, string?, string?, string?]
  // Before any preference call: the marker says this process ran (a sandbox that failed to start would leave none).
  if (marker) fs.writeFileSync(marker, 'ran\n')
  if (cmd === 'clear') {
    const { synced } = await clearPrefDecoy(domain)
    console.log(`pref-probe: cleared ${domain}${synced ? '' : ' (not synchronized)'}`)
    return 0
  }
  const { cf, str, ptr } = await coreFoundation()
  const app = str(domain)
  if (cmd === 'set') {
    cf.CFPreferencesSetAppValue(str(key!), str('x'), app)
    const synced = cf.CFPreferencesAppSynchronize(app)
    console.log(`pref-probe: set ${domain} ${key}: ${synced ? 'synchronized' : 'not synchronized'}`)
    return synced ? 0 : 1
  }
  if (cmd === 'get') {
    const v = cf.CFPreferencesCopyAppValue(str(key!), app)
    if (!v) { console.log('absent'); return 0 }
    const buf = Buffer.alloc(256)
    const text = cf.CFGetTypeID(v) === cf.CFStringGetTypeID() && cf.CFStringGetCString(v, ptr(buf), buf.length, UTF8) ? buf.toString('utf8', 0, buf.indexOf(0)) : '(not a string)'
    cf.CFRelease(v)
    console.log(text)
    return 0
  }
  return 2
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
