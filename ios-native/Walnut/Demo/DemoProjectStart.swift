import Foundation

// The demo's new-task sheet (experiment `project_first_start`), for UI tests only: a Debug build
// launched with `-walnut.demoProjectFirst YES` has the experiment on, and the demo projects say
// where their code comes from, so every path of the sheet can be driven
// (ProjectFirstStartUITests):
//  - Pebble starts in a fresh git worktree of /Users/demo/code/pebble on the Mac; its newest
//    place is a worktree Walnut made (Auto on the Mac). The build box has no Pebble checkout.
//  - Acme Website starts in a fresh "Package workspace" (a plugin workspace provider, packages
//    Alpha and Beta) of infra on the build box; its newest place is that folder itself. The Mac cannot
//    make one.
//  - Learning has no code source and no folder: Auto is the home folder, and it was never used.
//  - photo-tools, notes (Mac) and scripts (build box) are folders of no project, so the list of
//    places used before has six and Recent and Most used differ.
// A start from a project answers `preparing` with no session id, as the server does while it
// makes the workspace. Without the argument (and in every Release build) the demo is unchanged.
enum DemoProjectStart {
    static let launchArgument = "-walnut.demoProjectFirst"

    static var isOn: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains(launchArgument)
        #else
        false
        #endif
    }

    /// `experimental` of the demo's `GET /v1/config`.
    static var experimental: [String: Bool] { isOn ? [projectFirstStartFlag: true] : [:] }

    static let pebbleAnchor = "\(DemoFixtures.macCodeRoot)/pebble"
    /// Acme's packages are made from infra on the build box, the folder it last ran in: a folder
    /// inside a plugin source's own folder is the person's, so it comes back as "Last used: infra".
    static let acmeAnchor = "\(DemoFixtures.buildBoxRoot)/infra"
    /// The worktree Walnut made for Pebble's newest task.
    static let pebbleWorktree = "/Users/demo/\(ProjectFirst.worktreesFolder)/pebble/grid-fix"

    /// A demo project's code source, or nil.
    static func startSource(_ project: String) -> ProjectStartSource? {
        guard isOn else { return nil }
        switch project {
        case "Pebble":
            return ProjectStartSource(provider: ProjectStartSource.gitProvider, providerName: "Git worktree",
                                      anchor: pebbleAnchor, host: PathRanking.localHostKey, hostLabel: "Mac")
        case "Acme Website":
            return ProjectStartSource(
                provider: "packages", providerName: "Package workspace",
                anchor: acmeAnchor, host: DemoFixtures.buildBoxAlias, hostLabel: DemoFixtures.buildBoxLabel,
                inputs: ["packages": .array([.string("Alpha"), .string("Beta")])],
                suggestions: ["packages": ["Alpha", "Beta", "AlphaTests", "Gamma"]]
            )
        default:
            return nil
        }
    }

    /// The folders the launch options add while it is on: Pebble's worktree, used two minutes ago,
    /// and three folders of no project, so the sheet's list has six places and Recent and Most
    /// used show different fives. Recent: Pebble, Acme Website, acme-site, photo-tools, notes.
    /// Most used: notes (60), Pebble (42 + 3), scripts (30), photo-tools (25), acme-site (17).
    static func extraDirs(_ c: DemoClock) -> [SessionLaunchOptions.Dir] {
        guard isOn else { return [] }
        return [
            .init(cwd: pebbleWorktree, host: "", hostLabel: "Mac", lastUsed: c.minutesAgo(2), count: 3),
            .init(cwd: "\(DemoFixtures.macCodeRoot)/photo-tools", host: "", hostLabel: "Mac", lastUsed: c.hoursAgo(5), count: 25),
            .init(cwd: notesFolder, host: "", hostLabel: "Mac", lastUsed: c.daysAgo(1), count: 60),
            .init(cwd: "\(DemoFixtures.buildBoxRoot)/scripts", host: DemoFixtures.buildBoxAlias,
                  hostLabel: DemoFixtures.buildBoxLabel, lastUsed: c.daysAgo(2), count: 30),
        ]
    }

    /// The most used place of the demo, a folder of no project.
    static let notesFolder = "/Users/demo/notes"

    /// The demo's `GET /v1/projects` rows.
    static func projectRows(_ names: [String]) -> [WalnutProjectSource] {
        names.map {
            WalnutProjectSource(name: $0, source: "local", metadata: DemoFixtures.launchDefaults[$0],
                                startSource: startSource($0))
        }
    }
}
