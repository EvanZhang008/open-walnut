// Puts "Walnut Preview.app" together in dist/ from Electron's own macOS build; runs on Linux too. When
// WALNUT_APP_REPLACES=1 says it takes the installed app's place: "Walnut.app", with what its release has.
// finish-mac.sh then builds the native parts and signs it, which only a Mac can do.
//   node package-mac.mjs [arm64|x64]
import { flipFuses, FuseV1Options, FuseVersion } from '@electron/fuses'
import { packager } from '@electron/packager'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { EDITIONS } from '../../scripts/mac-editions.mjs'

const here = import.meta.dirname
const testId = process.env.WALNUT_APP_BUNDLE_ID
const arch = process.argv[2] ?? 'arm64'
const png = fs.readFileSync(process.env.WALNUT_APP_ICON ?? path.join(here, '..', 'assets', 'walnut-preview-icon.png'))
// As build.mjs writes it into src/flavor.ts.
const replacesInstalledApp = process.env.WALNUT_APP_REPLACES === '1'
const name = replacesInstalledApp ? 'Walnut' : 'Walnut Preview'
// An .icns file: a header, then the 1024 px PNG as one entry (macOS makes the small sizes from it).
const entry = (type, data) => Buffer.concat([Buffer.from(type, 'latin1'), Buffer.from(Uint32Array.of(data.length + 8).buffer).swap32(), data])
const icns = path.join(here, 'dist', 'icon.icns')
fs.mkdirSync(path.dirname(icns), { recursive: true })
fs.writeFileSync(icns, entry('icns', entry('ic10', png)))

const [out] = await packager({
  dir: here,
  out: path.join(here, 'dist'),
  overwrite: true,
  platform: 'darwin',
  arch,
  name,
  // As BUNDLE_ID in src/flavor.ts. The extensions' ids, the user's quick keys and macOS's permissions hang on it.
  appBundleId: testId ?? (replacesInstalledApp ? 'com.local.walnut-desktop' : 'dev.openwalnut.walnut-preview'),
  appVersion: process.env.WALNUT_APP_VERSION ?? '0.1.0',
  appCategoryType: 'public.app-category.productivity',
  icon: icns,
  asar: true,
  prune: false,
  // Only the build that takes the installed app's place opens its links (src/flavor.ts).
  ...(replacesInstalledApp ? { protocols: [{ name: 'Walnut link', schemes: ['open-walnut'] }] } : {}),
  extraResource: [
    // On disk beside old-app-store, which hands it to WebKit.
    path.join(here, 'out', 'move-page.js'),
    // Run on the user's Mac by the launcher (BundledRuntime.swift, AppUpdater.swift).
    ...(replacesInstalledApp ? [path.join(here, '..', '..', 'scripts', 'install.sh'), path.join(here, '..', 'apply-update.sh')] : []),
  ],
  // The app is its bundle and one page; nothing of node_modules or the sources goes in.
  ignore: (file) => file !== '' && !/^\/(out|ui|package\.json)(\/|$)/.test(file),
  extendInfo: {
    // Read by the launcher (native/launcher/main.swift), and signed with the app.
    WalnutServerModes: replacesInstalledApp || !!testId,
    WalnutTestCopy: !!testId,
    // The Dock puts a test copy that shows itself on macOS's list of apps.
    ...(testId ? { LSUIElement: true } : {}),
    // The app that installs this one keeps the old one until it did (AppUpdateStarts, first-start.ts).
    WalnutSaysItStarted: replacesInstalledApp,
    // Which of a release's two Mac apps this is (AppEdition in AppUpdateMachine.swift); the Swift one has no such key.
    WalnutEdition: 'chromium',
    LSMinimumSystemVersion: EDITIONS.chromium.minMacos,
    CFBundleIconFile: 'AppIcon.icns',
    // Where the app looks for its own updates (AppUpdater.swift); a build made to try has none.
    ...(process.env.WALNUT_APP_UPDATE_FEED ? { WalnutUpdateFeed: process.env.WALNUT_APP_UPDATE_FEED } : {}),
    NSMicrophoneUsageDescription: 'Walnut uses the microphone for voice input (speech-to-text) and for the sound of videos you record in chat.',
    NSCameraUsageDescription: 'Walnut uses the camera for photos and videos you send in chat. It is on only while the camera panel is open.',
    // The launcher answers calendar requests under this app's name (native/launcher/main.swift).
    // macOS reads both keys, as in the installed app (desktop/build.sh says why).
    NSCalendarsUsageDescription: 'Walnut shows and edits your Mac calendar events alongside your tasks.',
    NSCalendarsFullAccessUsageDescription: 'Walnut shows and edits your Mac calendar events alongside your tasks.',
  },
})
// No other program may run code of its own in this app: it would have what the person allowed Walnut.
const app = path.join(out, `${name}.app`)
await flipFuses(app, {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
})
const resources = path.join(app, 'Contents', 'Resources')
fs.rmSync(path.join(resources, 'electron.icns'), { force: true })
for (const f of ['install.sh', 'apply-update.sh']) if (fs.existsSync(path.join(resources, f))) fs.chmodSync(path.join(resources, f), 0o755)
fs.cpSync(path.join(here, 'native'), path.join(out, 'finish', 'native'), { recursive: true })
fs.cpSync(path.join(here, 'node_modules', 'node-api-headers', 'include'), path.join(out, 'finish', 'include'), { recursive: true })
// The Mac app's own Swift files: native/build-native.sh compiles the ones it names.
const swift = path.join(out, 'finish', 'swift')
fs.mkdirSync(swift)
for (const dir of ['..', '../../src/data']) {
  for (const f of fs.readdirSync(path.join(here, dir))) if (f.endsWith('.swift')) fs.cpSync(path.join(here, dir, f), path.join(swift, f))
}
for (const f of ['finish-mac.sh', 'entitlements.plist', 'launcher.entitlements']) fs.cpSync(path.join(here, f), path.join(out, 'finish', f))
fs.writeFileSync(path.join(out, 'finish', 'flavor.json'), JSON.stringify({ replacesInstalledApp }))
if (replacesInstalledApp) {
  // The two extensions are built on the Mac from today's app's own files; Safari's pages are made here.
  const desktop = path.join(out, 'finish', 'desktop')
  for (const f of ['WalnutIntents.swift', 'app-intents.sh', 'build-safari-extension.sh', 'safari-extension']) fs.cpSync(path.join(here, '..', f), path.join(desktop, f), { recursive: true })
  execFileSync('bash', [path.join(here, '..', 'build-safari-extension.sh'), '--pages', path.join(desktop, 'safari-pages')], { stdio: 'inherit' })
}
console.log(out)
