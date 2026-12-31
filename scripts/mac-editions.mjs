/**
 * The two Mac apps of a release (AppEdition in desktop/AppUpdateMachine.swift has the same table;
 * tests/desktop/mac-editions.test.ts compares them). `Walnut-<arch>.dmg` holds the Swift app in every release,
 * for good: the published apps that update themselves ask for that name only, look at nothing but its version,
 * and some run on macOS 12. The app on Electron is a second file, which no person's first download is pointed at.
 * It is offered only from the oldest macOS it was tried on: the oldest one GitHub has a Mac with (mac-app-legs.mjs).
 * An older Mac keeps the Swift app and its updates.
 */
export const EDITIONS = {
  swift: { part: '', minMacos: '12.0', plist: undefined },
  chromium: { part: 'Chromium-', minMacos: '15.0', plist: 'chromium' },
}
export const BUNDLE_ID = 'com.local.walnut-desktop'

/** The architecture is left out of a build that carries no release. */
export const editionDmgName = (edition, arch) => `Walnut-${EDITIONS[edition].part}${arch}.dmg`

/** The edition a DMG's name promises; null: not one of ours. */
export function editionOfDmg(name) {
  const m = /^Walnut(-Chromium)?(?:-(arm64|x64))?\.dmg$/.exec(name)
  return m ? { edition: m[1] ? 'chromium' : 'swift', arch: m[2] ?? null } : null
}
