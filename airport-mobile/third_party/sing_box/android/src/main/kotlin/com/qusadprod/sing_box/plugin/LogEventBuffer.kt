package com.qusadprod.sing_box.plugin

/** 在 Go 回调线程合并日志，主线程只取定时快照，避免逐条排队挤占 UI。 */
internal class LogEventBuffer(private val capacity: Int = 500) {
    private val entries = ArrayDeque<Map<String, Any?>>()
    private var reset = true
    private var dirty = false
    @Volatile var closed = false
        private set

    init { require(capacity > 0) }

    @Synchronized fun append(batch: List<Map<String, Any?>>) {
        if (closed) return
        for (i in (batch.size - capacity).coerceAtLeast(0) until batch.size) {
            if (entries.size == capacity) entries.removeFirst()
            entries.addLast(batch[i])
        }
        dirty = dirty || batch.isNotEmpty()
    }

    @Synchronized fun clear() {
        if (closed) return
        entries.clear()
        reset = true
        dirty = true
    }

    @Synchronized fun drain(): Map<String, Any?>? {
        if (closed || !dirty) return null
        val result = mapOf("type" to "logs", "reset" to reset, "entries" to entries.toList())
        entries.clear()
        reset = false
        dirty = false
        return result
    }

    @Synchronized fun close() {
        closed = true
        entries.clear()
        dirty = false
    }
}
