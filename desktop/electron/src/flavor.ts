/**
 * The one switch between the version tried beside the installed Walnut.app and the one that takes
 * its place: src/flavor.json, read here and by package-mac.mjs (the app's Info.plist). While it is
 * false the app never claims `open-walnut://`, neither in its Info.plist nor from macOS as it runs.
 */
import flavor from './flavor.json'

export const REPLACES_INSTALLED_APP: boolean = flavor.replacesInstalledApp
