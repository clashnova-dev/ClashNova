import Foundation
import Network

/// The TCP handshake the latency test times while disconnected (`_tcpPing` of the Flutter app).
enum TcpPing {
    private final class Once {
        private var done = false
        /// Only ever called on the connection's queue.
        func first() -> Bool {
            defer { done = true }
            return !done
        }
    }

    /// Milliseconds to open a connection, name lookup included; -1 when it timed out, -2 when it failed.
    static func measure(host: String, port: Int, timeout: TimeInterval) async -> Int {
        guard (1...65535).contains(port), let endpoint = NWEndpoint.Port(rawValue: UInt16(port)) else { return -2 }
        let parameters = NWParameters.tcp
        // A plain socket, as Dart's: no system proxy in between.
        parameters.preferNoProxies = true
        let connection = NWConnection(host: NWEndpoint.Host(host), port: endpoint, using: parameters)
        let queue = DispatchQueue(label: "tcp-ping")
        let once = Once()
        let started = DispatchTime.now()
        return await withCheckedContinuation { continuation in
            let finish: (Int) -> Void = { result in
                guard once.first() else { return }
                connection.stateUpdateHandler = nil
                connection.cancel()
                continuation.resume(returning: result)
            }
            connection.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    finish(Int((DispatchTime.now().uptimeNanoseconds - started.uptimeNanoseconds) / 1_000_000))
                case .waiting(let error), .failed(let error):
                    // A refused port waits for the network to change; for this test it has failed.
                    if case .posix(.ETIMEDOUT) = error { finish(-1) } else { finish(-2) }
                default:
                    break
                }
            }
            queue.asyncAfter(deadline: .now() + timeout) { finish(-1) }
            connection.start(queue: queue)
        }
    }
}
