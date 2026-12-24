/**
 * The one switch between the version tried beside the installed Walnut.app and the one that takes
 * its place: src/flavor.json, read here, by package-mac.mjs (the app's Info.plist) and by
 * finish-mac.sh (its extensions). While it is false the app never claims `open-walnut://`, neither in
 * its Info.plist nor from macOS as it runs, and has no Shortcuts actions and no Safari extension.
 * It also never sets Walnut up, and never starts, stops or updates a server or itself (server/installed.ts).
 * WALNUT_APP_REPLACES=1 at the build turns it on for that one app: a Mac of one's own can have it before the release does.
 */
import { app } from 'electron'
import flavor from './flavor.json'

/** WALNUT_DESKTOP_REPLACES=1: a test of the replacing app; a packaged app never listens to it. */
export const REPLACES_INSTALLED_APP: boolean = flavor.replacesInstalledApp || process.env.WALNUT_APP_REPLACES === '1' || (process.defaultApp === true && process.env.WALNUT_DESKTOP_REPLACES === '1')
export const APP_NAME = REPLACES_INSTALLED_APP ? 'Walnut' : 'Walnut Preview'
/** The release: build.mjs writes it in, for Electron takes its own from package.json. */
export const VERSION = process.env.WALNUT_APP_VERSION || app.getVersion()
/** As appBundleId in package-mac.mjs. */
export const BUNDLE_ID = REPLACES_INSTALLED_APP ? 'com.local.walnut-desktop' : 'dev.openwalnut.walnut-preview'
