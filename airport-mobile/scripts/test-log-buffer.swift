// swiftc third_party/sing_box/ios/sing_box/Sources/sing_box/LogEventBuffer.swift \
//   scripts/test-log-buffer.swift -o /tmp/clashnova-log-buffer-test && /tmp/clashnova-log-buffer-test
import Foundation

@main
enum LogBufferTests {
    static func main() {
        let buffer = LogEventBuffer()
        for i in 0..<100_000 { buffer.append(["message": "\(i)", "level": 4]) }
        let first = buffer.drain()!
        let entries = first["entries"] as! [[String: Any]]
        precondition(entries.count == 500)
        precondition(entries.first?["message"] as? String == "99500")
        precondition(entries.last?["message"] as? String == "99999")
        precondition(first["reset"] as? Bool == true)
        precondition(buffer.drain() == nil)
        buffer.append(["message": "next"])
        precondition(buffer.drain()?["reset"] as? Bool == false)

        buffer.append(["message": "obsolete"])
        buffer.clear()
        buffer.append(["message": "new"])
        let reset = buffer.drain()!
        precondition(reset["reset"] as? Bool == true)
        precondition((reset["entries"] as! [[String: Any]]).count == 1)
        precondition((reset["entries"] as! [[String: Any]])[0]["message"] as? String == "new")
        buffer.clear()
        precondition((buffer.drain()!["entries"] as! [[String: Any]]).isEmpty)

        DispatchQueue.concurrentPerform(iterations: 4) { worker in
            for i in 0..<25_000 {
                buffer.append(["message": "\(worker)-\(i)"])
                if i % 100 == 0, let event = buffer.drain() {
                    precondition((event["entries"] as! [[String: Any]]).count <= 500)
                }
            }
        }
        buffer.close()
        buffer.append(["message": "late callback"])
        buffer.clear()
        precondition(buffer.drain() == nil)
        precondition(entries.count == 500) // 已交付快照不受后续清空影响。
        print("PASS: iOS log burst, ordering, reset, clear, concurrency, cancellation")
    }
}
