/**
 * The one switch between the version tried beside the installed Walnut.app and the one that takes
 * its place: src/flavor.json, read here, by package-mac.mjs (the app's Info.plist) and by
 * finish-mac.sh (its extensions). While it is false the app never claims `open-walnut://`, neither in
 * its Info.plist nor from macOS as it runs, and has no Shortcuts actions and no Safari extension.
 */
import flavor from './flavor.json'

export const REPLACES_INSTALLED_APP: boolean = flavor.replacesInstalledApp
/** As appBundleId in package-mac.mjs. */
export const BUNDLE_ID = REPLACES_INSTALLED_APP ? 'com.local.walnut-desktop' : 'dev.openwalnut.walnut-preview'
