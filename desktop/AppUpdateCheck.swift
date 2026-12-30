import Foundation
import Security

// What a downloaded Walnut.app has to prove before AppUpdater.swift puts it in the place of this one,
// and the system's own programs that takes.

extension AppUpdater {
    static func unpack(dmg: URL, mount: URL, into app: URL) -> String? {
        let fm = FileManager.default
        try? fm.removeItem(at: app)
        try? fm.createDirectory(at: mount, withIntermediateDirectories: true)
        let attach = run("/usr/bin/hdiutil", ["attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mount.path, dmg.path])
        guard attach.ok else { return "Could not open the downloaded disk image: \(attach.output.prefix(300))" }
        defer { _ = run("/usr/bin/hdiutil", ["detach", "-force", mount.path]) }
        let inside = mount.appendingPathComponent("Walnut.app")
        guard fm.fileExists(atPath: inside.path) else { return "The disk image holds no Walnut.app." }
        let copy = run("/usr/bin/ditto", [inside.path, app.path])
        return copy.ok ? nil : "Could not copy the new app: \(copy.output.prefix(300))"
    }

    /// The app asked for (its version, its edition, for this macOS), and Squirrel.Mac's check: the new bundle
    /// is valid and satisfies the running app's designated requirement (same developer, same bundle id).
    static func verify(app: URL, version: String, edition: AppEdition, bundleId: String?, requirement: SecRequirement?) -> String? {
        guard let info = NSDictionary(contentsOf: app.appendingPathComponent("Contents/Info.plist")) as? [AnyHashable: Any] else {
            return "The new app has no Info.plist."
        }
        if let why = AppUpdatePolicy.refusal(info, version: version, edition: edition, bundleId: bundleId,
                                             os: ProcessInfo.processInfo.operatingSystemVersion) { return why }
        guard let requirement = requirement else { return "This copy of Walnut cannot check signatures." }
        var code: SecStaticCode?
        guard SecStaticCodeCreateWithPath(app as CFURL, [], &code) == errSecSuccess, let code = code else {
            return "The new app could not be read."
        }
        let flags = SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSStrictValidate | kSecCSCheckNestedCode)
        let status = SecStaticCodeCheckValidity(code, flags, requirement)
        guard status == errSecSuccess else {
            let why = SecCopyErrorMessageString(status, nil) as String? ?? "error \(status)"
            return "The new app is not signed by the same developer as this one (\(why))."
        }
        return nil
    }

    // MARK: - Signatures and programs

    static func runningAppRequirement() -> SecRequirement? {
        var me: SecCode?
        guard SecCodeCopySelf([], &me) == errSecSuccess, let me = me else { return nil }
        var staticMe: SecStaticCode?
        guard SecCodeCopyStaticCode(me, [], &staticMe) == errSecSuccess, let staticMe = staticMe else { return nil }
        var req: SecRequirement?
        guard SecCodeCopyDesignatedRequirement(staticMe, [], &req) == errSecSuccess else { return nil }
        return req
    }

    /// An ad-hoc signature's requirement is its own hash: no other build can meet it.
    static func runningAppHasStableSignature() -> Bool {
        guard let req = runningAppRequirement() else { return false }
        var text: CFString?
        guard SecRequirementCopyString(req, [], &text) == errSecSuccess, let s = text as String? else { return false }
        return !s.hasPrefix("cdhash")
    }

    static func run(_ tool: String, _ args: [String]) -> (ok: Bool, output: String) {
        let proc = Process()
        let pipe = Pipe()
        proc.executableURL = URL(fileURLWithPath: tool)
        proc.arguments = args
        proc.standardOutput = pipe
        proc.standardError = pipe
        do { try proc.run() } catch { return (false, error.localizedDescription) }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        proc.waitUntilExit()
        return (proc.terminationStatus == 0, String(data: data, encoding: .utf8) ?? "")
    }
}
