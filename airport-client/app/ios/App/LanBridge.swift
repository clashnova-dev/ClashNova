import Foundation
import NativeShell
import UIKit
import UniformTypeIdentifiers

/// The LAN transfer, for the interface: `lan.call` runs a command of lan-ffi (the desktop's
/// lan-service crate), `lan.event` carries what it reports, and the system's Bonjour finds the
/// devices around, as the Flutter app did on iOS.
@MainActor
final class LanBridge: NSObject, UIDocumentPickerDelegate {
    private unowned let app: NshAppView
    private unowned let presenter: UIViewController
    private let bonjour = LanBonjour()
    private var picking: CheckedContinuation<Any?, Never>?
    fileprivate static weak var current: LanBridge?

    init(app: NshAppView, presenter: UIViewController) {
        self.app = app
        self.presenter = presenter
        super.init()
    }

    func serve() {
        Self.current = self
        LanLibrary.listen()
        bonjour.onPeer = { host, port in
            Task { _ = await LanLibrary.invoke(["cmd": "peer", "host": host, "port": port]) }
        }
        app.handle("lan.call") { [unowned self] data async throws -> Any? in
            try await self.call(data as? [String: Any] ?? [:])
        }
        app.handle("lan.pickFile") { [unowned self] _ async throws -> Any? in
            await self.pickFile()
        }
    }

    fileprivate func deliver(_ event: [String: Any]) {
        app.send("lan.event", event)
    }

    /// The reply as it is, `{ok}` or `{error}`: the interface reads both.
    private func call(_ request: [String: Any]) async throws -> Any? {
        var request = request
        let command = request["cmd"] as? String
        if command == "start" {
            request.merge(try Self.startArguments()) { _, ours in ours }
        }
        let reply = await LanLibrary.invoke(request)
        if let settings = reply["ok"] as? [String: Any],
           ["start", "setAlias", "setDiscoverable"].contains(command) {
            advertise(settings)
        }
        return reply
    }

    private static var tablet: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    private static func startArguments() throws -> [String: Any] {
        let files = FileManager.default
        let support = try files.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let documents = try files.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        var name = [CChar](repeating: 0, count: 256)
        gethostname(&name, name.count - 1)
        let host = String(cString: name).trimmingCharacters(in: .whitespaces)
        return [
            "dataDir": support.appendingPathComponent("lan", isDirectory: true).path,
            // Visible in the Files app, as the Flutter app's received files are.
            "saveDir": documents.appendingPathComponent("ClashNova", isDirectory: true).path,
            "alias": host.isEmpty || host == "localhost" ? "iPhone" : host,
            "tablet": tablet,
        ]
    }

    private func advertise(_ settings: [String: Any]) {
        guard let alias = settings["alias"] as? String,
              let fingerprint = settings["fingerprint"] as? String,
              let port = settings["port"] as? Int else { return }
        bonjour.start(
            alias: alias, fingerprint: fingerprint, port: port, tablet: Self.tablet,
            announce: settings["discoverable"] as? Bool ?? true)
    }

    // MARK: - Picking a file

    /// The path of a copy of the file the user picked, nil when they cancel.
    private func pickFile() async -> Any? {
        finishPicking(nil)
        return await withCheckedContinuation { continuation in
            picking = continuation
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
            picker.delegate = self
            presenter.frontmost.present(picker, animated: true)
        }
    }

    private func finishPicking(_ path: String?) {
        picking?.resume(returning: path)
        picking = nil
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finishPicking(urls.first?.path)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finishPicking(nil)
    }
}

/// lan-ffi's two C functions.
enum LanLibrary {
    private final class Reply {
        let continuation: CheckedContinuation<[String: Any], Never>
        init(_ continuation: CheckedContinuation<[String: Any], Never>) { self.continuation = continuation }
    }

    static func invoke(_ request: [String: Any]) async -> [String: Any] {
        let json = (try? JSONSerialization.data(withJSONObject: request))
            .flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        return await withCheckedContinuation { continuation in
            let context = Unmanaged.passRetained(Reply(continuation)).toOpaque()
            json.withCString { request in
                nova_lan_invoke(request, { context, json in
                    let reply = Unmanaged<Reply>.fromOpaque(context!).takeRetainedValue()
                    reply.continuation.resume(returning: LanLibrary.object(json))
                }, context)
            }
        }
    }

