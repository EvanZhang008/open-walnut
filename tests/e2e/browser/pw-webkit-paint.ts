/**
 * Linux WebKit paints on the CPU in every test run (2026-11-09).
 *
 * Playwright's Linux WebKit (WPE headless, GTK headed) paints with Skia on GL by default. A machine with no GPU
 * gives it Mesa's software GL, and the GL painting threads (`SkiaGPUWorker`) then crash the
 * page process at random: the shared Linux test host logged 27 of their faults in one day
 * (2026-11-08), seven inside Mesa's swrast_dri.so, and each one fails whatever spec is
 * running with "Target crashed" or "Target page, context or browser has been closed", on any
 * pane. Skia's CPU painting runs none of those threads. macOS WebKit paints with Core
 * Graphics and reads no such variable, so this is Linux only, and an explicit value in the
 * environment wins.
 *
 * The browser inherits the environment of the worker that launches it, and every worker loads
 * its config, so every Playwright config imports this file (tests/setup/webkit-paint.test.ts).
 *
 * Mesa's shader cache is kept per processor (2027-01-01). What its software GL draws with, it compiles
 * for the processor it runs on and keeps under the home directory. A home that moves to a machine with
 * another processor (a test pod's disk) hands it code with instructions that one does not know: the page
 * process dies with SIGILL as it opens, and Playwright waits for the page until the test's time is over
 * ("browser.newContext: Test ended"). Measured: the page hung on 5 of 8 such
 * machines, on none of them with an empty cache.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const WEBKIT_LINUX_PAINT_ENV: Readonly<Record<string, string>> = { WEBKIT_SKIA_ENABLE_CPU_RENDERING: '1' }

export function applyWebkitPaintEnv(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): void {
  if (platform !== 'linux') return
  for (const [k, v] of Object.entries(WEBKIT_LINUX_PAINT_ENV)) env[k] ??= v
}

/** Mesa's shader cache for this processor's own instruction set (`flags` of /proc/cpuinfo); null where it cannot be read. */
export function shaderCacheDir(cpuinfo: string, cacheHome: string): string | null {
  const flags = /^(?:flags|Features)\s*:\s*(.+)$/m.exec(cpuinfo)?.[1]
  return flags ? path.join(cacheHome, `mesa-shaders-${createHash('sha256').update(flags.trim()).digest('hex').slice(0, 12)}`) : null
}

export function applyShaderCacheEnv(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): void {
  if (platform !== 'linux' || env.MESA_SHADER_CACHE_DIR) return
  let cpuinfo: string
  try { cpuinfo = fs.readFileSync('/proc/cpuinfo', 'utf-8') } catch { return }
  const dir = shaderCacheDir(cpuinfo, env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'))
  if (dir) env.MESA_SHADER_CACHE_DIR = dir
}

applyWebkitPaintEnv()
applyShaderCacheEnv()
