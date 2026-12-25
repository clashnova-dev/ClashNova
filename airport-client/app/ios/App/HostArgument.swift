import Foundation

/// The named arguments of a `host.call`.
enum HostArgument {
    private struct Missing: LocalizedError {
        let name: String
        var errorDescription: String? { "Missing argument \(name)" }
    }

    static func number(_ data: Any?, _ name: String) throws -> Double {
        guard let value = (data as? [String: Any])?[name] as? NSNumber else { throw Missing(name: name) }
        return value.doubleValue
    }

    static func string(_ data: Any?, _ name: String) throws -> String {
        guard let value = (data as? [String: Any])?[name] as? String else { throw Missing(name: name) }
        return value
    }
}
