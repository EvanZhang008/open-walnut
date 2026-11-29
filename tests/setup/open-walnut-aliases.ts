/**
 * The '@open-walnut/*' aliases web code imports its shared modules by (they are aliases only, never
 * packages), as vitest.config.ts lists them, for the side configs that reach web/src with a root or
 * resolver of their own. Without them every file that imports one dies at collection with zero
 * assertions. tests/scripts/vitest-web-aliases.test.ts guards every config.
 */
import base from '../../vitest.config'

export function openWalnutAliases(): Record<string, string> {
  return Object.fromEntries(
    Object.entries((base.resolve?.alias ?? {}) as Record<string, string>).filter(([key]) => key.startsWith('@open-walnut/')),
  )
}
