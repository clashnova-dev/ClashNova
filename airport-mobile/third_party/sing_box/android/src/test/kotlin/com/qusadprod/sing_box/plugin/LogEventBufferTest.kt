package com.qusadprod.sing_box.plugin

import kotlin.test.*

class LogEventBufferTest {
    private fun entry(i: Int) = mapOf<String, Any?>("message" to "$i", "level" to 4)

    @Test fun burstKeepsOnlyLatest500WithoutEmittingPerRequest() {
        val buffer = LogEventBuffer()
        repeat(100_000) { buffer.append(listOf(entry(it))) }
        val event = buffer.drain()!!
        assertEquals(true, event["reset"])
        val entries = event["entries"] as List<*>
        assertEquals(500, entries.size)
        assertEquals(entry(99_500), entries.first())
        assertEquals(entry(99_999), entries.last())
        assertNull(buffer.drain())
        buffer.append(listOf(entry(100_000)))
        assertEquals(false, buffer.drain()!!["reset"])
        assertEquals(500, entries.size)
    }

    @Test fun clearDiscardsPendingLogsAndCloseRejectsLateCallbacks() {
        val buffer = LogEventBuffer(2)
        buffer.append((0..10000).map(::entry))
        assertEquals(listOf(entry(9999), entry(10000)), buffer.drain()!!["entries"])
        buffer.append(listOf(entry(1)))
        buffer.clear()
        buffer.append(listOf(entry(2)))
        val event = buffer.drain()!!
        assertEquals(true, event["reset"])
        assertEquals(listOf(entry(2)), event["entries"])
        buffer.clear()
        assertEquals(emptyList<Any>(), buffer.drain()!!["entries"])
        buffer.close()
        buffer.append(listOf(entry(3)))
        buffer.clear()
        assertNull(buffer.drain())
    }

    @Test fun concurrentProducersAndDrainStayBounded() {
        val buffer = LogEventBuffer()
        val workers = (1..4).map { Thread { repeat(25000) { buffer.append(listOf(entry(it))) } }.apply { start() } }
        while (workers.any { it.isAlive }) {
            val entries = buffer.drain()?.get("entries") as? List<*>
            assertTrue(entries == null || entries.size <= 500)
        }
        workers.forEach { it.join() }
        assertTrue((buffer.drain()?.get("entries") as? List<*>)?.size?.let { it <= 500 } ?: true)
    }
}
