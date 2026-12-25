import Foundation

/// The app's side of the core's directory in the app group: libbox checks configs there, and the
/// user's rule sets live in `rule-sets`, where the tunnel extension reads them.
enum CoreFiles {
    static let appGroup = "group.dev.airport.airportMobile.nsh"
    static let paths = SingBoxPaths.resolve(appGroup: appGroup)

    private struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    /// libbox has to be set up once in this process before it checks or serves anything.
    static func setUpLibbox() throws {
        try SingBoxLibbox.setup(
            paths: paths,
            logMaxLines: SingBoxKeys.defaultLogMaxLines,
            debug: false,
            crashReportSource: "Application",
            oomKillerEnabled: false,
            force: false
        )
    }

    /// Nil, or the core's own words for a config it cannot run. Throws when the core itself cannot
    /// be set up.
    static func checkConfig(_ config: String) async throws -> String? {
        try setUpLibbox()
        do {
            try await Task.detached { try SingBoxLibbox.checkConfig(config) }.value
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    static func ruleRoot() throws -> URL {
        try paths.createDirectories()
        let root = paths.workingDirectory.appendingPathComponent("rule-sets", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root
    }

    static func ruleNames() throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: ruleRoot().path)
    }

    static func writeRule(name: String, base64: String) throws {
        guard let data = Data(base64Encoded: base64) else { throw Failure("Invalid rule-set data") }
        try data.write(to: ruleFile(name), options: [.atomic])
    }

    /// `commitRuleSetFile`: the checked file takes its own name, and a file of the other format it
    /// replaces goes.
    static func commitRule(name: String) throws -> String {
        guard name.contains(".part.") else { throw Failure("Not a staged rule-set file") }
        let final = name.replacingOccurrences(of: ".part.", with: ".")
        let from = try ruleFile(name)
        let to = try ruleFile(final)
        let files = FileManager.default
        if files.fileExists(atPath: to.path) { try files.removeItem(at: to) }
        try files.moveItem(at: from, to: to)
        let other = final.hasSuffix(".srs")
            ? String(final.dropLast(4)) + ".json"
            : String(final.dropLast(5)) + ".srs"
        try? files.removeItem(at: ruleFile(other))
        return final
    }

    static func discardRule(name: String) throws {
        let file = try ruleFile(name)
        if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
    }

    /// `safeRuleFileName`: the interface names files, never paths.
    private static func ruleFile(_ name: String) throws -> URL {
        let pattern = "^[a-f0-9]{16}(\\.part)?\\.(srs|json)$"
        guard name.range(of: pattern, options: .regularExpression) != nil else {
            throw Failure("Invalid rule-set file name")
        }
        return try ruleRoot().appendingPathComponent(name, isDirectory: false)
    }
}
