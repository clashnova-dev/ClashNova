import Foundation
import Libbox
import NativeShell
import NetworkExtension

/// The tunnel, for the interface: `vpn.*` calls go to the plugin's `TunnelController` and command
/// client, as its Flutter method channel did, and what the core reports comes back as events.
@MainActor
final class VpnBridge {
    private unowned let app: NshAppView
    private var controller: TunnelController?
    private var statusListener: UUID?
    private var streams: [(event: String, handler: CommandStreamHandler)] = []

    init(app: NshAppView) {
        self.app = app
    }

    func serve() {
        app.handle("vpn.observe") { [unowned self] _ async throws -> Any? in
            try await self.observe()
        }
        app.handle("vpn.start") { [unowned self] data async throws -> Any? in
            try await self.start(config: HostArgument.string(data, "config"))
            return nil
        }
        app.handle("vpn.stop") { [unowned self] _ async throws -> Any? in
            try await self.ready().stop()
            return nil
        }
        app.handle("vpn.setServiceOptions") { [unowned self] data async throws -> Any? in
            try await self.ready().setServiceOptions(data as? [String: Any] ?? [:])
            return nil
        }
        app.handle("vpn.selectOutbound") { [unowned self] data async throws -> Any? in
            let group = try HostArgument.string(data, "groupTag")
            let outbound = try HostArgument.string(data, "outboundTag")
            try await self.command { try $0.selectOutbound(group, outboundTag: outbound) }
            return nil
        }
        app.handle("vpn.measureNodeDelay") { [unowned self] data async throws -> Any? in
            let tag = try HostArgument.string(data, "tag")
            return try await self.command { client in
                var delay: Int32 = 0
                try client.measureNodeDelay(tag, ret0_: &delay)
                return Int(delay)
            }
        }
        app.handle("vpn.setClashMode") { [unowned self] data async throws -> Any? in
            let mode = try HostArgument.string(data, "mode")
            try await self.command { try $0.setClashMode(mode) }
            return nil
        }
        app.handle("vpn.closeConnection") { [unowned self] data async throws -> Any? in
            let id = try HostArgument.string(data, "id")
            try await self.command { try $0.closeConnection(id) }
            return nil
        }
    }

    /// Starts (again) the events the interface listens to and answers with the tunnel's state. An
    /// interface that was reloaded has new listeners and gets everything anew.
    private func observe() async throws -> Any? {
        let controller = try ready()
        if let statusListener { controller.removeListener(statusListener) }
        statusListener = controller.addListener { [unowned self] state in
            MainActor.assumeIsolated {
                self.app.send("vpn.state", state.payload)
                self.streams.forEach { $0.handler.serviceStateChanged() }
            }
        }
        do {
            try await controller.load()
        } catch {
            NSLog("[vpn] load preferences: %@", error.localizedDescription)
        }
        if streams.isEmpty {
            let isActive: () -> Bool = { [unowned self] in
                MainActor.assumeIsolated { self.controller?.isActive ?? false }
            }
            let kinds: [(String, CommandStreamHandler.Kind)] = [
                ("vpn.stats", .stats), ("vpn.logs", .logs),
                ("vpn.connections", .connections), ("vpn.clashMode", .clashMode),
            ]
            streams = kinds.map { (event: $0.0, handler: CommandStreamHandler(kind: $0.1, isServiceActive: isActive)) }
        }
        for stream in streams {
            let event = stream.event
            stream.handler.listen { [unowned self] payload in
                MainActor.assumeIsolated { self.app.send(event, payload) }
            }
        }
        return controller.state.payload
    }

    private func ready() throws -> TunnelController {
        if let controller { return controller }
        try CoreFiles.setUpLibbox()
        let configuration = PluginConfiguration(
            appGroup: CoreFiles.appGroup,
            tunnelBundleIdentifier: "\(Bundle.main.bundleIdentifier ?? "app").PacketTunnel",
            profileName: "ClashNova",
            serverAddress: "sing-box",
            logMaxLines: SingBoxKeys.defaultLogMaxLines,
            debug: false
        )
        let created = TunnelController(configuration: configuration, paths: CoreFiles.paths)
        created.onServiceRestarted = { [unowned self] in
            MainActor.assumeIsolated {
                self.streams.forEach { $0.handler.serviceRestarted() }
            }
        }
        controller = created
        return created
    }

    /// Installs the VPN profile first, which is where iOS asks the user.
    private func start(config: String) async throws {
        let controller = try ready()
        if controller.manager == nil {
            _ = try? await controller.load()
        }
        if controller.manager == nil, try await !controller.install() {
            throw PluginError.permissionDenied("The VPN permission was not granted.")
        }
        try await controller.start(config: config, disableMemoryLimit: false)
    }

    private func command<T>(_ work: @escaping (LibboxCommandClient) throws -> T) async throws -> T {
        guard controller?.isActive == true else { throw PluginError.serviceNotRunning() }
        do {
            return try await runInBackground {
                guard let client = LibboxNewStandaloneCommandClient() else {
                    throw SingBoxError("cannot create command client")
                }
                defer { try? client.disconnect() }
                return try work(client)
            }
        } catch {
            throw PluginError.commandFailed(error.localizedDescription)
        }
    }
}
