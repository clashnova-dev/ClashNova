import NativeShell
import UIKit

/// The single screen of the app: the TSX interface in an `NshAppView`.
final class AppViewController: UIViewController {
    private let app = NshAppView()
    private lazy var vpn = VpnBridge(app: app)
    private lazy var lan = LanBridge(app: app, presenter: self)
    private lazy var scanner = ScanBridge(app: app, presenter: self)

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        app.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(app)
        NSLayoutConstraint.activate([
            app.topAnchor.constraint(equalTo: view.topAnchor),
            app.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            app.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            app.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        app.onError = { message in NSLog("[nsh] %@", message) }
        serve()
        #if DEBUG
        // Read by the interface as host.params: lets a subscription come from this machine over HTTP.
        app.params = ["debug": true]
        #endif
        do {
            try load()
        } catch {
            NSLog("[nsh] load failed: %@", error.localizedDescription)
        }
    }

    /// What the interface asks of the host (`host.call`).
    private func serve() {
        app.handle("app.secureRead") { data in
            try SecureStore.read(HostArgument.string(data, "key"))
        }
        app.handle("app.secureWrite") { data in
            try SecureStore.write(HostArgument.string(data, "key"), HostArgument.string(data, "value"))
            return nil
        }
        app.handle("app.tcpPing") { data async throws -> Any? in
            let host = try HostArgument.string(data, "host")
            let port = try HostArgument.number(data, "port")
            let timeout = try HostArgument.number(data, "timeoutMs")
            return await TcpPing.measure(host: host, port: Int(port), timeout: timeout / 1000)
        }
        app.handle("app.ruleRoot") { _ in
            try CoreFiles.ruleRoot().path
        }
        app.handle("app.ruleNames") { _ in
            try CoreFiles.ruleNames()
        }
        app.handle("app.ruleWrite") { data in
            try CoreFiles.writeRule(name: HostArgument.string(data, "name"), base64: HostArgument.string(data, "data"))
            return nil
        }
        app.handle("app.ruleCommit") { data in
            try CoreFiles.commitRule(name: HostArgument.string(data, "name"))
        }
        app.handle("app.ruleDiscard") { data in
            try CoreFiles.discardRule(name: HostArgument.string(data, "name"))
            return nil
        }
        app.handle("vpn.checkConfig") { data async throws -> Any? in
            try await CoreFiles.checkConfig(HostArgument.string(data, "config"))
        }
        vpn.serve()
        lan.serve()
        scanner.serve()
    }

    private func load() throws {
        #if DEBUG
        // `nsh dev --server-only --port <port>` with NSH_DEV_SERVER set in the scheme or by simctl.
        if let server = ProcessInfo.processInfo.environment["NSH_DEV_SERVER"], let url = URL(string: server) {
            try app.connectDevServer(url)
            return
        }
        #endif
        guard let bundle = Bundle.main.resourceURL?.appendingPathComponent("nsh", isDirectory: true) else { return }
        // What the interface may reach, as declared in nsh.json.
        let capabilities = bundle.appendingPathComponent("capabilities.json")
        try app.grantCapabilities(String(contentsOf: capabilities, encoding: .utf8))
        try app.loadBundle(at: bundle.appendingPathComponent("bundle.nshc"))
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { NshAppView.preferredStatusBarStyle }
    override var prefersStatusBarHidden: Bool { NshAppView.prefersStatusBarHidden }
}
