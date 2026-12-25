package com.qusadprod.sing_box.service

import java.io.IOException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class SocketProtectionTest {
    @Test
    fun protectedSocketContinuesWithOriginalDescriptor() {
        val calls = mutableListOf<Int>()
        protectOutboundSocket(42) { calls.add(it); true }
        assertEquals(listOf(42), calls)
    }

    @Test
    fun failureAbortsDialWithoutRetryingUnprotected() {
        var calls = 0
        var continued = false
        assertFailsWith<IOException> {
            protectOutboundSocket(42) { calls++; false }
            continued = true
        }
        assertEquals(1, calls)
        assertEquals(false, continued)
    }

    @Test
    fun platformExceptionIsNotSwallowed() {
        assertFailsWith<SecurityException> {
            protectOutboundSocket(42) { throw SecurityException("revoked") }
        }
    }
}
