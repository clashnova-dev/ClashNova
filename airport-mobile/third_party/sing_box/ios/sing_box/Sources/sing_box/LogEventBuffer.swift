import Foundation

/// Go 回调只写入有界环形队列；主线程定时取批次，不按每条日志排队。
final class LogEventBuffer {
    private let lock = NSLock()
    private var entries: [[String: Any]?]
    private var start = 0
    private var count = 0
    private var reset = true
    private var dirty = false
    private var closed = false

    init(capacity: Int = 500) {
        precondition(capacity > 0)
        entries = Array(repeating: nil, count: capacity)
    }

    func append(_ entry: [String: Any]) {
        lock.lock()
        defer { lock.unlock() }
        guard !closed else { return }
        entries[(start + count) % entries.count] = entry
        if count == entries.count {
            start = (start + 1) % entries.count
        } else {
            count += 1
        }
        dirty = true
    }

    func clear() {
        lock.lock()
        defer { lock.unlock() }
        guard !closed else { return }
        empty()
        reset = true
        dirty = true
    }

    func drain() -> [String: Any]? {
        lock.lock()
        defer { lock.unlock() }
        guard !closed, dirty else { return nil }
        let batch = (0..<count).compactMap { entries[(start + $0) % entries.count] }
        let event: [String: Any] = ["type": "logs", "reset": reset, "entries": batch]
        empty()
        reset = false
        dirty = false
        return event
    }

    func close() {
        lock.lock()
        defer { lock.unlock() }
        closed = true
        dirty = false
        empty()
    }

    private func empty() {
        for index in entries.indices { entries[index] = nil }
        start = 0
        count = 0
    }
}