    static func listen() {
        nova_lan_set_listener({ _, json in
            let event = LanLibrary.object(json)
            DispatchQueue.main.async {
                MainActor.assumeIsolated { LanBridge.current?.deliver(event) }
            }
        }, nil)
    }

    private static func object(_ json: UnsafePointer<CChar>) -> [String: Any] {
        let data = Data(String(cString: json).utf8)
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            ?? ["error": "msg.lanError"]
    }
}

/// This device's `_localsend._tcp` service and the ones around it (lib/core/lan/lan_bonjour.dart).
/// NetService needs no multicast entitlement, and it can announce a port another server holds.
/// Its callbacks arrive on the main run loop.
final class LanBonjour: NSObject, NetServiceDelegate, NetServiceBrowserDelegate {
    private static let type = "_localsend._tcp."
    private var service: NetService?
    private var browser: NetServiceBrowser?
    private var found: Set<NetService> = []
    private var fingerprint = ""
    var onPeer: (String, Int) -> Void = { _, _ in }

    func start(alias: String, fingerprint: String, port: Int, tablet: Bool, announce: Bool) {
        stop()
        self.fingerprint = fingerprint
        if announce {
            // The name plus the fingerprint's start, so two devices of one name do not collide.
            let cleaned = alias.replacingOccurrences(of: ".", with: "_")
                .replacingOccurrences(of: "\\", with: "_")
                .trimmingCharacters(in: .whitespaces)
            let name = "\(cleaned.isEmpty ? "ClashNova" : cleaned)-\(fingerprint.prefix(8))"
            let service = NetService(domain: "local.", type: Self.type, name: name, port: Int32(port))
            service.setTXTRecord(NetService.data(fromTXTRecord: [
                "fp": Data(fingerprint.utf8),
                "alias": Data(alias.utf8),
                "type": Data((tablet ? "tablet" : "phone").utf8),
                "proto": Data("https".utf8),
                "v": Data("2".utf8),
            ]))
            service.publish()
            self.service = service
        }
        let browser = NetServiceBrowser()
        browser.delegate = self
        browser.searchForServices(ofType: Self.type, inDomain: "local.")
        self.browser = browser
    }

    func stop() {
        browser?.stop()
        browser = nil
        service?.stop()
        service = nil
        found.removeAll()
    }

    func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        service.delegate = self
        found.insert(service)
        service.resolve(withTimeout: 5)
    }

    func netServiceBrowser(_ browser: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
        found.remove(service)
    }

    func netServiceDidResolveAddress(_ service: NetService) {
        guard let theirs = Self.txt(service.txtRecordData(), "fp"), !theirs.isEmpty, theirs != fingerprint,
              let host = service.addresses?.lazy.compactMap(Self.ipv4).first else { return }
        onPeer(host, service.port)
    }

    /// One `key=value` entry. `NetService.dictionary(fromTXTRecord:)` crashes on a key without a
    /// value, which another app may announce.
    private static func txt(_ record: Data?, _ key: String) -> String? {
        var rest = record.map { [UInt8]($0) }?[...] ?? []
        while let length = rest.popFirst().map(Int.init), rest.count >= length {
            let entry = rest.prefix(length)
            rest = rest.dropFirst(length)
            if let equals = entry.firstIndex(of: UInt8(ascii: "=")),
               String(decoding: entry[..<equals], as: UTF8.self) == key {
                return String(decoding: entry[entry.index(after: equals)...], as: UTF8.self)
            }
        }
        return nil
    }

    private static func ipv4(_ address: Data) -> String? {
        address.withUnsafeBytes { raw -> String? in
            guard raw.count >= MemoryLayout<sockaddr_in>.size else { return nil }
            var socket = raw.loadUnaligned(as: sockaddr_in.self)
            guard socket.sin_family == sa_family_t(AF_INET) else { return nil }
            var text = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            inet_ntop(AF_INET, &socket.sin_addr, &text, socklen_t(INET_ADDRSTRLEN))
            return String(cString: text)
        }
    }
}
